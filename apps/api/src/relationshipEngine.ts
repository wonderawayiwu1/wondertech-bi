import type { RelationshipCardinality, TableRelationship, TableSchema } from '@wondertech/shared';
import { getAllTableSchemas, quoteIdent, runRawSql } from './duckdb.js';
import { mapDuckDbType } from './expressionEngine.js';
import { normalizeValuesForComparison } from './standardizationEngine.js';
import { newId } from './store.js';

// ============================================================================
// WonderTech BI — All-Column Relationship Intelligence Engine
// Discovers 1:1, 1:N, N:1, N:M, Composite Keys, Bridge Tables, Semantic &
// Value-Based Categorical Relationships with Deterministic Evidence & Scoring
// ============================================================================

type MatchStrategy = 'identifier' | 'exact_name' | 'similar_name' | 'value_overlap' | 'semantic' | 'composite';
type CandidateTier = 'strong' | 'probable' | 'possible' | 'ambiguous' | 'invalid';

interface ColProfile {
  table: string;
  column: string;
  duckType: string;
  mappedType: string;
  totalRows: number;
  nonNullRows: number;
  nullCount: number;
  distinctCount: number;
  duplicateRows: number;
  uniquePct: number;
  isUnique: boolean;
  /** Distinct non-null stringified values (up to VALUE_SAMPLE_LIMIT, pushed down via DuckDB GROUP BY) */
  distinctValues?: string[];
  sampled?: boolean;
  isGenericBinary?: boolean;
}

const VALUE_SAMPLE_LIMIT = 500;

const KEY_NAME_RE = /(_id|_key|_code|_no|_number|^id$|^sku$|^email$)/i;
const MEASURE_OR_NOISE_RE =
  /(^|_)(amount|price|cost|total|qty|quantity|discount|revenue|profit|margin|age|score|rate|pct|percent|weight|height|balance|salary|tax|fee|row_key|notes?|comment|description|remarks?|bio|address|phone|mobile|zip|postal|latitude|longitude|lat|lng|year|month|day|quarter|week|hour|minute|second)(_|$)/i;
const DATE_DIM_TABLE_RE = /(dim_?date|calendar|date_?dim|^dates?$)/i;

const GENERIC_BINARY_SETS = [
  new Set(['yes', 'no']),
  new Set(['true', 'false']),
  new Set(['y', 'n']),
  new Set(['0', '1']),
  new Set(['male', 'female']),
  new Set(['m', 'f']),
  new Set(['active', 'inactive'])
];

/** Concept groups for semantic column & table-context matching */
const SEMANTIC_CONCEPTS: Record<string, string[]> = {
  payment: ['payment', 'method', 'pay', 'tender', 'paymentmethod', 'methodname', 'paymenttype'],
  channel: ['channel', 'saleschannel', 'channelname', 'channeltype', 'medium', 'sourcechannel'],
  region: ['region', 'regionname', 'administrativeregion', 'province', 'state', 'territory', 'zone'],
  branch: ['branch', 'branchname', 'store', 'storename', 'outlet', 'shop', 'location', 'office'],
  category: ['category', 'categoryname', 'productcategory', 'cat', 'department', 'dept'],
  subcategory: ['subcategory', 'subcat', 'subcategoryname'],
  customer: ['customer', 'customername', 'client', 'clientname', 'buyer', 'account', 'member'],
  product: ['product', 'productname', 'item', 'itemname', 'sku', 'merchandise'],
  representative: ['rep', 'salesrep', 'representative', 'representativename', 'salesrepname', 'agent', 'employee', 'staff', 'seller'],
  status: ['status', 'orderstatus', 'returnstatus', 'refundstatus', 'paymentstatus', 'statusname', 'statusdescription', 'state'],
  date: ['date', 'datekey', 'transactiondate', 'orderdate', 'returndate', 'day', 'calendardate'],
  city: ['city', 'cityname', 'town', 'municipality'],
  country: ['country', 'countryname', 'nation']
};

function singularizeToken(t: string): string {
  if (t.length > 4 && t.endsWith('ies')) return `${t.slice(0, -3)}y`;
  if (t.length > 3 && t.endsWith('es') && !/(ses|xes|zes|ches|shes)$/.test(t)) return t.slice(0, -1);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

function tokenizeName(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((t) => singularizeToken(t))
    .filter((t) => t.length > 0 && !['raw', 'tbl', 'dim', 'fact', 'the', 'of'].includes(t));
}

function normalizeStem(colName: string): string {
  return colName
    .toLowerCase()
    .replace(/(_id|_key|_code|_no|_number|_name|_type|_label|_desc|_description)$/i, '')
    .replace(/[^a-z0-9]/g, '');
}

/** Combine column name + table context to infer semantic concept(s) */
function inferConcepts(tableName: string, colName: string): Set<string> {
  const concepts = new Set<string>();
  const colTokens = tokenizeName(colName);
  const tblTokens = tokenizeName(tableName);
  const colJoined = colTokens.join('');
  const genericCol = new Set(['name', 'title', 'label', 'type', 'code', 'id', 'key', 'method', 'value']);

  for (const [concept, vocab] of Object.entries(SEMANTIC_CONCEPTS)) {
    if (vocab.includes(colJoined) || colTokens.some((t) => vocab.includes(t))) {
      concepts.add(concept);
    }
    // If column is generic like `method_name`, `channel_name`, `name`, enrich with table context!
    if (colTokens.some((t) => genericCol.has(t))) {
      const tblJoined = tblTokens.join('');
      if (vocab.includes(tblJoined) || tblTokens.some((t) => vocab.includes(t))) {
        concepts.add(concept);
      }
    }
  }
  return concepts;
}

function typesCompatible(a: string, b: string): boolean {
  const ma = mapDuckDbType(a);
  const mb = mapDuckDbType(b);
  if (ma === mb) return true;
  const nums = new Set(['integer', 'decimal', 'float']);
  if (nums.has(ma) && nums.has(mb)) return true;
  const dates = new Set(['date', 'timestamp']);
  if (dates.has(ma) && dates.has(mb)) return true;
  return false;
}

function computeNameAndSemanticSimilarity(
  colA: string,
  colB: string,
  tableA: string,
  tableB: string
): { nameSim: number; semanticSim: number; strategies: MatchStrategy[] } {
  const strategies: MatchStrategy[] = [];
  const la = colA.toLowerCase();
  const lb = colB.toLowerCase();

  let nameSim = 0;
  if (la === lb) {
    nameSim = 1.0;
    strategies.push(KEY_NAME_RE.test(la) ? 'identifier' : 'exact_name');
  } else {
    const sa = singularizeToken(normalizeStem(la));
    const sb = singularizeToken(normalizeStem(lb));
    const taTokens = tokenizeName(tableA);
    const tbTokens = tokenizeName(tableB);
    const caTokens = tokenizeName(colA);
    const cbTokens = tokenizeName(colB);

    if (sa && sb && sa === sb) {
      nameSim = 0.92;
      strategies.push(KEY_NAME_RE.test(la) || KEY_NAME_RE.test(lb) ? 'identifier' : 'similar_name');
    } else if (
      (la === 'id' && sb && taTokens.some((t) => t === sb || sb.includes(t))) ||
      (lb === 'id' && sa && tbTokens.some((t) => t === sa || sa.includes(t)))
    ) {
      nameSim = 0.88;
      strategies.push('identifier');
    } else {
      // Token Jaccard including table-enriched generic suffixes (e.g., payment_methods.method_name vs sales.payment_method)
      const extA = new Set(caTokens);
      const extB = new Set(cbTokens);
      if (caTokens.some((t) => ['name', 'type', 'label', 'code', 'id', 'key'].includes(t))) {
        for (const t of taTokens) extA.add(t);
      }
      if (cbTokens.some((t) => ['name', 'type', 'label', 'code', 'id', 'key'].includes(t))) {
        for (const t of tbTokens) extB.add(t);
      }
      const stripGeneric = (s: Set<string>) =>
        new Set([...s].filter((t) => !['name', 'type', 'label', 'code', 'id', 'key', 'description', 'desc'].includes(t)));
      const coreA = stripGeneric(extA);
      const coreB = stripGeneric(extB);
      const inter = [...coreA].filter((t) => coreB.has(t));
      const union = new Set([...coreA, ...coreB]);
      const jaccard = union.size > 0 ? inter.length / union.size : 0;
      if (jaccard >= 0.5) {
        nameSim = Math.min(0.9, 0.55 + jaccard * 0.35);
        strategies.push('similar_name');
      } else if (sa && sb && (sa.includes(sb) || sb.includes(sa)) && Math.min(sa.length, sb.length) >= 4) {
        nameSim = 0.65;
        strategies.push('similar_name');
      }
    }
  }

  // Semantic concept similarity
  const conceptsA = inferConcepts(tableA, colA);
  const conceptsB = inferConcepts(tableB, colB);
  const sharedConcepts = [...conceptsA].filter((c) => conceptsB.has(c));
  let semanticSim = 0;
  if (sharedConcepts.length > 0) {
    // Penalize distinct status subtypes (e.g. order_status vs employment_status)
    const isConflictingStatus =
      sharedConcepts.length === 1 &&
      sharedConcepts[0] === 'status' &&
      la !== lb &&
      ((/order/i.test(la) && /(employ|payment|return|refund)/i.test(lb)) ||
        (/order/i.test(lb) && /(employ|payment|return|refund)/i.test(la)));
    if (!isConflictingStatus) {
      semanticSim = Math.min(1.0, 0.75 + 0.15 * (sharedConcepts.length - 1));
      if (!strategies.includes('identifier') && !strategies.includes('exact_name')) {
        strategies.push('semantic');
      }
    }
  }

  return { nameSim, semanticSim, strategies };
}

function isEligibleColumn(tableName: string, col: TableSchema['columns'][number]): boolean {
  const mapped = mapDuckDbType(col.type);
  if (mapped === 'boolean' || mapped === 'unknown') return false;
  if (MEASURE_OR_NOISE_RE.test(col.name)) return false;
  // Floating-point / decimal numbers are measures, never join keys
  if (mapped === 'float' || mapped === 'decimal') return false;
  // Integer columns are only eligible if they look like IDs/keys/codes (not counts/ages)
  if (mapped === 'integer' && !KEY_NAME_RE.test(col.name) && !/_code$|_num$/i.test(col.name)) {
    return false;
  }
  return true;
}

async function profileColumn(
  workspaceId: string,
  table: string,
  column: string,
  duckType: string,
  cache: Map<string, ColProfile>
): Promise<ColProfile> {
  const k = `${table}.${column}`;
  const hit = cache.get(k);
  if (hit) return hit;

  const qt = quoteIdent(table);
  const qc = quoteIdent(column);
  const mappedType = mapDuckDbType(duckType);

  const res = await runRawSql(
    workspaceId,
    `SELECT
       COUNT(*) AS total_rows,
       COUNT(${qc}) AS non_null_rows,
       COUNT(*) FILTER (WHERE ${qc} IS NULL) AS null_cnt,
       COUNT(DISTINCT ${qc}) AS distinct_cnt
     FROM ${qt}`,
    { maxRows: 1 }
  );
  const r = res.rows[0] || {};
  const totalRows = Number(r.total_rows ?? 0);
  const nonNullRows = Number(r.non_null_rows ?? 0);
  const nullCount = Number(r.null_cnt ?? 0);
  const distinctCount = Number(r.distinct_cnt ?? 0);
  const duplicateRows = Math.max(0, nonNullRows - distinctCount);
  const uniquePct = nonNullRows > 0 ? Math.round((distinctCount / nonNullRows) * 10000) / 100 : 0;
  const isUnique = nonNullRows > 0 && duplicateRows === 0 && nullCount === 0;

  let distinctValues: string[] | undefined;
  let sampled = false;
  let isGenericBinary = false;

  // Fetch distinct string values via DuckDB GROUP BY pushdown for text/categorical columns (bounded to 500)
  if (mappedType === 'string' && distinctCount > 0) {
    sampled = distinctCount > VALUE_SAMPLE_LIMIT;
    const vRes = await runRawSql(
      workspaceId,
      `SELECT CAST(${qc} AS VARCHAR) AS v
       FROM ${qt}
       WHERE ${qc} IS NOT NULL AND TRIM(CAST(${qc} AS VARCHAR)) <> ''
       GROUP BY 1
       ORDER BY COUNT(*) DESC, 1 ASC
       LIMIT ${VALUE_SAMPLE_LIMIT}`,
      { maxRows: VALUE_SAMPLE_LIMIT }
    );
    distinctValues = vRes.rows.map((row) => String(row.v ?? '')).filter(Boolean);

    if (distinctValues.length <= 2) {
      const lowerSet = new Set(distinctValues.map((v) => v.trim().toLowerCase()));
      isGenericBinary = GENERIC_BINARY_SETS.some(
        (gs) => lowerSet.size > 0 && [...lowerSet].every((v) => gs.has(v))
      );
    }
  }

  const prof: ColProfile = {
    table,
    column,
    duckType,
    mappedType,
    totalRows,
    nonNullRows,
    nullCount,
    distinctCount,
    duplicateRows,
    uniquePct,
    isUnique,
    distinctValues,
    sampled,
    isGenericBinary
  };
  cache.set(k, prof);
  return prof;
}

async function measureExactSqlOverlap(
  workspaceId: string,
  tableA: string,
  colA: string,
  tableB: string,
  colB: string,
  castText: boolean
): Promise<{
  matchedDistinct: number;
  unmatchedADistinct: number;
  unmatchedBDistinct: number;
  overlapAtoB: number;
  overlapBtoA: number;
}> {
  const qa = quoteIdent(tableA);
  const qb = quoteIdent(tableB);
  const ca = castText ? `CAST(${quoteIdent(colA)} AS VARCHAR)` : quoteIdent(colA);
  const cb = castText ? `CAST(${quoteIdent(colB)} AS VARCHAR)` : quoteIdent(colB);

  const res = await runRawSql(
    workspaceId,
    `WITH
       _a AS (SELECT DISTINCT ${ca} AS k FROM ${qa} WHERE ${quoteIdent(colA)} IS NOT NULL),
       _b AS (SELECT DISTINCT ${cb} AS k FROM ${qb} WHERE ${quoteIdent(colB)} IS NOT NULL)
     SELECT
       (SELECT COUNT(*) FROM _a) AS a_cnt,
       (SELECT COUNT(*) FROM _b) AS b_cnt,
       (SELECT COUNT(*) FROM _a INNER JOIN _b ON _a.k = _b.k) AS matched`,
    { maxRows: 1 }
  );
  const r = res.rows[0] || {};
  const aCnt = Number(r.a_cnt ?? 0);
  const bCnt = Number(r.b_cnt ?? 0);
  const matched = Number(r.matched ?? 0);
  return {
    matchedDistinct: matched,
    unmatchedADistinct: Math.max(0, aCnt - matched),
    unmatchedBDistinct: Math.max(0, bCnt - matched),
    overlapAtoB: aCnt > 0 ? Math.round((matched / aCnt) * 1000) / 10 : 0,
    overlapBtoA: bCnt > 0 ? Math.round((matched / bCnt) * 1000) / 10 : 0
  };
}

function measureNormalizedValueOverlap(
  workspaceId: string,
  profA: ColProfile,
  profB: ColProfile
): {
  exactMatched: number;
  exactOverlapAtoB: number;
  exactOverlapBtoA: number;
  normMatched: number;
  normOverlapAtoB: number;
  normOverlapBtoA: number;
  unmatchedA: number;
  unmatchedB: number;
  matchedSamples: string[];
  unmatchedASamples: string[];
  unmatchedBSamples: string[];
  requiresNormalization: boolean;
  sampled: boolean;
} | null {
  const valsA = profA.distinctValues;
  const valsB = profB.distinctValues;
  if (!valsA || !valsB || valsA.length === 0 || valsB.length === 0) return null;

  const setA = new Set(valsA);
  const setB = new Set(valsB);
  let exactMatched = 0;
  for (const v of setA) if (setB.has(v)) exactMatched++;
  const exactOverlapAtoB = Math.round((exactMatched / setA.size) * 1000) / 10;
  const exactOverlapBtoA = Math.round((exactMatched / setB.size) * 1000) / 10;

  const combinedHint = `${profA.table} ${profA.column} ${profB.table} ${profB.column}`;
  const normA = normalizeValuesForComparison(workspaceId, combinedHint, valsA);
  const normB = normalizeValuesForComparison(workspaceId, combinedHint, valsB);

  const normKeysA = new Map<string, string[]>();
  for (const [raw, info] of normA.entries()) {
    if (!info.key) continue;
    const arr = normKeysA.get(info.key) || [];
    arr.push(raw);
    normKeysA.set(info.key, arr);
  }
  const normKeysB = new Map<string, string[]>();
  for (const [raw, info] of normB.entries()) {
    if (!info.key) continue;
    const arr = normKeysB.get(info.key) || [];
    arr.push(raw);
    normKeysB.set(info.key, arr);
  }

  let matchedRawA = 0;
  let matchedRawB = 0;
  let normMatchedKeys = 0;
  const matchedSamples: string[] = [];
  const unmatchedASamples: string[] = [];
  const unmatchedBSamples: string[] = [];

  for (const [nk, rawsA] of normKeysA.entries()) {
    if (normKeysB.has(nk)) {
      normMatchedKeys++;
      matchedRawA += rawsA.length;
      if (matchedSamples.length < 5) {
        const sampleB = normKeysB.get(nk)![0];
        matchedSamples.push(rawsA[0] === sampleB ? rawsA[0] : `${rawsA[0]} ≈ ${sampleB}`);
      }
    } else if (unmatchedASamples.length < 5) {
      unmatchedASamples.push(rawsA[0]);
    }
  }
  for (const [nk, rawsB] of normKeysB.entries()) {
    if (normKeysA.has(nk)) {
      matchedRawB += rawsB.length;
    } else if (unmatchedBSamples.length < 5) {
      unmatchedBSamples.push(rawsB[0]);
    }
  }

  const normOverlapAtoB = Math.round((matchedRawA / setA.size) * 1000) / 10;
  const normOverlapBtoA = Math.round((matchedRawB / setB.size) * 1000) / 10;
  const requiresNormalization = normOverlapAtoB > exactOverlapAtoB + 5 || normOverlapBtoA > exactOverlapBtoA + 5;

  return {
    exactMatched,
    exactOverlapAtoB,
    exactOverlapBtoA,
    normMatched: normMatchedKeys,
    normOverlapAtoB,
    normOverlapBtoA,
    unmatchedA: Math.max(0, setA.size - matchedRawA),
    unmatchedB: Math.max(0, setB.size - matchedRawB),
    matchedSamples,
    unmatchedASamples,
    unmatchedBSamples,
    requiresNormalization,
    sampled: Boolean(profA.sampled || profB.sampled)
  };
}

function computeConfidence(params: {
  typeCompat: boolean;
  nameSim: number;
  semanticSim: number;
  exactOverlapPct: number;
  normOverlapPct: number;
  bestUniquePct: number;
  isManyToMany: boolean;
}): number {
  let score = 0;
  if (params.typeCompat) score += 15;
  score += Math.round(Math.max(params.nameSim, params.semanticSim * 0.9) * 20);
  const effectiveOverlap = Math.max(params.exactOverlapPct, params.normOverlapPct * 0.95);
  score += Math.round((Math.min(100, effectiveOverlap) / 100) * 45);
  score += Math.round((Math.min(100, params.bestUniquePct) / 100) * 20);
  if (params.isManyToMany) score = Math.min(score, 78);
  return Math.max(0, Math.min(100, score));
}

function classifyTier(rel: {
  valid: boolean;
  cardinality: RelationshipCardinality;
  confidence: number;
}): CandidateTier {
  if (rel.cardinality === 'many-to-many') return 'ambiguous';
  if (!rel.valid) return 'invalid';
  if (rel.confidence >= 80) return 'strong';
  if (rel.confidence >= 65) return 'probable';
  if (rel.confidence >= 45) return 'possible';
  return 'invalid';
}

/**
 * Comprehensive All-Column Deterministic Relationship Intelligence Engine.
 * Discovers 1:1, 1:N, N:1, N:M, Composite Keys, Bridge Tables, Semantic &
 * Value-Based Categorical Relationships across ALL eligible columns.
 */
export async function analyzeWorkspaceRelationships(
  workspaceId: string
): Promise<{
  relationships: TableRelationship[];
  tiers: Record<CandidateTier, TableRelationship[]>;
  summary: {
    total: number;
    oneToOne: number;
    oneToMany: number;
    manyToOne: number;
    manyToMany: number;
    composite: number;
    categorical: number;
    strong: number;
    probable: number;
    possible: number;
    ambiguous: number;
    bridgeTables: string[];
  };
}> {
  const schemas = await getAllTableSchemas(workspaceId);
  const cache = new Map<string, ColProfile>();
  const detected: TableRelationship[] = [];
  const seenPairs = new Set<string>();

  // Pre-profile all eligible columns once (pushdown in DuckDB)
  const eligibleByTable = new Map<string, { col: TableSchema['columns'][number]; prof: ColProfile }[]>();
  for (const t of schemas) {
    if (t.rowCount === 0) continue;
    const list: { col: TableSchema['columns'][number]; prof: ColProfile }[] = [];
    for (const c of t.columns) {
      if (!isEligibleColumn(t.name, c)) continue;
      const prof = await profileColumn(workspaceId, t.name, c.name, c.type, cache);
      if (prof.distinctCount === 0 || prof.isGenericBinary) continue;
      list.push({ col: c, prof });
    }
    eligibleByTable.set(t.name, list);
  }

  // 1. All-Column Single-Key Relationship Discovery (Strategies A, B, C, D, E)
  for (let i = 0; i < schemas.length; i++) {
    const tA = schemas[i];
    const colsA = eligibleByTable.get(tA.name);
    if (!colsA || colsA.length === 0) continue;

    for (let j = i + 1; j < schemas.length; j++) {
      const tB = schemas[j];
      const colsB = eligibleByTable.get(tB.name);
      if (!colsB || colsB.length === 0) continue;

      for (const { col: cA, prof: profA } of colsA) {
        for (const { col: cB, prof: profB } of colsB) {
          const compat = typesCompatible(cA.type, cB.type);
          // Date/Timestamp guard: only allow date joins when at least one side is a unique date dimension!
          const isDatePair =
            (profA.mappedType === 'date' || profA.mappedType === 'timestamp') &&
            (profB.mappedType === 'date' || profB.mappedType === 'timestamp');
          if (isDatePair) {
            const aIsDateDim = profA.isUnique && (DATE_DIM_TABLE_RE.test(tA.name) || /date_?key/i.test(cA.name));
            const bIsDateDim = profB.isUnique && (DATE_DIM_TABLE_RE.test(tB.name) || /date_?key/i.test(cB.name));
            if (!aIsDateDim && !bIsDateDim) continue;
          } else if (
            profA.mappedType === 'date' ||
            profA.mappedType === 'timestamp' ||
            profB.mappedType === 'date' ||
            profB.mappedType === 'timestamp'
          ) {
            continue;
          }

          const { nameSim, semanticSim, strategies } = computeNameAndSemanticSimilarity(
            cA.name,
            cB.name,
            tA.name,
            tB.name
          );

          // Candidate pruning for performance + false-positive safety:
          // - Always allow if nameSim >= 0.55 OR semanticSim >= 0.70 OR isDatePair
          // - For pure value-based discovery (Strategy D) on different column names:
          //   require compatible string/categorical columns where at least one side is unique or <= 100 distinct values
          const allowValueOnly =
            compat &&
            profA.mappedType === 'string' &&
            profB.mappedType === 'string' &&
            (profA.isUnique || profB.isUnique) &&
            Math.min(profA.distinctCount, profB.distinctCount) <= 100 &&
            Math.max(profA.distinctCount, profB.distinctCount) <= VALUE_SAMPLE_LIMIT;

          if (!isDatePair && nameSim < 0.55 && semanticSim < 0.7 && !allowValueOnly) continue;

          let exactOverlapAtoB = 0;
          let exactOverlapBtoA = 0;
          let normOverlapAtoB = 0;
          let normOverlapBtoA = 0;
          let matchedKeys = 0;
          let normMatchedKeys = 0;
          let unmatchedA = 0;
          let unmatchedB = 0;
          let matchedSamples: string[] | undefined;
          let unmatchedASamples: string[] | undefined;
          let unmatchedBSamples: string[] | undefined;
          let requiresNormalization = false;
          let sampled = false;

          if (profA.mappedType === 'string' && profB.mappedType === 'string' && profA.distinctValues && profB.distinctValues) {
            const vOv = measureNormalizedValueOverlap(workspaceId, profA, profB);
            if (!vOv) continue;
            exactOverlapAtoB = vOv.exactOverlapAtoB;
            exactOverlapBtoA = vOv.exactOverlapBtoA;
            normOverlapAtoB = vOv.normOverlapAtoB;
            normOverlapBtoA = vOv.normOverlapBtoA;
            matchedKeys = vOv.exactMatched;
            normMatchedKeys = vOv.normMatched;
            unmatchedA = vOv.unmatchedA;
            unmatchedB = vOv.unmatchedB;
            matchedSamples = vOv.matchedSamples;
            unmatchedASamples = vOv.unmatchedASamples;
            unmatchedBSamples = vOv.unmatchedBSamples;
            requiresNormalization = vOv.requiresNormalization;
            sampled = vOv.sampled;

            // If high-cardinality sampled string IDs have low sample overlap, verify exact overlap in DuckDB
            if (sampled && Math.max(normOverlapAtoB, normOverlapBtoA) < 40 && (nameSim >= 0.65 || semanticSim >= 0.75)) {
              const sqlOv = await measureExactSqlOverlap(workspaceId, tA.name, cA.name, tB.name, cB.name, !compat);
              exactOverlapAtoB = sqlOv.overlapAtoB;
              exactOverlapBtoA = sqlOv.overlapBtoA;
              normOverlapAtoB = sqlOv.overlapAtoB;
              normOverlapBtoA = sqlOv.overlapBtoA;
              matchedKeys = sqlOv.matchedDistinct;
              normMatchedKeys = sqlOv.matchedDistinct;
              unmatchedA = sqlOv.unmatchedADistinct;
              unmatchedB = sqlOv.unmatchedBDistinct;
              sampled = false;
            }
          } else {
            const sqlOv = await measureExactSqlOverlap(workspaceId, tA.name, cA.name, tB.name, cB.name, !compat);
            exactOverlapAtoB = sqlOv.overlapAtoB;
            exactOverlapBtoA = sqlOv.overlapBtoA;
            normOverlapAtoB = sqlOv.overlapAtoB;
            normOverlapBtoA = sqlOv.overlapBtoA;
            matchedKeys = sqlOv.matchedDistinct;
            normMatchedKeys = sqlOv.matchedDistinct;
            unmatchedA = sqlOv.unmatchedADistinct;
            unmatchedB = sqlOv.unmatchedBDistinct;
          }

          const bestExactOverlap = Math.max(exactOverlapAtoB, exactOverlapBtoA);
          const bestNormOverlap = Math.max(normOverlapAtoB, normOverlapBtoA);
          const bestMatched = Math.max(matchedKeys, normMatchedKeys);

          // Minimum evidence gates to eliminate false positives
          if (bestMatched === 0) continue;
          if (bestMatched < 2 && Math.min(profA.distinctCount, profB.distinctCount) > 1) continue;
          if (bestNormOverlap < 40) continue;
          // Pure value-only match with no name or semantic similarity requires strong overlap (>= 65%)
          if (nameSim < 0.55 && semanticSim < 0.7 && !isDatePair && bestNormOverlap < 65) continue;

          const activeStrategies = new Set<MatchStrategy>(strategies);
          if (bestNormOverlap >= 40) activeStrategies.add('value_overlap');
          if (isDatePair) activeStrategies.add('semantic');

          // Determine cardinality & canonical direction
          const fromTable = tA.name;
          const fromColumn = cA.name;
          const toTable = tB.name;
          const toColumn = cB.name;
          let exactOverlapPct = bestExactOverlap;
          let normOverlapPct = bestNormOverlap;
          let cardinality: RelationshipCardinality;
          let valid = true;
          let active = true;
          let warning: string | undefined;
          let fanOutRisk: 'none' | 'low' | 'medium' | 'high' | 'critical' = 'none';
          let avgChildrenPerParent: number | undefined;
          let recommendation = '';

          if (profA.isUnique && profB.isUnique) {
            cardinality = 'one-to-one';
            recommendation = `One-to-one (1:1): both "${tA.name}.${cA.name}" and "${tB.name}.${cB.name}" are 100% unique (${normOverlapPct}% value coverage).`;
          } else if (profA.isUnique && !profB.isUnique) {
            cardinality = 'one-to-many';
            exactOverlapPct = exactOverlapBtoA;
            normOverlapPct = normOverlapBtoA;
            avgChildrenPerParent =
              bestMatched > 0 ? Math.round((profB.nonNullRows / bestMatched) * 100) / 100 : undefined;
            recommendation = `One-to-many (1:N): unique parent "${tA.name}.${cA.name}" maps to ${avgChildrenPerParent ?? '?'} child row(s) per key in "${tB.name}.${cB.name}" (${normOverlapPct}% coverage).`;
          } else if (!profA.isUnique && profB.isUnique) {
            cardinality = 'many-to-one';
            exactOverlapPct = exactOverlapAtoB;
            normOverlapPct = normOverlapAtoB;
            avgChildrenPerParent =
              bestMatched > 0 ? Math.round((profA.nonNullRows / bestMatched) * 100) / 100 : undefined;
            recommendation = `Safe many-to-one (N:1) join: "${tA.name}.${cA.name}" references unique lookup "${tB.name}.${cB.name}" (${normOverlapPct}% coverage).`;
          } else {
            cardinality = 'many-to-many';
            valid = false;
            active = false;
            fanOutRisk = 'high';
            warning = `Many-to-many (N:M): neither "${tA.name}.${cA.name}" (${profA.uniquePct}% unique) nor "${tB.name}.${cB.name}" (${profB.uniquePct}% unique) is unique. Direct joining can multiply rows and inflate totals — use a bridge table or pre-aggregate.`;
            recommendation = 'Many-to-many detected: review carefully or route through a unique bridge/dimension table before aggregating.';
          }

          if (requiresNormalization) {
            warning = `${warning ? `${warning} ` : ''}Normalized value overlap (${normOverlapPct}%) exceeds raw exact overlap (${exactOverlapPct}%): standardize "${cA.name}" / "${cB.name}" before joining for full coverage.`;
          }
          if (!compat) {
            warning = `${warning ? `${warning} ` : ''}Type mismatch (${cA.type} vs ${cB.type}); explicit cast recommended.`;
          }

          const pairSig = `${fromTable}.${fromColumn}::${toTable}.${toColumn}`;
          if (seenPairs.has(pairSig)) continue;
          seenPairs.add(pairSig);

          const confidence = computeConfidence({
            typeCompat: compat,
            nameSim,
            semanticSim,
            exactOverlapPct,
            normOverlapPct,
            bestUniquePct: Math.max(profA.uniquePct, profB.uniquePct),
            isManyToMany: cardinality === 'many-to-many'
          });

          const tier = classifyTier({ valid, cardinality, confidence });
          if (tier === 'invalid' && cardinality !== 'many-to-many') continue;

          detected.push({
            id: newId('rel'),
            workspaceId,
            fromTable,
            fromColumn,
            toTable,
            toColumn,
            cardinality,
            joinType: 'LEFT',
            overlapPercent: Math.max(exactOverlapPct, normOverlapPct),
            isAutoDetected: true,
            active: tier === 'strong' && valid,
            valid,
            warning,
            confidence,
            tier,
            strategies: Array.from(activeStrategies),
            status: cardinality === 'many-to-many' ? 'ambiguous' : 'detected',
            evidence: {
              fromUniquePct: profA.uniquePct,
              toUniquePct: profB.uniquePct,
              fromNullCount: profA.nullCount,
              toNullCount: profB.nullCount,
              matchedKeys: bestMatched,
              unmatchedFromKeys: unmatchedA,
              unmatchedToKeys: unmatchedB,
              overlapPercent: Math.max(exactOverlapPct, normOverlapPct),
              exactOverlapPercent: exactOverlapPct,
              normalizedOverlapPercent: normOverlapPct,
              normalizedMatchedKeys: normMatchedKeys,
              nameSimilarity: Math.round(nameSim * 100),
              semanticSimilarity: Math.round(semanticSim * 100),
              typeCompatible: compat,
              sampled,
              requiresNormalization,
              matchedSamples,
              unmatchedFromSamples: unmatchedASamples,
              unmatchedToSamples: unmatchedBSamples,
              avgChildrenPerParent,
              fanOutRisk,
              recommendation
            }
          });
        }
      }
    }
  }

  // 2. Composite-Key Relationship Discovery (pairs of shared non-unique columns that become unique together)
  for (let i = 0; i < schemas.length; i++) {
    const tA = schemas[i];
    const colsA = eligibleByTable.get(tA.name);
    if (!colsA) continue;
    for (let j = i + 1; j < schemas.length; j++) {
      const tB = schemas[j];
      const colsB = eligibleByTable.get(tB.name);
      if (!colsB) continue;

      const sharedCols: { a: string; b: string }[] = [];
      for (const { col: cA, prof: pA } of colsA) {
        if (pA.isUnique) continue;
        const matchB = colsB.find(
          ({ col: cB, prof: pB }) =>
            !pB.isUnique && cB.name.toLowerCase() === cA.name.toLowerCase() && typesCompatible(cA.type, cB.type)
        );
        if (matchB) sharedCols.push({ a: cA.name, b: matchB.col.name });
      }

      if (sharedCols.length >= 2) {
        const pairA = [sharedCols[0].a, sharedCols[1].a];
        const pairB = [sharedCols[0].b, sharedCols[1].b];
        const compSql = `WITH
          _a AS (SELECT CAST(${quoteIdent(pairA[0])} AS VARCHAR) || '␟' || CAST(${quoteIdent(pairA[1])} AS VARCHAR) AS ck FROM ${quoteIdent(tA.name)} WHERE ${quoteIdent(pairA[0])} IS NOT NULL AND ${quoteIdent(pairA[1])} IS NOT NULL),
          _b AS (SELECT CAST(${quoteIdent(pairB[0])} AS VARCHAR) || '␟' || CAST(${quoteIdent(pairB[1])} AS VARCHAR) AS ck FROM ${quoteIdent(tB.name)} WHERE ${quoteIdent(pairB[0])} IS NOT NULL AND ${quoteIdent(pairB[1])} IS NOT NULL)
          SELECT
            (SELECT COUNT(*) FROM _a) AS a_rows,
            (SELECT COUNT(DISTINCT ck) FROM _a) AS a_dist,
            (SELECT COUNT(*) FROM _b) AS b_rows,
            (SELECT COUNT(DISTINCT ck) FROM _b) AS b_dist,
            (SELECT COUNT(*) FROM (SELECT DISTINCT ck FROM _a) x INNER JOIN (SELECT DISTINCT ck FROM _b) y ON x.ck = y.ck) AS matched`;
        const cRes = await runRawSql(workspaceId, compSql, { maxRows: 1 });
        const cr = cRes.rows[0] || {};
        const aRows = Number(cr.a_rows ?? 0);
        const aDist = Number(cr.a_dist ?? 0);
        const bRows = Number(cr.b_rows ?? 0);
        const bDist = Number(cr.b_dist ?? 0);
        const matched = Number(cr.matched ?? 0);
        const aUniq = aRows > 0 && aDist === aRows;
        const bUniq = bRows > 0 && bDist === bRows;

        if (matched > 0 && (aUniq || bUniq)) {
          const ovPct = Math.round((matched / Math.max(1, Math.min(aDist, bDist))) * 1000) / 10;
          if (ovPct >= 50) {
            const card: RelationshipCardinality = aUniq && bUniq ? 'one-to-one' : aUniq ? 'one-to-many' : 'many-to-one';
            const confidence = computeConfidence({
              typeCompat: true,
              nameSim: 1.0,
              semanticSim: 1.0,
              exactOverlapPct: ovPct,
              normOverlapPct: ovPct,
              bestUniquePct: 100,
              isManyToMany: false
            });
            detected.push({
              id: newId('rel'),
              workspaceId,
              fromTable: tA.name,
              fromColumn: pairA.join(' + '),
              toTable: tB.name,
              toColumn: pairB.join(' + '),
              compositeKeys: [
                { fromColumn: pairA[0], toColumn: pairB[0] },
                { fromColumn: pairA[1], toColumn: pairB[1] }
              ],
              cardinality: card,
              joinType: 'LEFT',
              overlapPercent: ovPct,
              isAutoDetected: true,
              active: confidence >= 80,
              valid: true,
              confidence,
              tier: classifyTier({ valid: true, cardinality: card, confidence }),
              strategies: ['composite', 'exact_name', 'value_overlap'],
              status: 'detected',
              evidence: {
                fromUniquePct: aRows > 0 ? Math.round((aDist / aRows) * 10000) / 100 : 0,
                toUniquePct: bRows > 0 ? Math.round((bDist / bRows) * 10000) / 100 : 0,
                fromNullCount: 0,
                toNullCount: 0,
                matchedKeys: matched,
                unmatchedFromKeys: Math.max(0, aDist - matched),
                unmatchedToKeys: Math.max(0, bDist - matched),
                overlapPercent: ovPct,
                exactOverlapPercent: ovPct,
                normalizedOverlapPercent: ovPct,
                nameSimilarity: 100,
                semanticSimilarity: 100,
                typeCompatible: true,
                fanOutRisk: 'none',
                recommendation: `Composite-key ${card} relationship on (${pairA.join(', ')}): neither column alone is unique, but their combination is unique.`
              }
            });
          }
        }
      }
    }
  }

  // 3. Bridge-Table Detection
  const bridgeTables = new Set<string>();
  for (const t of schemas) {
    const outgoingValid = detected.filter(
      (r) =>
        (r.fromTable === t.name && r.cardinality === 'many-to-one' && r.valid) ||
        (r.toTable === t.name && r.cardinality === 'one-to-many' && r.valid)
    );
    const parentTables = Array.from(
      new Set(outgoingValid.map((r) => (r.fromTable === t.name ? r.toTable : r.fromTable)))
    );
    if (parentTables.length >= 2 && t.columns.length <= 6) {
      bridgeTables.add(t.name);
      for (const rel of detected) {
        if (
          rel.cardinality === 'many-to-many' &&
          parentTables.includes(rel.fromTable) &&
          parentTables.includes(rel.toTable)
        ) {
          rel.bridgeTable = t.name;
          if (rel.evidence) {
            rel.evidence.recommendation = `Route through detected bridge table "${t.name}" instead of joining directly.`;
          }
        }
      }
    }
  }

  // Sort by tier priority then confidence descending
  const tierOrder: Record<CandidateTier, number> = { strong: 0, probable: 1, possible: 2, ambiguous: 3, invalid: 4 };
  detected.sort(
    (a, b) =>
      (tierOrder[a.tier || 'possible'] - tierOrder[b.tier || 'possible']) ||
      ((b.confidence ?? 0) - (a.confidence ?? 0))
  );

  const tiers: Record<CandidateTier, TableRelationship[]> = {
    strong: detected.filter((r) => r.tier === 'strong'),
    probable: detected.filter((r) => r.tier === 'probable'),
    possible: detected.filter((r) => r.tier === 'possible'),
    ambiguous: detected.filter((r) => r.tier === 'ambiguous'),
    invalid: detected.filter((r) => r.tier === 'invalid')
  };

  return {
    relationships: detected,
    tiers,
    summary: {
      total: detected.length,
      oneToOne: detected.filter((r) => r.cardinality === 'one-to-one').length,
      oneToMany: detected.filter((r) => r.cardinality === 'one-to-many').length,
      manyToOne: detected.filter((r) => r.cardinality === 'many-to-one').length,
      manyToMany: detected.filter((r) => r.cardinality === 'many-to-many').length,
      composite: detected.filter((r) => Boolean(r.compositeKeys && r.compositeKeys.length > 1)).length,
      categorical: detected.filter((r) => !r.strategies?.includes('identifier') && !r.strategies?.includes('composite')).length,
      strong: tiers.strong.length,
      probable: tiers.probable.length,
      possible: tiers.possible.length,
      ambiguous: tiers.ambiguous.length,
      bridgeTables: Array.from(bridgeTables)
    }
  };
}
