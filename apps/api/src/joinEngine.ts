import type {
  JoinAnalysisRequest,
  JoinAnalysisResult,
  JoinCardinality,
  JoinKeyPair,
  JoinKeyProfile,
  ProfileComputationMode
} from '@wondertech/shared';
import { executeStatement, invalidateSchema, quoteIdent, runRawSql } from './duckdb.js';
import { mapDuckDbType } from './expressionEngine.js';

// ============================================================================
// WonderTech BI — Phase 3B: Join Intelligence & Pre-Execution Analysis Engine
// ============================================================================

const EXACT_JOIN_ROW_THRESHOLD = 500_000;
const ESTIMATE_SAMPLE_SIZE = 100_000;

function areTypesJoinCompatible(leftDuck: string, rightDuck: string): { compatible: boolean; warning?: string } {
  const lt = mapDuckDbType(leftDuck);
  const rt = mapDuckDbType(rightDuck);
  if (lt === rt) return { compatible: true };
  const numeric = new Set(['integer', 'decimal', 'float']);
  if (numeric.has(lt) && numeric.has(rt)) {
    return { compatible: true, warning: `Numeric type promotion (${leftDuck} vs ${rightDuck}); values will be compared numerically.` };
  }
  if ((lt === 'date' && rt === 'timestamp') || (lt === 'timestamp' && rt === 'date')) {
    return { compatible: true, warning: `Date/Timestamp comparison (${leftDuck} vs ${rightDuck}); verify time-of-day truncation.` };
  }
  return {
    compatible: false,
    warning: `Incompatible key types: "${leftDuck}" vs "${rightDuck}". Enable explicit text casting or convert column types before joining.`
  };
}

function keyExpr(alias: string, col: string, castVarchar: boolean): string {
  const ref = `${alias}.${quoteIdent(col)}`;
  return castVarchar ? `CAST(${ref} AS VARCHAR)` : ref;
}

function buildCompositeKeyExpr(alias: string, cols: string[], castVarchar: boolean): string {
  if (cols.length === 1) return keyExpr(alias, cols[0], castVarchar);
  // Null-safe composite tuple key: any NULL component makes the entire SQL equality key NULL
  const nullCheck = cols.map((c) => `${alias}.${quoteIdent(c)} IS NULL`).join(' OR ');
  const concatParts = cols.map((c) => `COALESCE(CAST(${alias}.${quoteIdent(c)} AS VARCHAR), '')`).join(`, '␟', `);
  return `(CASE WHEN ${nullCheck} THEN NULL ELSE CONCAT(${concatParts}) END)`;
}

function buildJoinOnClause(keys: JoinKeyPair[], castVarchar: boolean): string {
  return keys
    .map((k) => `${keyExpr('_l', k.leftColumn, castVarchar)} = ${keyExpr('_r', k.rightColumn, castVarchar)}`)
    .join(' AND ');
}

function sqlJoinKeyword(joinType: JoinAnalysisRequest['joinType']): string {
  switch (joinType) {
    case 'INNER': return 'INNER JOIN';
    case 'LEFT': return 'LEFT JOIN';
    case 'RIGHT': return 'RIGHT JOIN';
    case 'FULL': return 'FULL OUTER JOIN';
    case 'CROSS': return 'CROSS JOIN';
  }
}

export async function analyzeJoin(
  workspaceId: string,
  req: JoinAnalysisRequest
): Promise<JoinAnalysisResult> {
  const started = performance.now();
  const { leftTable, rightTable, joinType } = req;
  const keys = Array.isArray(req.keys) ? req.keys.filter((k) => k.leftColumn && k.rightColumn) : [];
  const castKeysToVarchar = Boolean(req.castKeysToVarchar);
  const sampleLimit = Math.min(50, Math.max(1, req.sampleLimit ?? 15));

  if (!leftTable || !rightTable) {
    throw new Error('Both leftTable and rightTable are required for join analysis.');
  }
  if (joinType !== 'CROSS' && keys.length === 0) {
    throw new Error(`Join type "${joinType}" requires at least one join key pair.`);
  }

  const qL = quoteIdent(leftTable);
  const qR = quoteIdent(rightTable);

  // 1. Inspect schemas and exact row counts
  const [leftDesc, rightDesc, leftCntRes, rightCntRes] = await Promise.all([
    runRawSql(workspaceId, `DESCRIBE ${qL}`, { maxRows: 1000 }),
    runRawSql(workspaceId, `DESCRIBE ${qR}`, { maxRows: 1000 }),
    runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qL}`, { maxRows: 1 }),
    runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qR}`, { maxRows: 1 })
  ]);

  const leftCols = new Map(leftDesc.rows.map((r) => [String(r.column_name), String(r.column_type)]));
  const rightCols = new Map(rightDesc.rows.map((r) => [String(r.column_name), String(r.column_type)]));
  const leftRowCount = Number(leftCntRes.rows[0]?.cnt ?? 0);
  const rightRowCount = Number(rightCntRes.rows[0]?.cnt ?? 0);

  for (const k of keys) {
    if (!leftCols.has(k.leftColumn)) throw new Error(`Left join key "${k.leftColumn}" not found in "${leftTable}".`);
    if (!rightCols.has(k.rightColumn)) throw new Error(`Right join key "${k.rightColumn}" not found in "${rightTable}".`);
  }

  // 2. Decide exact vs estimated mode
  const useEstimate = leftRowCount > EXACT_JOIN_ROW_THRESHOLD || rightRowCount > EXACT_JOIN_ROW_THRESHOLD;
  const mode: ProfileComputationMode = useEstimate ? 'estimated' : 'exact';
  const leftScale = useEstimate && leftRowCount > ESTIMATE_SAMPLE_SIZE ? leftRowCount / ESTIMATE_SAMPLE_SIZE : 1;
  const rightScale = useEstimate && rightRowCount > ESTIMATE_SAMPLE_SIZE ? rightRowCount / ESTIMATE_SAMPLE_SIZE : 1;

  const cteL = useEstimate && leftRowCount > ESTIMATE_SAMPLE_SIZE
    ? `_lsrc AS (SELECT * FROM ${qL} USING SAMPLE ${ESTIMATE_SAMPLE_SIZE} ROWS)`
    : `_lsrc AS (SELECT * FROM ${qL})`;
  const cteR = useEstimate && rightRowCount > ESTIMATE_SAMPLE_SIZE
    ? `_rsrc AS (SELECT * FROM ${qR} USING SAMPLE ${ESTIMATE_SAMPLE_SIZE} ROWS)`
    : `_rsrc AS (SELECT * FROM ${qR})`;
  const baseCte = `WITH ${cteL}, ${cteR}`;

  const warnings: string[] = [];

  // 3. Handle CROSS JOIN explicitly
  if (joinType === 'CROSS') {
    const expectedOutputRows = leftRowCount * rightRowCount;
    const fanOutMultiplier = leftRowCount > 0 ? Math.round((expectedOutputRows / leftRowCount) * 100) / 100 : 0;
    warnings.push(
      `CROSS JOIN produces the full Cartesian product (${leftRowCount.toLocaleString()} × ${rightRowCount.toLocaleString()} = ${expectedOutputRows.toLocaleString()} rows). Explicit confirmation is required.`
    );

    const previewRes = await runRawSql(
      workspaceId,
      `SELECT * FROM ${qL} AS _l CROSS JOIN ${qR} AS _r LIMIT ${sampleLimit}`,
      { maxRows: sampleLimit }
    );

    return {
      leftTable,
      rightTable,
      joinType,
      keys: [],
      castKeysToVarchar,
      mode: 'exact',
      leftRowCount,
      rightRowCount,
      cardinality: leftRowCount === 0 || rightRowCount === 0 ? 'empty' : 'cross',
      keyProfiles: [],
      compositeMatchedDistinctKeys: 0,
      compositeUnmatchedLeftKeys: 0,
      compositeUnmatchedRightKeys: 0,
      expectedOutputRows,
      matchedOutputRows: expectedOutputRows,
      unmatchedLeftRows: 0,
      unmatchedRightRows: 0,
      duplicateExpansionRows: Math.max(0, expectedOutputRows - Math.max(leftRowCount, rightRowCount)),
      fanOutMultiplier,
      fanOutRisk: expectedOutputRows > 10_000 ? 'critical' : expectedOutputRows > 1_000 ? 'high' : 'medium',
      requiresConfirmation: true,
      warnings,
      explanation: `CROSS JOIN pairs every row in "${leftTable}" with every row in "${rightTable}", multiplying row counts and inflating any subsequent SUM/COUNT aggregations.`,
      sampleUnmatchedLeft: [],
      sampleUnmatchedRight: [],
      sampleDuplicateLeftKeys: [],
      sampleDuplicateRightKeys: [],
      previewColumns: previewRes.columns,
      previewRows: previewRes.rows,
      durationMs: Math.round((performance.now() - started) * 10) / 10
    };
  }

  // 4. Profile each individual key pair
  const keyProfiles: JoinKeyProfile[] = [];
  let hasIncompatibleKey = false;

  for (const k of keys) {
    const lType = leftCols.get(k.leftColumn) || 'VARCHAR';
    const rType = rightCols.get(k.rightColumn) || 'VARCHAR';
    const compat = areTypesJoinCompatible(lType, rType);
    if (!compat.compatible && !castKeysToVarchar) {
      hasIncompatibleKey = true;
    }
    if (compat.warning) warnings.push(`[${k.leftColumn} = ${k.rightColumn}] ${compat.warning}`);

    const useCast = castKeysToVarchar || !compat.compatible;
    const lkExpr = keyExpr('_l', k.leftColumn, useCast);
    const rkExpr = keyExpr('_r', k.rightColumn, useCast);

    const kpSql = `${baseCte},
      _lk AS (SELECT ${lkExpr} AS k, COUNT(*) AS cnt FROM _lsrc AS _l GROUP BY 1),
      _rk AS (SELECT ${rkExpr} AS k, COUNT(*) AS cnt FROM _rsrc AS _r GROUP BY 1)
      SELECT
        (SELECT COUNT(*) FROM _lsrc) AS l_total,
        (SELECT COALESCE(SUM(cnt), 0) FROM _lk WHERE k IS NULL) AS l_nulls,
        (SELECT COUNT(*) FROM _lk WHERE k IS NOT NULL) AS l_distinct,
        (SELECT COUNT(*) FROM _lk WHERE k IS NOT NULL AND cnt > 1) AS l_dup_keys,
        (SELECT COUNT(*) FROM _rsrc) AS r_total,
        (SELECT COALESCE(SUM(cnt), 0) FROM _rk WHERE k IS NULL) AS r_nulls,
        (SELECT COUNT(*) FROM _rk WHERE k IS NOT NULL) AS r_distinct,
        (SELECT COUNT(*) FROM _rk WHERE k IS NOT NULL AND cnt > 1) AS r_dup_keys,
        (SELECT COUNT(*) FROM _lk JOIN _rk ON _lk.k = _rk.k WHERE _lk.k IS NOT NULL) AS matched_keys`;

    const kpRes = await runRawSql(workspaceId, kpSql, { maxRows: 1 });
    const row = kpRes.rows[0] || {};
    const lTotal = Number(row.l_total ?? 0);
    const lNulls = Number(row.l_nulls ?? 0);
    const lDistinct = Number(row.l_distinct ?? 0);
    const lDupKeys = Number(row.l_dup_keys ?? 0);
    const rTotal = Number(row.r_total ?? 0);
    const rNulls = Number(row.r_nulls ?? 0);
    const rDistinct = Number(row.r_distinct ?? 0);
    const rDupKeys = Number(row.r_dup_keys ?? 0);
    const matchedKeys = Number(row.matched_keys ?? 0);

    keyProfiles.push({
      leftColumn: k.leftColumn,
      rightColumn: k.rightColumn,
      leftType: lType,
      rightType: rType,
      typeCompatible: compat.compatible,
      typeWarning: compat.warning,
      leftTotalCount: lTotal,
      leftNullCount: lNulls,
      leftDistinctCount: lDistinct,
      leftDuplicateKeyCount: lDupKeys,
      leftIsUnique: lDupKeys === 0 && lNulls === 0 && lTotal > 0,
      rightTotalCount: rTotal,
      rightNullCount: rNulls,
      rightDistinctCount: rDistinct,
      rightDuplicateKeyCount: rDupKeys,
      rightIsUnique: rDupKeys === 0 && rNulls === 0 && rTotal > 0,
      matchedDistinctKeys: matchedKeys,
      unmatchedLeftDistinctKeys: Math.max(0, lDistinct - matchedKeys),
      unmatchedRightDistinctKeys: Math.max(0, rDistinct - matchedKeys)
    });
  }

  // 5. Composite-key exact/estimated frequency-product calculation (O(N) without materializing Cartesian explosion)
  const effectiveCast = castKeysToVarchar || hasIncompatibleKey;
  const lCompExpr = buildCompositeKeyExpr('_l', keys.map((k) => k.leftColumn), effectiveCast);
  const rCompExpr = buildCompositeKeyExpr('_r', keys.map((k) => k.rightColumn), effectiveCast);

  const compSql = `${baseCte},
    _lc AS (SELECT ${lCompExpr} AS ck, COUNT(*) AS cnt FROM _lsrc AS _l GROUP BY 1),
    _rc AS (SELECT ${rCompExpr} AS ck, COUNT(*) AS cnt FROM _rsrc AS _r GROUP BY 1)
    SELECT
      (SELECT COUNT(*) FROM _lc WHERE ck IS NOT NULL) AS l_comp_distinct,
      (SELECT COUNT(*) FROM _lc WHERE ck IS NOT NULL AND cnt > 1) AS l_comp_dups,
      (SELECT COALESCE(SUM(cnt), 0) FROM _lc WHERE ck IS NULL) AS l_comp_null_rows,
      (SELECT COUNT(*) FROM _rc WHERE ck IS NOT NULL) AS r_comp_distinct,
      (SELECT COUNT(*) FROM _rc WHERE ck IS NOT NULL AND cnt > 1) AS r_comp_dups,
      (SELECT COALESCE(SUM(cnt), 0) FROM _rc WHERE ck IS NULL) AS r_comp_null_rows,
      (SELECT COUNT(*) FROM _lc JOIN _rc ON _lc.ck = _rc.ck WHERE _lc.ck IS NOT NULL) AS comp_matched_keys,
      (SELECT COALESCE(SUM(_lc.cnt * _rc.cnt), 0) FROM _lc JOIN _rc ON _lc.ck = _rc.ck WHERE _lc.ck IS NOT NULL) AS matched_out_rows,
      (SELECT COALESCE(SUM(_lc.cnt), 0) FROM _lc LEFT JOIN _rc ON _lc.ck = _rc.ck WHERE _lc.ck IS NULL OR _rc.ck IS NULL) AS unmatched_l_rows,
      (SELECT COALESCE(SUM(_rc.cnt), 0) FROM _rc LEFT JOIN _lc ON _rc.ck = _lc.ck WHERE _rc.ck IS NULL OR _lc.ck IS NULL) AS unmatched_r_rows,
      (SELECT COALESCE(SUM(_lc.cnt), 0) FROM _lc JOIN _rc ON _lc.ck = _rc.ck WHERE _lc.ck IS NOT NULL) AS matched_l_input_rows`;

  const compRes = await runRawSql(workspaceId, compSql, { maxRows: 1 });
  const c = compRes.rows[0] || {};

  const lCompDistinct = Number(c.l_comp_distinct ?? 0);
  const rCompDistinct = Number(c.r_comp_distinct ?? 0);
  const lCompDups = Number(c.l_comp_dups ?? 0);
  const rCompDups = Number(c.r_comp_dups ?? 0);
  const lCompNullRows = Number(c.l_comp_null_rows ?? 0);
  const rCompNullRows = Number(c.r_comp_null_rows ?? 0);
  const compositeMatchedDistinctKeys = Number(c.comp_matched_keys ?? 0);
  const compositeUnmatchedLeftKeys = Math.max(0, lCompDistinct - compositeMatchedDistinctKeys);
  const compositeUnmatchedRightKeys = Math.max(0, rCompDistinct - compositeMatchedDistinctKeys);

  const scaleMatched = useEstimate ? leftScale * rightScale : 1;
  const matchedOutputRows = Math.round(Number(c.matched_out_rows ?? 0) * scaleMatched);
  const unmatchedLeftRows = Math.round(Number(c.unmatched_l_rows ?? 0) * leftScale);
  const unmatchedRightRows = Math.round(Number(c.unmatched_r_rows ?? 0) * rightScale);
  const matchedLeftInputRows = Math.round(Number(c.matched_l_input_rows ?? 0) * leftScale);

  let expectedOutputRows = matchedOutputRows;
  if (joinType === 'LEFT') expectedOutputRows = matchedOutputRows + unmatchedLeftRows;
  else if (joinType === 'RIGHT') expectedOutputRows = matchedOutputRows + unmatchedRightRows;
  else if (joinType === 'FULL') expectedOutputRows = matchedOutputRows + unmatchedLeftRows + unmatchedRightRows;

  // Cardinality classification
  let cardinality: JoinCardinality = 'one-to-one';
  if (leftRowCount === 0 || rightRowCount === 0) {
    cardinality = 'empty';
  } else if (lCompDups > 0 && rCompDups > 0) {
    cardinality = 'many-to-many';
  } else if (lCompDups > 0 && rCompDups === 0) {
    cardinality = 'many-to-one';
  } else if (lCompDups === 0 && rCompDups > 0) {
    cardinality = 'one-to-many';
  }

  // Duplicate expansion & fan-out risk
  const baseReferenceRows = joinType === 'RIGHT' ? rightRowCount : leftRowCount;
  const duplicateExpansionRows = Math.max(0, matchedOutputRows - matchedLeftInputRows);
  const fanOutMultiplier =
    baseReferenceRows > 0 ? Math.round((expectedOutputRows / baseReferenceRows) * 100) / 100 : 0;

  let fanOutRisk: JoinAnalysisResult['fanOutRisk'] = 'none';
  if (cardinality === 'many-to-many' && duplicateExpansionRows > 0) {
    fanOutRisk = fanOutMultiplier >= 2.0 ? 'critical' : 'high';
  } else if (fanOutMultiplier >= 2.0) {
    fanOutRisk = 'critical';
  } else if (fanOutMultiplier > 1.25) {
    fanOutRisk = 'high';
  } else if (duplicateExpansionRows > 0) {
    fanOutRisk = 'medium';
  } else if (rCompDups > 0 && joinType !== 'RIGHT') {
    fanOutRisk = 'low';
  }

  const requiresConfirmation = fanOutRisk === 'high' || fanOutRisk === 'critical' || cardinality === 'many-to-many';

  if (cardinality === 'many-to-many') {
    warnings.push(
      `Many-to-many join detected: both "${leftTable}" (${lCompDups} duplicate key(s)) and "${rightTable}" (${rCompDups} duplicate key(s)) contain repeated join keys. Output expands by +${duplicateExpansionRows.toLocaleString()} row(s) (${fanOutMultiplier}×). Aggregations like SUM() on left-table metrics will be inflated.`
    );
  } else if (duplicateExpansionRows > 0) {
    warnings.push(
      `Row multiplication warning: joining "${leftTable}" to "${rightTable}" produces +${duplicateExpansionRows.toLocaleString()} extra row(s) (${fanOutMultiplier}× base table). Verify that downstream aggregations do not double-count left-table measures.`
    );
  }
  if (lCompNullRows > 0 || rCompNullRows > 0) {
    warnings.push(
      `NULL join keys detected (left: ${lCompNullRows.toLocaleString()} row(s), right: ${rCompNullRows.toLocaleString()} row(s)). In SQL, NULL never matches NULL.`
    );
  }
  if (joinType === 'INNER' && unmatchedLeftRows > 0) {
    warnings.push(`INNER JOIN will drop ${unmatchedLeftRows.toLocaleString()} unmatched row(s) from "${leftTable}".`);
  }

  let explanation = `Detected ${cardinality} relationship (${leftRowCount.toLocaleString()} left rows × ${rightRowCount.toLocaleString()} right rows → ${expectedOutputRows.toLocaleString()} ${mode} output rows).`;
  if (fanOutRisk === 'high' || fanOutRisk === 'critical') {
    explanation += ` High fan-out risk (${fanOutMultiplier}×): duplicate keys cause rows to multiply, which silently inflates SUM/COUNT metrics unless pre-aggregated or deduplicated first.`;
  }

  // 6. Sample unmatched records, duplicate keys, and joined preview rows
  const onClause = buildJoinOnClause(keys, effectiveCast);
  const leftPreviewCols = Array.from(leftCols.keys());
  const rightPreviewCols = Array.from(rightCols.keys());
  const leftColSet = new Set(leftPreviewCols.map((x) => x.toLowerCase()));
  const selectJoinCols = [
    ...leftPreviewCols.map((col) => `_l.${quoteIdent(col)} AS ${quoteIdent(col)}`),
    ...rightPreviewCols.map((col) => {
      const alias = leftColSet.has(col.toLowerCase()) ? `${rightTable}_${col}` : col;
      return `_r.${quoteIdent(col)} AS ${quoteIdent(alias)}`;
    })
  ].join(', ');

  const [unmatchedLRes, unmatchedRRes, dupLRes, dupRRes, previewRes] = await Promise.all([
    runRawSql(
      workspaceId,
      `SELECT _l.* FROM ${qL} AS _l LEFT JOIN ${qR} AS _r ON ${onClause} WHERE ${keys.map((k) => `_r.${quoteIdent(k.rightColumn)} IS NULL`).join(' AND ')} LIMIT 10`,
      { maxRows: 10 }
    ),
    runRawSql(
      workspaceId,
      `SELECT _r.* FROM ${qR} AS _r LEFT JOIN ${qL} AS _l ON ${onClause} WHERE ${keys.map((k) => `_l.${quoteIdent(k.leftColumn)} IS NULL`).join(' AND ')} LIMIT 10`,
      { maxRows: 10 }
    ),
    runRawSql(
      workspaceId,
      `SELECT CAST(${lCompExpr} AS VARCHAR) AS k, COUNT(*) AS cnt FROM ${qL} AS _l WHERE ${lCompExpr} IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1 ORDER BY cnt DESC LIMIT 10`,
      { maxRows: 10 }
    ),
    runRawSql(
      workspaceId,
      `SELECT CAST(${rCompExpr} AS VARCHAR) AS k, COUNT(*) AS cnt FROM ${qR} AS _r WHERE ${rCompExpr} IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1 ORDER BY cnt DESC LIMIT 10`,
      { maxRows: 10 }
    ),
    runRawSql(
      workspaceId,
      `SELECT ${selectJoinCols} FROM ${qL} AS _l ${sqlJoinKeyword(joinType)} ${qR} AS _r ON ${onClause} LIMIT ${sampleLimit}`,
      { maxRows: sampleLimit }
    )
  ]);

  return {
    leftTable,
    rightTable,
    joinType,
    keys,
    castKeysToVarchar: effectiveCast,
    mode,
    estimationMethod: useEstimate ? 'Proportional frequency-product estimation on bounded table samples' : undefined,
    sampleSize: useEstimate ? ESTIMATE_SAMPLE_SIZE : undefined,
    leftRowCount,
    rightRowCount,
    cardinality,
    keyProfiles,
    compositeMatchedDistinctKeys,
    compositeUnmatchedLeftKeys,
    compositeUnmatchedRightKeys,
    expectedOutputRows,
    matchedOutputRows,
    unmatchedLeftRows,
    unmatchedRightRows,
    duplicateExpansionRows,
    fanOutMultiplier,
    fanOutRisk,
    requiresConfirmation,
    warnings,
    explanation,
    sampleUnmatchedLeft: unmatchedLRes.rows,
    sampleUnmatchedRight: unmatchedRRes.rows,
    sampleDuplicateLeftKeys: dupLRes.rows.map((r) => ({ key: String(r.k ?? ''), count: Number(r.cnt ?? 0) })),
    sampleDuplicateRightKeys: dupRRes.rows.map((r) => ({ key: String(r.k ?? ''), count: Number(r.cnt ?? 0) })),
    previewColumns: previewRes.columns,
    previewRows: previewRes.rows,
    durationMs: Math.round((performance.now() - started) * 10) / 10
  };
}

export async function executeIntelligentJoin(
  workspaceId: string,
  req: JoinAnalysisRequest
): Promise<{ outputTable: string; rowCount: number; analysis: JoinAnalysisResult; sql: string }> {
  const analysis = await analyzeJoin(workspaceId, req);
  if (analysis.requiresConfirmation && !req.confirmFanOut) {
    throw new Error(
      `Join requires explicit confirmation (confirmFanOut: true) due to ${analysis.joinType === 'CROSS' ? 'CROSS JOIN' : `${analysis.cardinality} / ${analysis.fanOutRisk} fan-out risk (${analysis.fanOutMultiplier}×)`}.`
    );
  }

  const outputTable = (req.outputTable || `${req.leftTable}_${req.rightTable}_joined`)
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'joined_table';

  const qL = quoteIdent(req.leftTable);
  const qR = quoteIdent(req.rightTable);
  const qOut = quoteIdent(outputTable);

  const [leftDesc, rightDesc] = await Promise.all([
    runRawSql(workspaceId, `DESCRIBE ${qL}`, { maxRows: 1000 }),
    runRawSql(workspaceId, `DESCRIBE ${qR}`, { maxRows: 1000 })
  ]);
  const leftCols = leftDesc.rows.map((r) => String(r.column_name));
  const rightCols = rightDesc.rows.map((r) => String(r.column_name));
  const leftSet = new Set(leftCols.map((c) => c.toLowerCase()));

  const selectCols = [
    ...leftCols.map((c) => `_l.${quoteIdent(c)} AS ${quoteIdent(c)}`),
    ...rightCols.map((c) => {
      const alias = leftSet.has(c.toLowerCase()) ? `${req.rightTable}_${c}` : c;
      return `_r.${quoteIdent(c)} AS ${quoteIdent(alias)}`;
    })
  ].join(', ');

  const sql =
    req.joinType === 'CROSS'
      ? `CREATE OR REPLACE TABLE main.${qOut} AS SELECT ${selectCols} FROM main.${qL} AS _l CROSS JOIN main.${qR} AS _r`
      : `CREATE OR REPLACE TABLE main.${qOut} AS SELECT ${selectCols} FROM main.${qL} AS _l ${sqlJoinKeyword(req.joinType)} main.${qR} AS _r ON ${buildJoinOnClause(analysis.keys, analysis.castKeysToVarchar)}`;

  await executeStatement(workspaceId, sql);
  invalidateSchema(workspaceId);
  const cntRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM main.${qOut}`, { maxRows: 1 });
  const rowCount = Number(cntRes.rows[0]?.cnt ?? 0);

  return { outputTable, rowCount, analysis, sql };
}
