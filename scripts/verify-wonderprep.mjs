import fs from 'node:fs';
import { executeStatement, runRawSql } from '../apps/api/dist/duckdb.js';
import { runWorkspaceHealthAudit, previewPrepTransform, inspectFindingRows, exportPrepRecipeSql } from '../apps/api/dist/dataPrepEngine.js';
import { applyDataPrepTransform, runGuidedAutoClean, undoPrepStep, redoPrepStep } from '../apps/api/dist/queryEngine.js';
import { askAnythingAI } from '../apps/api/dist/aiAnalyst.js';
import { getWorkspaceDbPath, store } from '../apps/api/dist/store.js';

const wsId = `ws_test_wonderprep_${Date.now()}`;
const results = [];

function assert(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) {
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main() {
  console.log(`\n=== WonderPrep Engine End-to-End Verification (${wsId}) ===\n`);

  // 1. Seed a deliberately messy real-world table with 14+ distinct anomaly/inconsistency classes
  await executeStatement(
    wsId,
    `CREATE OR REPLACE TABLE dirty_orders (
      order_id VARCHAR,
      "Customer Email" VARCHAR,
      region VARCHAR,
      "Order Amount ($)" VARCHAR,
      price DOUBLE,
      quantity DOUBLE,
      order_date_txt VARCHAR,
      is_vip VARCHAR,
      order_date DATE,
      ship_date DATE
    )`
  );

  const seedRows = [
    // Normal clean rows (so IQR / stats have a solid baseline)
    ...Array.from({ length: 18 }, (_, i) => {
      const id = `ORD-${100 + i}`;
      const price = 80 + (i % 6) * 15;
      const qty = 1 + (i % 4);
      const reg = i % 3 === 0 ? 'California' : i % 3 === 1 ? 'Texas' : 'New York';
      const dt = `2025-01-${String((i % 20) + 1).padStart(2, '0')}`;
      const ship = `2025-01-${String((i % 20) + 4).padStart(2, '0')}`;
      return `('${id}', 'user${i}@example.com', '${reg}', '$${(price * qty).toFixed(2)}', ${price}, ${qty}, '${dt}', '${i % 2 === 0 ? 'Yes' : 'No'}', DATE '${dt}', DATE '${ship}')`;
    }),
    // Exact duplicate of ORD-100
    `('ORD-100', 'user0@example.com', 'California', '$80.00', 80, 1, '2025-01-01', 'Yes', DATE '2025-01-01', DATE '2025-01-04')`,
    // Key duplicate with conflicting/missing values (ORD-101)
    `('ORD-101', NULL, 'Texas', '$95.00', NULL, 2, '01/02/2025', 'TRUE', DATE '2025-01-02', DATE '2025-01-05')`,
    // Disguised nulls + dirty whitespace + case drift + invalid email + negative price + sentinel qty
    `('ORD-201', 'bad-email-format', '  CALIFORNIA  ', 'N/A', -45, -999, '15 Jan 2025', '1', DATE '2025-01-15', DATE '2025-01-10')`,
    // Fuzzy typo ('Californa') + massive statistical outlier (price = 25000)
    `('ORD-202', 'vip@corp.io', 'Californa', '$25,000.00', 25000, 3, '2025/01/18', 'false', DATE '2025-01-18', DATE '2025-01-20')`,
    // Another typo + blank string
    `('ORD-203', 'bob@corp.io', '  california ', '$120.00', 120, 2, 'TBD', '0', DATE '1900-01-01', DATE '2025-01-22')`
  ];

  await executeStatement(wsId, `INSERT INTO dirty_orders VALUES ${seedRows.join(',\n')}`);

  // 2. Run Deep 6-Dimension Health Audit
  const audit1 = await runWorkspaceHealthAudit(wsId);
  const findings = audit1.tables[0]?.findings || [];
  const detectors = new Set(findings.map((f) => f.detector));
  console.log(`Initial Health Score: ${audit1.overallScore}/100 (Grade ${audit1.grade}) | Findings: ${findings.length}`);
  console.log(`Detectors triggered: ${[...detectors].join(', ')}\n`);

  assert('Health audit detects exact duplicates', detectors.has('exact_row_duplicates'));
  assert('Health audit detects key/entity duplicates', detectors.has('key_entity_duplicates'));
  assert('Health audit detects disguised nulls', detectors.has('disguised_nulls'));
  assert('Health audit detects numeric sentinels (-999)', detectors.has('numeric_sentinels'));
  assert('Health audit detects negative domain violations', detectors.has('negative_domain_violation'));
  assert('Health audit detects statistical outliers (IQR/MAD)', detectors.has('statistical_outliers_iqr_mad'));
  assert('Health audit detects dirty currency text', detectors.has('dirty_currency_numeric'));
  assert('Health audit detects inconsistent booleans', detectors.has('inconsistent_boolean'));
  assert('Health audit detects mixed text dates', detectors.has('varchar_mixed_dates'));
  assert('Health audit detects invalid email format', detectors.has('invalid_email_format'));
  assert('Health audit detects categorical case/space drift', detectors.has('categorical_case_drift'));
  assert('Health audit detects fuzzy category typos (Californa -> California)', detectors.has('fuzzy_category_typos'));
  assert('Health audit detects sentinel dates (1900-01-01)', detectors.has('sentinel_dates'));
  assert('Health audit detects chronological inversion (ship < order)', detectors.has('chronological_inversion'));
  assert('Health audit detects messy column names', detectors.has('messy_column_names'));

  // 3. Test Dry-Run Impact Preview (must NOT mutate live table!)
  const beforeCount = (await runRawSql(wsId, `SELECT COUNT(*) AS c FROM dirty_orders`)).rows[0].c;
  const dryRun = await previewPrepTransform(
    wsId,
    { type: 'smart_cast_date', table: 'dirty_orders', column: 'order_date_txt', formatHint: 'auto' },
    'Dry-run Smart Date Parse'
  );
  const afterPreviewCount = (await runRawSql(wsId, `SELECT COUNT(*) AS c FROM dirty_orders`)).rows[0].c;
  assert('Dry-run preview returns valid metrics & warns on unparseable TBD date', dryRun.ok && dryRun.rowsBefore === beforeCount && dryRun.warnings.length > 0, `warnings: ${dryRun.warnings.join(' | ')}`);
  assert('Dry-run preview leaves live table untouched', beforeCount === afterPreviewCount);

  // 4. Test Key-Based Deduplication Preview (removedSample + whatItWillDo) & Apply with Quarantine + Action Receipt
  const dedupePreview = await previewPrepTransform(
    wsId,
    { type: 'dedupe_by_key', table: 'dirty_orders', keys: ['order_id'], strategy: 'most_complete' },
    'Dedupe by order_id preview'
  );
  assert(
    'Dedupe preview explains what it will do & lists exact rows to be removed',
    Boolean(dedupePreview.whatItWillDo) && Array.isArray(dedupePreview.removedSample) && dedupePreview.removedSample.length === 2,
    `removedSample=${dedupePreview.removedSample?.length}`
  );

  const dedupeRes = await applyDataPrepTransform(
    wsId,
    { type: 'dedupe_by_key', table: 'dirty_orders', keys: ['order_id'], strategy: 'most_complete', quarantine: true },
    'Dedupe by order_id (most complete)'
  );
  const postDedupeCount = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM dirty_orders`)).rows[0].c);
  const quarantineCount = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM dirty_orders_quarantine`)).rows[0].c);
  assert('Key-based dedupe removes exact + key duplicates & returns plain-English action receipt', postDedupeCount === 21 && Boolean(dedupeRes.actionSummary) && dedupeRes.rowsBefore === 23 && dedupeRes.rowsAfter === 21, `receipt: ${dedupeRes.actionSummary}`);
  assert('Quarantine table stores removed duplicate rows', quarantineCount === 2 && dedupeRes.quarantineTable === 'dirty_orders_quarantine', `quarantined: ${quarantineCount}`);

  // Undo & Redo
  await undoPrepStep(wsId);
  const afterUndoCount = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM dirty_orders`)).rows[0].c);
  assert('Undo restores original table row count', afterUndoCount === Number(beforeCount), `restored: ${afterUndoCount}`);
  await redoPrepStep(wsId);
  const afterRedoCount = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM dirty_orders`)).rows[0].c);
  assert('Redo re-applies deduplication cleanly', afterRedoCount === 21, `redone: ${afterRedoCount}`);

  // 5. Test Type-Safe Imputation (Median preserves numeric DOUBLE type!)
  await applyDataPrepTransform(wsId, { type: 'impute_null', table: 'dirty_orders', column: 'price', strategy: 'median' }, 'Impute price median');
  const priceTypeRes = await runRawSql(wsId, `SELECT ANY_VALUE(typeof(price)) AS t, SUM(CASE WHEN price IS NULL THEN 1 ELSE 0 END) AS nulls FROM dirty_orders`);
  assert('Median imputation fills NULLs while preserving DOUBLE type', /DOUBLE/i.test(String(priceTypeRes.rows[0]?.t)) && Number(priceTypeRes.rows[0]?.nulls) === 0);

  // 6. Test Guided Auto-Clean (full suite) & Health Score improvement
  const cleanRun = await runGuidedAutoClean(wsId, { mode: 'all', quarantine: true });
  assert(
    'Guided Auto-Clean improves Health Score significantly',
    cleanRun.scoreAfter > audit1.overallScore && cleanRun.appliedCount >= 5,
    `Score: ${audit1.overallScore} -> ${cleanRun.scoreAfter}/100 (${cleanRun.appliedCount} fixes applied)`
  );

  // 7. Test Reshaping tools (Binning & Scaling) + SQL Recipe Export
  await applyDataPrepTransform(wsId, { type: 'bin_column', table: 'dirty_orders', column: 'price', newColumn: 'price_quartile', method: 'quantile', bins: 4 }, 'Bin price quartiles');
  await applyDataPrepTransform(wsId, { type: 'scale_column', table: 'dirty_orders', column: 'price', method: 'minmax' }, 'Min-Max scale price');
  const recipe = await exportPrepRecipeSql(wsId);
  assert('SQL Recipe exporter generates reproducible DuckDB script', recipe.stepCount > 0 && recipe.sql.includes('WonderPrep Reproducible DuckDB SQL Pipeline'), `${recipe.stepCount} steps`);

  // 8. Test Live Affected-Rows Inspector (inspectFindingRows) & Chatbot wonderPrepAudit payload
  const dupFinding = findings.find((f) => f.detector === 'key_entity_duplicates');
  if (dupFinding) {
    // Re-seed a quick table to test live row inspection directly
    await executeStatement(wsId, `CREATE OR REPLACE TABLE model_test AS SELECT * FROM (VALUES ('iPhone 13', 999), ('iPhone 14', 1099), ('iPhone SE', 429), ('Pixel 9', 799), ('Pixel 8a', 499), ('Galaxy A55', 399), ('Galaxy M15', 249)) t(mobile_model, price)`);
    const modelAudit = await runWorkspaceHealthAudit(wsId, 'model_test');
    const modelTypoFound = modelAudit.tables[0]?.findings.some((f) => f.detector === 'fuzzy_category_typos');
    assert('Typo detector does NOT false-flag product models (Pixel 9/8a, iPhone SE/14, Galaxy A55/M15)', !modelTypoFound);
  }
  const inspectOutlier = await inspectFindingRows(wsId, {
    tableName: 'dirty_orders',
    columnName: 'price',
    detector: 'statistical_outliers_iqr_mad',
    limit: 20
  });
  assert('Live Affected-Rows Inspector executes cleanly and returns structured rows', inspectOutlier.ok && Array.isArray(inspectOutlier.rows) && inspectOutlier.inspectSql.includes('QUANTILE_CONT'));

  const chatAudit = await askAnythingAI({ workspaceId: wsId, question: 'Audit my data quality and detect anomalies' });
  assert('Chatbot runs WonderPrep Health Audit & attaches live wonderPrepAudit payload', chatAudit.providerUsed === 'WonderPrep Engine' && Boolean(chatAudit.wonderPrepAudit));

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n=== Summary: ${passed}/${results.length} passed, ${failed} failed ===\n`);

  // Cleanup test workspace metadata & DuckDB file
  store.data.prepSteps = store.data.prepSteps.filter((s) => s.workspaceId !== wsId);
  if (store.data.prepHistory) delete store.data.prepHistory[wsId];
  store.save();
  try {
    const dbPath = getWorkspaceDbPath(wsId);
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    if (fs.existsSync(`${dbPath}.wal`)) fs.unlinkSync(`${dbPath}.wal`);
  } catch {
    // ignore Windows file lock
  }

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
