import crypto from 'node:crypto';
import { areSemanticallyDistinctLabels } from './labelSemantics.js';
import type {
  AnomalyCategory,
  AnomalyFinding,
  CleaningSuggestion,
  DryRunPreviewResult,
  FindingInspectResult,
  PrepFixOption,
  QualityDimensionScores,
  TableHealthReport,
  TableSchema,
  WorkspaceHealthAudit
} from '@wondertech/shared';
import {
  escapeSqlLiteral,
  executeStatement,
  getAllTableSchemas,
  invalidateSchema,
  profileTable,
  quoteIdent,
  runRawSql,
  sanitizeTableName,
  withConnection,
  countSqlStatements
} from './duckdb.js';
import { newId, store } from './store.js';

// ============================================================================
// WonderPrep Engine — Enterprise Data Quality, Anomaly Detection & Prep Suite
// ============================================================================

const NUMERIC_TYPE_RE = /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|HUGEINT|BIGINT)/i;
const DATE_TYPE_RE = /(DATE|TIME)/i;
const NON_NEGATIVE_COL_RE =
  /(^|_)(price|revenue|sales|amount|cost|qty|quantity|units|age|weight|duration|views|clicks|votes|population|salary|spend|freight|tax|fee|budget|count|distance|height|width|length|total_paid|order_total|gmv)(_|$)/i;
const PCT_COL_RE = /(^|_)(pct|percent|percentage|share_pct|margin_pct|rate_pct)(_|$)/i;
const HISTORICAL_DATE_COL_RE =
  /(^|_)(order_date|created_at|created_date|birth_date|dob|signup_date|invoice_date|ship_date|delivered_date|purchase_date|transaction_date|paid_at|hire_date|event_date)(_|$)/i;
const CANDIDATE_KEY_RE =
  /(^id$|_id$|^uuid$|^guid$|_key$|_code$|^sku$|^order_no$|^invoice_no$|^email$|^account_no$|^customer_no$)/i;

/** Placeholders that only ever mean "missing" — safe to convert to NULL automatically. */
const STRICT_NULL_STRINGS = [
  '',
  'n/a',
  'n.a.',
  '#n/a',
  'null',
  'nil',
  'nan',
  '-',
  '--',
  '---',
  '?',
  'tbd',
  'missing',
  'not available',
  '(blank)',
  '#value!',
  '#ref!',
  '#div/0!',
  'undefined'
];
/**
 * Tokens that are OFTEN placeholders but can be real values: NA = Namibia / North America, "None" = a genuine
 * answer ("Allergies: None"), "Unknown" = a deliberate category. Never converted automatically; flagged for review.
 */
const AMBIGUOUS_NULL_STRINGS = ['na', 'none', 'unknown', 'not applicable', 'not known'];

/**
 * True when SQL only reads (SELECT / WITH … SELECT / VALUES / FROM-first). Such a statement changes no table, so as
 * a transform it must be refused (or saved as a table) instead of "succeeding" with no effect.
 */
export function isQueryOnlySql(sql: string): boolean {
  const body = String(sql || '')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/^\(+/, '');
  if (!/^(SELECT|WITH|VALUES|FROM|TABLE)\b/i.test(body)) return false;
  // WITH … INSERT / UPDATE / DELETE are writes.
  if (/^WITH\b/i.test(body) && /\)\s*(INSERT|UPDATE|DELETE)\b/i.test(body)) return false;
  return true;
}
const DISGUISED_NULL_STRINGS = [...STRICT_NULL_STRINGS, ...AMBIGUOUS_NULL_STRINGS];
const STRICT_NULL_SQL_LIST = STRICT_NULL_STRINGS.map((s) => escapeSqlLiteral(s)).join(', ');
const AMBIGUOUS_NULL_SQL_LIST = AMBIGUOUS_NULL_STRINGS.map((s) => escapeSqlLiteral(s)).join(', ');
const DISGUISED_NULL_SQL_LIST = DISGUISED_NULL_STRINGS.map((s) => escapeSqlLiteral(s)).join(', ');

/**
 * Text -> DATE that never guesses silently between day-first and month-first.
 * - ISO dates / timestamps (2025-03-04, 2025-03-04T10:00:00Z) are parsed natively.
 * - Slash/dash/dot dates use `order`: 'dmy' or 'mdy' (resolve 'auto' per column with resolveDateOrder()).
 *   A value whose first part is > 12 is always day-first and whose second part is > 12 always month-first,
 *   so a column mixing both conventions still parses every unambiguous value correctly.
 * - 2-digit years (03/04/25) are parsed with %y (never as year 0025).
 * - Excel serial day numbers (e.g. 45658) are converted from the 1899-12-30 epoch.
 * - Results outside 1800-2200 are treated as unparseable.
 */
export function buildSmartDateExpr(colIdent: string, formatHint: 'auto' | 'mdy' | 'dmy' | 'iso' = 'auto', customFormat?: string): string {
  const s = `NULLIF(TRIM(CAST(${colIdent} AS VARCHAR)), '')`;
  if (customFormat && customFormat.trim()) {
    return `CAST(TRY_STRPTIME(${s}, ${escapeSqlLiteral(customFormat.trim())}) AS DATE)`;
  }
  const order: 'dmy' | 'mdy' = formatHint === 'mdy' ? 'mdy' : 'dmy';
  // Each value is routed by its shape to one or two direct strptime calls (no per-row lists or repeated
  // regex extraction). The resolved order is tried first; the other order only succeeds when the value
  // proves it (e.g. 25/03 can only be day-first), so a mixed column still parses correctly.
  const dmy = (y: string) => [`%d/%m/${y}`, `%m/%d/${y}`];
  const mdy = (y: string) => [`%m/%d/${y}`, `%d/%m/${y}`];
  const numericPart = `regexp_extract(regexp_replace(${s}, '[.\\-]', '/', 'g'), '^(\\d{1,2}/\\d{1,2}/\\d{2,4})', 1)`;
  const tryFormats = (fmts: string[]) => `COALESCE(${fmts.map((f) => `CAST(TRY_STRPTIME(${numericPart}, ${escapeSqlLiteral(f)}) AS DATE)`).join(', ')})`;
  const fourDigit = tryFormats(order === 'dmy' ? dmy('%Y') : mdy('%Y'));
  const twoDigit = tryFormats(order === 'dmy' ? dmy('%y') : mdy('%y'));
  const textMonth = ['%d %b %Y', '%d %B %Y', '%b %d, %Y', '%B %d, %Y', '%d-%b-%Y', '%d-%b-%y', '%b %d %Y', '%B %d %Y']
    .map((f) => `CAST(TRY_STRPTIME(${s}, ${escapeSqlLiteral(f)}) AS DATE)`)
    .join(', ');
  const iso = `COALESCE(TRY_CAST(${s} AS DATE), CAST(TRY_CAST(${s} AS TIMESTAMP) AS DATE), CAST(TRY_STRPTIME(LEFT(regexp_replace(${s}, '[.\\-]', '/', 'g'), 10), '%Y/%m/%d') AS DATE))`;
  const inRange = (expr: string) => `(CASE WHEN year(${expr}) BETWEEN 1800 AND 2200 THEN ${expr} END)`;
  return `(CASE
      WHEN ${s} IS NULL THEN NULL
      WHEN regexp_matches(${s}, '^\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}') THEN ${inRange(iso)}
      WHEN regexp_matches(${s}, '^\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}([ T].*)?$') THEN ${inRange(fourDigit)}
      WHEN regexp_matches(${s}, '^\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2}([ T].*)?$') THEN ${twoDigit}
      WHEN regexp_matches(${s}, '^\\d{5}(\\.\\d+)?$') THEN CASE WHEN TRY_CAST(${s} AS DOUBLE) BETWEEN 20000 AND 80000 THEN CAST(DATE '1899-12-30' + CAST(FLOOR(TRY_CAST(${s} AS DOUBLE)) AS INTEGER) AS DATE) END
      WHEN regexp_matches(${s}, '^\\d{8}$') THEN ${inRange(`CAST(TRY_STRPTIME(${s}, '%Y%m%d') AS DATE)`)}
      WHEN regexp_matches(${s}, '(?i)^(\\d{1,2}[ -])?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?[ ,-]+\\d') THEN ${inRange(`COALESCE(${textMonth})`)}
    END)`;
}

/**
 * Decide day-first vs month-first for a text date column from its own values:
 * values like 25/03/2024 prove day-first, 03/25/2024 prove month-first. Ambiguous-only columns default to
 * day-first (international convention) and are reported so the user can override with an explicit hint.
 */
export async function resolveDateOrder(
  workspaceId: string,
  table: string,
  column: string
): Promise<{ order: 'dmy' | 'mdy'; evidence: { dayFirst: number; monthFirst: number; ambiguous: number }; ambiguous: boolean }> {
  const qc = quoteIdent(column);
  const parts = `regexp_extract(regexp_replace(TRIM(CAST(${qc} AS VARCHAR)), '[.\\-]', '/', 'g'), '^(\\d{1,2})/(\\d{1,2})/(\\d{2}|\\d{4})', ['a', 'b', 'y'])`;
  try {
    const r = await runRawSql(
      workspaceId,
      `WITH p AS (SELECT TRY_CAST(${parts}.a AS INTEGER) AS a, TRY_CAST(${parts}.b AS INTEGER) AS b FROM ${quoteIdent(table)} WHERE ${qc} IS NOT NULL)
       SELECT COUNT(*) FILTER (WHERE a > 12 AND b <= 12) AS d, COUNT(*) FILTER (WHERE b > 12 AND a <= 12) AS m, COUNT(*) FILTER (WHERE a <= 12 AND b <= 12) AS amb FROM p`,
      { maxRows: 1 }
    );
    const d = Number(r.rows[0]?.d ?? 0);
    const m = Number(r.rows[0]?.m ?? 0);
    const amb = Number(r.rows[0]?.amb ?? 0);
    return { order: m > d ? 'mdy' : 'dmy', evidence: { dayFirst: d, monthFirst: m, ambiguous: amb }, ambiguous: d === 0 && m === 0 && amb > 0 };
  } catch {
    return { order: 'dmy', evidence: { dayFirst: 0, monthFirst: 0, ambiguous: 0 }, ambiguous: true };
  }
}

/**
 * Messy text -> number without inventing values:
 *  - currency symbols / ISO codes, %, spaces, NBSP and apostrophe separators are removed;
 *  - (1,200) and 1200- are negative (accounting style);
 *  - 1,234.56 / 1.234,56 / 1 234,56 / 1'234.56 are all 1234.56, and Indian 2,50,000 is 250000 (the last separator is the decimal mark;
 *    a lone comma followed by exactly 3 digits is a thousands separator);
 *  - scientific notation (1.5e3) is kept;
 *  - anything still containing other text (e.g. "Room 12B", "5-10", "N/A") becomes NULL instead of a wrong number.
 */
export function buildNumericExpr(colIdent: string): string {
  const t0 = `TRIM(CAST(${colIdent} AS VARCHAR))`;
  const neg = `(regexp_matches(${t0}, '^\\(.*\\)$') OR regexp_matches(${t0}, '^[^-]*\\d\\s*-$'))`;
  const stripped = `regexp_replace(regexp_replace(LOWER(${t0}), '(us\\$|usd|eur|gbp|ghs|ghc|gh₵|ngn|kes|zar|inr|cad|aud|jpy|cny|chf|egp|xof|xaf|rs\\.?)', '', 'g'), '[$€£¥₹₦₵¢%''’\\s\\x{00A0}()]', '', 'g')`;
  const t2 = `regexp_replace(${stripped}, '-$', '')`;
  const lastComma = `(LENGTH(${t2}) - strpos(reverse(${t2}), ','))`;
  const lastDot = `(LENGTH(${t2}) - strpos(reverse(${t2}), '.'))`;
  const normalized = `CASE
      WHEN NOT regexp_matches(${t2}, '^[+-]?[0-9.,]*[0-9]([eE][+-]?[0-9]+)?$') THEN NULL
      WHEN ${t2} LIKE '%.%' AND ${t2} LIKE '%,%' THEN CASE WHEN ${lastComma} > ${lastDot} THEN replace(replace(${t2}, '.', ''), ',', '.') ELSE replace(${t2}, ',', '') END
      WHEN ${t2} LIKE '%,%' THEN CASE WHEN regexp_matches(${t2}, '^[+-]?[0-9]{1,3}(,[0-9]{3})+$') OR regexp_matches(${t2}, '^[+-]?[0-9]{1,2}(,[0-9]{2})+,[0-9]{3}$') THEN replace(${t2}, ',', '') ELSE replace(${t2}, ',', '.') END
      WHEN regexp_matches(${t2}, '^[+-]?[0-9]{1,3}(\\.[0-9]{3}){2,}$') THEN replace(${t2}, '.', '')
      ELSE ${t2}
    END`;
  return `(CASE WHEN ${t0} IS NULL OR ${t0} = '' THEN NULL ELSE (CASE WHEN ${neg} THEN -1 ELSE 1 END) * TRY_CAST(${normalized} AS DOUBLE) END)`;
}

export function buildBooleanExpr(colIdent: string): string {
  const norm = `LOWER(TRIM(CAST(${colIdent} AS VARCHAR)))`;
  return `CASE
    WHEN ${norm} IN ('true', 't', 'yes', 'y', '1', '1.0', 'on', 'active', 'enabled', 'checked', '✓', '✔', 'si', 'sí', 'oui', 'ja') THEN TRUE
    WHEN ${norm} IN ('false', 'f', 'no', 'n', '0', '0.0', 'off', 'inactive', 'disabled', 'unchecked', '✗', '✘', 'non', 'nein') THEN FALSE
    ELSE NULL
  END`;
}

function gradeFromScore(score: number): 'A' | 'B' | 'C' | 'D' | 'F' {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

function roundPct(count: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.round((count / total) * 1000) / 10);
}

/** Check if a table in DuckDB is a VIEW (e.g. from zero-copy attach). */
export async function isTableAView(workspaceId: string, tableName: string): Promise<boolean> {
  try {
    const res = await runRawSql(
      workspaceId,
      `SELECT table_type FROM information_schema.tables WHERE table_schema = 'main' AND table_name = ${escapeSqlLiteral(tableName)} LIMIT 1`
    );
    return String(res.rows[0]?.table_type || '').toUpperCase() === 'VIEW';
  } catch {
    return false;
  }
}

/** Ensure a VIEW is safely materialized into a BASE TABLE before running mutating SQL. */
/**
 * Second-stage filter for fuzzy typo candidates (string similarity alone merges real, distinct labels).
 * A pair is a plausible misspelling only when:
 *  - the canonical spelling is clearly dominant (>= 4x as frequent) — distinct labels such as "Iran"/"Iraq",
 *    "Visa"/"Vista" or "Admin"/"Admit" are each common in their own right;
 *  - the difference is not a short code token ("Size M"/"Size L", "Class A"/"Class B", "Tier 1"/"Tier 2");
 *  - one is not a negation of the other ("Paid"/"Unpaid", "Active"/"Inactive");
 *  - one is not a longer word that merely extends the other ("Low"/"Lower", "Niger"/"Nigeria"),
 *    except plurals ("Electronic"/"Electronics").
 */
export function isPlausibleTypoPair(canonical: string, variant: string, canonCount: number, variantCount: number): boolean {
  const a = canonical.trim().toLowerCase();
  const b = variant.trim().toLowerCase();
  if (!a || !b || a === b) return false;
  // "Darkness - lights unlit" vs "Darkness - lights lit": alike in spelling, opposite in meaning. Never a typo.
  if (areSemanticallyDistinctLabels(canonical, variant)) return false;
  if (canonCount < 4 * Math.max(1, variantCount)) return false;

  const tokA = a.split(/[\s\-_/.,()]+/).filter(Boolean);
  const tokB = b.split(/[\s\-_/.,()]+/).filter(Boolean);
  if (tokA.length === tokB.length) {
    const diffs = tokA.map((t, i) => [t, tokB[i]] as const).filter(([x, y]) => x !== y);
    if (diffs.length === 1 && Math.min(diffs[0][0].length, diffs[0][1].length) <= 2) return false;
  }

  const negations = ['un', 'in', 'non', 'non-', 'non ', 'dis', 'im', 'ir', 'il', 'not ', 'not-'];
  for (const p of negations) {
    if (a === p + b || b === p + a) return false;
  }

  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (longer.startsWith(shorter) && longer !== shorter) {
    const ext = longer.slice(shorter.length);
    if (!/^(s|es)$/.test(ext)) return false;
  }
  return true;
}

export async function ensureMaterializedBaseTable(workspaceId: string, tableName: string): Promise<boolean> {
  const isView = await isTableAView(workspaceId, tableName);
  if (!isView) return false;
  const qt = quoteIdent(tableName);
  const tmp = quoteIdent(`_wt_mat_${Date.now()}`);
  await withConnection(workspaceId, async (conn) => {
    // One transaction: a failure part-way never leaves the workspace with neither the view nor the table.
    await conn.run(`CREATE TEMP TABLE ${tmp} AS SELECT * FROM main.${qt}`);
    try {
      await conn.run('BEGIN TRANSACTION');
      await conn.run(`DROP VIEW main.${qt}`);
      await conn.run(`CREATE TABLE main.${qt} AS SELECT * FROM ${tmp}`);
      await conn.run('COMMIT');
    } catch (err) {
      await conn.run('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      await conn.run(`DROP TABLE IF EXISTS ${tmp}`).catch(() => undefined);
    }
  });
  invalidateSchema(workspaceId);
  return true;
}

// ============================================================================
// 1. Deep Multi-Dimensional Anomaly & Inconsistency Audit
// ============================================================================

const AUDIT_FULL_SCAN_LIMIT = Number(process.env.AUDIT_FULL_SCAN_ROWS || 2_000_000);
const AUDIT_SAMPLE_ROWS = Number(process.env.AUDIT_SAMPLE_ROWS || 500_000);

/**
 * Very large tables are audited on a reproducible random sample instead of skipping checks: every detector runs,
 * row counts are scaled to the full table and every finding is labelled as an estimate. Fixes still target the
 * real table, and the Live Inspector / dry-run preview always work on the full data.
 */
async function auditLargeTableBySample(workspaceId: string, table: TableSchema): Promise<TableHealthReport> {
  const sampleName = `__wt_audit_sample_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  await executeStatement(
    workspaceId,
    `CREATE TABLE main.${quoteIdent(sampleName)} AS SELECT * FROM main.${quoteIdent(table.name)} USING SAMPLE reservoir(${AUDIT_SAMPLE_ROWS} ROWS) REPEATABLE (42)`
  );
  try {
    const sampleSchema = await profileTable(workspaceId, sampleName);
    const report = await auditTableHealth(workspaceId, sampleSchema, { isSample: true });
    const factor = table.rowCount / Math.max(1, sampleSchema.rowCount);
    const remap = (text: string) => text.split(sampleName).join(table.name);
    const findings = (JSON.parse(remap(JSON.stringify(report.findings))) as AnomalyFinding[]).map((f) => ({
      ...f,
      estimated: true,
      affectedRows: Math.round((f.affectedRows || 0) * (f.category === 'schema' || f.detector === 'messy_column_names' ? 1 : factor)),
      title: `${f.title} — measured on a ${sampleSchema.rowCount.toLocaleString()}-row random sample (≈${f.affectedPct}% of all rows)`
    }));
    return { ...report, tableName: table.name, rowCount: table.rowCount, sampledRows: sampleSchema.rowCount, findings };
  } finally {
    await executeStatement(workspaceId, `DROP TABLE IF EXISTS main.${quoteIdent(sampleName)}`).catch(() => undefined);
  }
}

export async function auditTableHealth(workspaceId: string, table: TableSchema, opts: { isSample?: boolean } = {}): Promise<TableHealthReport> {
  if (!opts.isSample && table.rowCount > AUDIT_FULL_SCAN_LIMIT) {
    try {
      return await auditLargeTableBySample(workspaceId, table);
    } catch {
      // fall through to the guarded full-table path below
    }
  }
  const qt = quoteIdent(table.name);
  const findings: AnomalyFinding[] = [];
  const totalRows = table.rowCount;
  const isView = await isTableAView(workspaceId, table.name);

  // Dimension penalty accumulators (start at 100, subtract weighted penalties)
  const dims: QualityDimensionScores = {
    completeness: 100,
    uniqueness: 100,
    validity: 100,
    consistency: 100,
    accuracy: 100,
    integrity: 100
  };

  if (totalRows === 0) {
    findings.push({
      id: newId('anom'),
      tableName: table.name,
      category: 'schema',
      detector: 'empty_table',
      severity: 'high',
      title: `Table "${table.name}" has 0 rows`,
      detail: 'This table contains no records and will produce empty visuals or joins.',
      affectedRows: 0,
      affectedPct: 100,
      autoSafe: false,
      recommendedAction: 'Drop empty table or re-upload data',
      recommendedOp: { type: 'drop_table', table: table.name },
      sql: `DROP TABLE IF EXISTS ${qt}`
    });
    return {
      tableName: table.name,
      rowCount: 0,
      columnCount: table.columns.length,
      isView,
      healthScore: 40,
      grade: 'F',
      dimensions: { completeness: 0, uniqueness: 100, validity: 100, consistency: 100, accuracy: 100, integrity: 100 },
      findings,
      summary: { totalFindings: 1, high: 1, medium: 0, low: 0, autoSafeCount: 0, reviewCount: 1 },
      auditedAt: new Date().toISOString()
    };
  }

  // Guardrail for massive tables (>5M rows): sample or skip expensive full scans
  const isVeryLarge = !opts.isSample && totalRows > AUDIT_FULL_SCAN_LIMIT;

  // --- 1A. Exact Row Duplicates ---
  if (!isVeryLarge) {
    try {
      const dupRes = await runRawSql(
        workspaceId,
        `SELECT ${totalRows} - (SELECT COUNT(*) FROM (SELECT DISTINCT * FROM ${qt})) AS dup_cnt`
      );
      const dupCnt = Number(dupRes.rows[0]?.dup_cnt ?? 0);
      if (dupCnt > 0) {
        const pct = roundPct(dupCnt, totalRows);
        dims.uniqueness -= Math.min(45, Math.max(8, pct * 1.5));
        // Without a transaction/order ID, two identical rows can be two real purchases (same shop, same price,
        // same day). Removing them would undercount, so they are offered for review instead of pre-selected.
        const hasIdColumn = table.columns.some((c) => CANDIDATE_KEY_RE.test(c.name) && !/^(row_?key|row_?id)$/i.test(c.name));
        const looksLikeLog = !hasIdColumn && table.columns.some((c) => DATE_TYPE_RE.test(c.type)) && table.columns.some((c) => NUMERIC_TYPE_RE.test(c.type) && c.isMeasure);
        findings.push({
          id: newId('anom'),
          tableName: table.name,
          category: 'duplicates',
          detector: 'exact_row_duplicates',
          severity: looksLikeLog ? 'low' : pct >= 5 ? 'high' : 'medium',
          title: `${dupCnt.toLocaleString()} exact duplicate rows (${pct}%)`,
          detail: looksLikeLog
            ? `Identical rows across all ${table.columns.length} columns. This table has no transaction ID, so these may be genuine repeat purchases (same place, price and day). Remove them only if you know they were entered twice.`
            : `Identical rows across all ${table.columns.length} columns will inflate SUM/COUNT aggregations.`,
          affectedRows: dupCnt,
          affectedPct: pct,
          autoSafe: !looksLikeLog,
          recommendedAction: `Remove ${dupCnt.toLocaleString()} exact duplicate rows`,
          recommendedOp: { type: 'dedupe', table: table.name },
          sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT DISTINCT * FROM ${qt}`,
          alternativeFixes: [
            {
              label: 'Remove & Quarantine Duplicates',
              description: `Move removed duplicates into "${table.name}_quarantine" for audit`,
              autoSafe: true,
              op: { type: 'dedupe', table: table.name, quarantine: true }
            }
          ]
        });
      }
    } catch {
      // ignore
    }
  }

  // --- 1A-bis. Spreadsheet total lines ---
  // A "Total" line typed under the data (no date, no labels, only the amount) is counted again in every SUM.
  // Flag rows whose labels are all blank and whose amount equals the sum of the other rows.
  if (!isVeryLarge && totalRows >= 5) {
    const labelCols = table.columns.filter((c) => !NUMERIC_TYPE_RE.test(c.type) && c.nullPercent < 50 && !/comment|note|remark|description|memo/i.test(c.name));
    const amountCols = table.columns.filter((c) => NUMERIC_TYPE_RE.test(c.type) && c.isMeasure && c.nullPercent < 100);
    if (labelCols.length >= 1 && amountCols.length >= 1) {
      try {
        const blank = labelCols.map((c) => `${quoteIdent(c.name)} IS NULL`).join(' AND ');
        const a = quoteIdent(amountCols[0].name);
        const r = await runRawSql(
          workspaceId,
          `SELECT COUNT(*) FILTER (WHERE ${blank} AND ${a} IS NOT NULL) AS cand,
                  COALESCE(SUM(TRY_CAST(${a} AS DOUBLE)) FILTER (WHERE ${blank}), 0) AS cand_sum,
                  COALESCE(SUM(TRY_CAST(${a} AS DOUBLE)) FILTER (WHERE NOT (${blank})), 0) AS rest_sum
           FROM ${qt}`
        );
        const cand = Number(r.rows[0]?.cand ?? 0);
        const candSum = Number(r.rows[0]?.cand_sum ?? 0);
        const restSum = Number(r.rows[0]?.rest_sum ?? 0);
        const isGrandTotal = Math.abs(restSum) > 0 && Math.abs(candSum - restSum) <= Math.max(0.011, Math.abs(restSum) * 0.0005);
        // Rows with an amount but no date and no labels at all cannot be a transaction: they are grand totals or
        // subtotals typed into the sheet. Only flag when they are rare, so a sparsely filled table is not mistaken.
        if (cand >= 1 && cand <= Math.max(3, Math.floor(totalRows * 0.02))) {
          const labels = labelCols.map((c) => c.name).join(' / ');
          findings.push({
            id: newId('anom'),
            tableName: table.name,
            columnName: amountCols[0].name,
            category: 'duplicates',
            detector: 'spreadsheet_total_rows',
            severity: 'high',
            title: `${cand} spreadsheet total/subtotal line(s) counted as data in "${table.name}"`,
            detail: isGrandTotal
              ? `${cand === 1 ? 'A row has' : `${cand} rows have`} no ${labels} and "${amountCols[0].name}" = ${Math.round(candSum * 100) / 100}, exactly the sum of the other rows. Left in, it doubles this table's total.`
              : `${cand === 1 ? 'A row has' : `${cand} rows have`} an amount (${Math.round(candSum * 100) / 100} in all) but no ${labels}: these are subtotal lines, not records. Left in, they inflate every total.`,
            affectedRows: cand,
            affectedPct: roundPct(cand, totalRows),
            autoSafe: true,
            recommendedAction: `Remove ${cand} total line(s) (rows with no ${labelCols.map((c) => c.name).join(', ')})`,
            recommendedOp: { type: 'drop_null_rows', table: table.name, columns: labelCols.map((c) => c.name), match: 'all', quarantine: true }
          });
        }
      } catch {
        // ignore
      }
    }
  }

  // --- 1A-ter. Completely blank rows (empty spreadsheet lines between blocks) ---
  if (!isVeryLarge && totalRows >= 2 && table.columns.length >= 2) {
    try {
      const allNull = table.columns.map((c) => `${quoteIdent(c.name)} IS NULL`).join(' AND ');
      const r = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM ${qt} WHERE ${allNull}`);
      const blankCnt = Number(r.rows[0]?.c ?? 0);
      if (blankCnt > 0 && blankCnt < totalRows) {
        findings.push({
          id: newId('anom'),
          tableName: table.name,
          category: 'missing',
          detector: 'blank_rows',
          severity: 'medium',
          title: `${blankCnt.toLocaleString()} completely blank row(s)`,
          detail: `Every column is empty on ${blankCnt === 1 ? 'this row' : 'these rows'} (empty lines in the source sheet). They add to row counts and averages but hold no data.`,
          affectedRows: blankCnt,
          affectedPct: roundPct(blankCnt, totalRows),
          autoSafe: true,
          recommendedAction: `Remove ${blankCnt.toLocaleString()} blank row(s)`,
          recommendedOp: { type: 'drop_null_rows', table: table.name, columns: table.columns.map((c) => c.name), match: 'all' }
        });
      }
    } catch {
      // ignore
    }
  }

  // --- 1B. Key / Entity Duplicates (Same ID, Conflicting Attributes) ---
  if (!isVeryLarge && totalRows >= 5) {
    const candidateKeys = table.columns.filter(
      (c) =>
        CANDIDATE_KEY_RE.test(c.name) &&
        c.nullPercent < 20 &&
        c.distinctCount > totalRows * 0.5 &&
        c.distinctCount < totalRows
    );
    for (const keyCol of candidateKeys.slice(0, 3)) {
      try {
        const qc = quoteIdent(keyCol.name);
        const r = await runRawSql(
          workspaceId,
          `WITH k AS (
             SELECT ${qc} AS k_val, COUNT(*) AS cnt
             FROM ${qt}
             WHERE ${qc} IS NOT NULL
             GROUP BY 1
             HAVING COUNT(*) > 1
           )
           SELECT COALESCE(SUM(cnt - 1), 0) AS extra_rows, COUNT(*) AS dup_keys FROM k`
        );
        const extraRows = Number(r.rows[0]?.extra_rows ?? 0);
        const dupKeys = Number(r.rows[0]?.dup_keys ?? 0);
        if (extraRows > 0) {
          const pct = roundPct(extraRows, totalRows);
          dims.uniqueness -= Math.min(35, Math.max(6, pct * 1.2));
          const sampleR = await runRawSql(
            workspaceId,
            `SELECT CAST(${qc} AS VARCHAR) AS v, COUNT(*) AS c FROM ${qt} WHERE ${qc} IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1 ORDER BY c DESC LIMIT 5`
          );
          const samples = sampleR.rows.map((row) => `${row.v} (${row.c}x)`);
          findings.push({
            id: newId('anom'),
            tableName: table.name,
            columnName: keyCol.name,
            category: 'duplicates',
            detector: 'key_entity_duplicates',
            severity: pct >= 3 ? 'high' : 'medium',
            title: `${dupKeys.toLocaleString()} duplicate key(s) in "${keyCol.name}" (${extraRows.toLocaleString()} extra rows)`,
            detail: `Identifier "${keyCol.name}" repeats across rows (possibly with conflicting values). This breaks many-to-one joins and causes fan-out inflation.`,
            affectedRows: extraRows,
            affectedPct: pct,
            autoSafe: false,
            sampleValues: samples,
            recommendedAction: `Deduplicate by "${keyCol.name}" keeping the most complete record`,
            recommendedOp: { type: 'dedupe_by_key', table: table.name, keys: [keyCol.name], strategy: 'most_complete' },
            alternativeFixes: [
              {
                label: 'Flag Duplicates Only (Non-Destructive)',
                description: `Keep all rows and add "${keyCol.name}_is_duplicate" boolean column`,
                autoSafe: true,
                op: { type: 'flag_duplicates', table: table.name, keys: [keyCol.name] }
              },
              {
                label: 'Keep Most Complete & Quarantine',
                description: `Keep row with fewest NULLs per ${keyCol.name}; save extras to quarantine`,
                autoSafe: false,
                op: { type: 'dedupe_by_key', table: table.name, keys: [keyCol.name], strategy: 'most_complete', quarantine: true }
              },
              {
                label: 'Keep First Occurrence',
                description: `Keep first row per ${keyCol.name}`,
                autoSafe: false,
                op: { type: 'dedupe_by_key', table: table.name, keys: [keyCol.name], strategy: 'keep_first' }
              },
              {
                label: 'Keep Last Occurrence',
                description: `Keep last row per ${keyCol.name}`,
                autoSafe: false,
                op: { type: 'dedupe_by_key', table: table.name, keys: [keyCol.name], strategy: 'keep_last' }
              }
            ]
          });
        }
      } catch {
        // ignore
      }
    }
  }

  // --- 2. Column-Level Deep Inspection ---
  let messyColNamesCount = 0;

  for (const col of table.columns) {
    const qc = quoteIdent(col.name);
    const isNumeric = NUMERIC_TYPE_RE.test(col.type);
    const isDate = DATE_TYPE_RE.test(col.type);
    const isVarchar = /VARCHAR|TEXT|STRING/i.test(col.type);

    // 2A. Messy column names
    const cleanColName = col.name
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase();
    if (cleanColName && cleanColName !== col.name) {
      messyColNamesCount++;
    }

    // 2B. 100% Empty Column
    if (col.nullPercent === 100) {
      dims.completeness -= 12;
      findings.push({
        id: newId('anom'),
        tableName: table.name,
        columnName: col.name,
        category: 'missing',
        detector: 'empty_column',
        severity: 'medium',
        title: `Column "${col.name}" is 100% empty (all NULL)`,
        detail: `Every row in "${col.name}" is NULL. Dropping it keeps the schema clean.`,
        affectedRows: totalRows,
        affectedPct: 100,
        autoSafe: false,
        recommendedAction: `Drop completely empty column "${col.name}"`,
        recommendedOp: { type: 'drop_column', table: table.name, column: col.name },
        sql: `ALTER TABLE ${qt} DROP COLUMN ${qc}`
      });
      continue;
    }

    // 2B-bis. Side notes beside the table: an unnamed spreadsheet column ("column8", "Unnamed: 7") that is
    // almost entirely empty holds a few cells typed next to the data (a side sum, a label). It is not a field
    // of the records: filling it with a median or 'Unknown' would invent values on every row.
    if (col.nullPercent >= 90 && /^(column_?\d+|unnamed.*|field_?\d+|_?c\d+)$/i.test(col.name)) {
      findings.push({
        id: newId('anom'),
        tableName: table.name,
        columnName: col.name,
        category: 'schema',
        detector: 'side_notes_column',
        severity: 'medium',
        title: `"${col.name}" holds side notes, not data (${col.nullPercent}% empty)`,
        detail: `This unnamed column has only ${(totalRows - col.nullCount).toLocaleString()} filled cell(s), e.g. ${col.sampleValues.slice(0, 3).map((v) => `"${String(v)}"`).join(', ')}: notes or side calculations typed beside the table.`,
        affectedRows: totalRows - col.nullCount,
        affectedPct: roundPct(totalRows - col.nullCount, totalRows),
        autoSafe: true,
        recommendedAction: `Drop side-notes column "${col.name}"`,
        recommendedOp: { type: 'drop_column', table: table.name, column: col.name },
        sql: `ALTER TABLE ${qt} DROP COLUMN ${qc}`
      });
      continue;
    }

    // 2C. Zero-Variance / Constant Column
    if (totalRows >= 15 && col.distinctCount === 1 && col.nullPercent === 0) {
      findings.push({
        id: newId('anom'),
        tableName: table.name,
        columnName: col.name,
        category: 'schema',
        detector: 'constant_column',
        severity: 'low',
        title: `Constant column "${col.name}" (single unique value)`,
        detail: `All ${totalRows.toLocaleString()} rows have the exact same value (${String(col.sampleValues[0] ?? '')}).`,
        affectedRows: totalRows,
        affectedPct: 100,
        autoSafe: false,
        sampleValues: col.sampleValues.slice(0, 1).map(String),
        recommendedAction: `Drop zero-variance column "${col.name}" (optional)`,
        recommendedOp: { type: 'drop_column', table: table.name, column: col.name },
        sql: `ALTER TABLE ${qt} DROP COLUMN ${qc}`
      });
    }

    // 2D. Partial NULLs
    if (col.nullPercent > 0 && col.nullPercent < 100) {
      dims.completeness -= Math.min(20, col.nullPercent * 0.25);
      const severity: 'high' | 'medium' | 'low' = col.nullPercent >= 20 ? 'high' : col.nullPercent >= 5 ? 'medium' : 'low';
      if (isNumeric) {
        // A missing money amount is unknown, not "the median purchase": imputing it invents spending/revenue
        // that is then summed into every total. For amounts the default is to leave them empty.
        const moneyCol = NON_NEGATIVE_COL_RE.test(col.name) && col.isMeasure !== false;
        findings.push({
          id: newId('anom'),
          tableName: table.name,
          columnName: col.name,
          category: 'missing',
          detector: 'missing_numeric',
          severity,
          title: `${col.nullCount.toLocaleString()} missing numeric values (${col.nullPercent}%) in "${col.name}"`,
          detail: moneyCol
            ? `Missing amounts are left empty so totals only add real values. Fill them only if you know the right figure.`
            : `Missing numbers can skew averages or break downstream formulas.`,
          affectedRows: col.nullCount,
          affectedPct: col.nullPercent,
          autoSafe: false,
          recommendedAction: moneyCol ? `Review missing amounts in "${col.name}" (left empty; not imputed)` : `Impute NULLs in "${col.name}" with Median`,
          recommendedOp: moneyCol ? undefined : { type: 'impute_null', table: table.name, column: col.name, strategy: 'median' },
          alternativeFixes: [
            ...(moneyCol ? [{ label: 'Impute with Median', description: `Fill NULLs with the median (adds estimated amounts to totals)`, autoSafe: false, op: { type: 'impute_null', table: table.name, column: col.name, strategy: 'median' } }] : []),
            { label: 'Impute with Mean', description: `Fill NULLs with column average`, autoSafe: false, op: { type: 'impute_null', table: table.name, column: col.name, strategy: 'mean' } },
            { label: 'Fill with 0', description: `Replace NULLs with numeric 0`, autoSafe: false, op: { type: 'impute_null', table: table.name, column: col.name, strategy: 'zero' } },
            { label: 'Drop Rows with NULL', description: `Remove rows where "${col.name}" is NULL`, autoSafe: false, op: { type: 'drop_null_rows', table: table.name, columns: [col.name], quarantine: true } }
          ]
        });
      } else if (isVarchar && !/(^|_)(comments?|notes?|remarks?|memo|description|desc|details?|feedback|reason)(_|$)/i.test(col.name)) {
        // Free-text notes are optional by nature: a blank comment means "no comment". Filling them with
        // 'Unknown' or the most frequent comment invents text and breaks "rows with a comment" analysis.
        findings.push({
          id: newId('anom'),
          tableName: table.name,
          columnName: col.name,
          category: 'missing',
          detector: 'missing_text',
          severity,
          title: `${col.nullCount.toLocaleString()} missing values (${col.nullPercent}%) in "${col.name}"`,
          detail: `NULL values in categorical/text columns create unlabeled buckets in charts.`,
          affectedRows: col.nullCount,
          affectedPct: col.nullPercent,
          autoSafe: false,
          recommendedAction: `Fill NULLs in "${col.name}" with 'Unknown'`,
          recommendedOp: { type: 'fill_null', table: table.name, column: col.name, fillValue: 'Unknown' },
          alternativeFixes: [
            { label: 'Fill with Mode (Most Frequent)', description: `Fill NULLs with most common value`, autoSafe: false, op: { type: 'impute_null', table: table.name, column: col.name, strategy: 'mode' } },
            { label: 'Drop Rows with NULL', description: `Remove rows where "${col.name}" is NULL`, autoSafe: false, op: { type: 'drop_null_rows', table: table.name, columns: [col.name], quarantine: true } }
          ]
        });
      }
    }

    // 2E. Numeric Column Deep Checks (Outliers IQR/MAD, Sentinels, Negatives, Lat/Lon, Pct)
    if (isNumeric && !isVeryLarge) {
      try {
        const statsRes = await runRawSql(
          workspaceId,
          `WITH base AS (SELECT TRY_CAST(${qc} AS DOUBLE) AS v FROM ${qt} WHERE ${qc} IS NOT NULL),
           q AS (
             SELECT
               COUNT(*) AS n,
               QUANTILE_CONT(v, 0.25) AS q1,
               QUANTILE_CONT(v, 0.50) AS med,
               QUANTILE_CONT(v, 0.75) AS q3,
               MIN(v) AS min_v,
               MAX(v) AS max_v
             FROM base
           ),
           mad_cte AS (
             SELECT MEDIAN(ABS(b.v - q.med)) AS mad
             FROM base b, q
           )
           SELECT
             q.n, q.q1, q.med, q.q3, q.min_v, q.max_v, mad_cte.mad,
             SUM(CASE WHEN b.v < (q.q1 - 1.5 * (q.q3 - q.q1)) OR b.v > (q.q3 + 1.5 * (q.q3 - q.q1)) THEN 1 ELSE 0 END) AS iqr_outliers,
             SUM(CASE WHEN mad_cte.mad > 0 AND (0.6745 * ABS(b.v - q.med) / mad_cte.mad) > 3.5 THEN 1 ELSE 0 END) AS mad_outliers,
             SUM(CASE WHEN b.v < 0 THEN 1 ELSE 0 END) AS neg_cnt,
             SUM(CASE WHEN b.v IN (-999, -9999, -99999, 999999, 9999999) THEN 1 ELSE 0 END) AS sentinel_cnt
           FROM base b, q, mad_cte
           GROUP BY q.n, q.q1, q.med, q.q3, q.min_v, q.max_v, mad_cte.mad`
        );
        const st = statsRes.rows[0];
        if (st && Number(st.n) >= 10) {
          const n = Number(st.n);
          const q1 = Number(st.q1);
          const med = Number(st.med);
          const q3 = Number(st.q3);
          const iqr = q3 - q1;
          const iqrOut = Number(st.iqr_outliers ?? 0);
          const madOut = Number(st.mad_outliers ?? 0);
          const negCnt = Number(st.neg_cnt ?? 0);
          const sentinelCnt = Number(st.sentinel_cnt ?? 0);

          // Numeric sentinel values (-999, 999999)
          if (sentinelCnt > 0) {
            const pct = roundPct(sentinelCnt, totalRows);
            // Only a value far outside the column's normal range (beyond 3x IQR) is clearly a code, not data:
            // 999999 can be a real salary, population or invoice amount.
            const wideIqr = Math.max(iqr, Math.abs(med) * 0.01, 1e-9);
            const sentinelsAreExtreme = q3 + 3 * wideIqr < 999999 && q1 - 3 * wideIqr > -999 && sentinelCnt / n <= 0.2;
            dims.accuracy -= Math.min(20, Math.max(5, pct));
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'missing',
              detector: 'numeric_sentinels',
              severity: sentinelsAreExtreme ? 'high' : 'medium',
              title: `${sentinelCnt.toLocaleString()} numeric sentinel code(s) (-999 / 999999) in "${col.name}"`,
              detail: sentinelsAreExtreme
                ? `These values sit far outside the normal range of "${col.name}" (median ${Math.round(med * 100) / 100}) and look like "missing" codes; they distort sums, averages and min/max.`
                : `These values are within a plausible range for "${col.name}", so they may be real. Review before converting them.`,
              affectedRows: sentinelCnt,
              affectedPct: pct,
              autoSafe: sentinelsAreExtreme,
              recommendedAction: `Convert sentinel codes in "${col.name}" to true SQL NULL`,
              recommendedOp: { type: 'normalize_nulls', table: table.name, column: col.name }
            });
          }

          // Domain violations: Negative values in non-negative columns
          const isAmountCol = NON_NEGATIVE_COL_RE.test(col.name) && !/(profit|margin|delta|diff|change|net|balance|growth|variance)/i.test(col.name);
          if (negCnt > 0 && isAmountCol && negCnt / n >= 0.5) {
            // Sign convention, not bad data: most values are negative, so the column records money going OUT
            // as negatives (bank/expense exports). Positive rows are refunds or credits. Nulling, clamping or
            // dropping the negatives would delete the real amounts; flipping the sign keeps every value and
            // makes refunds reduce the total, so sums, averages and price bands come out right.
            const pct = roundPct(negCnt, totalRows);
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'outliers',
              detector: 'negative_sign_convention',
              severity: 'high',
              title: `"${col.name}" records amounts as negatives (${pct}% of values)`,
              detail: `${negCnt.toLocaleString()} of ${n.toLocaleString()} values are negative, so this column stores outflows (spending) with a minus sign${negCnt < n ? `; the ${(n - negCnt).toLocaleString()} positive value(s) are refunds or credits` : ''}. Totals are negative until the sign is flipped. Do not convert the negatives to NULL or 0: that deletes the real amounts.`,
              affectedRows: n,
              affectedPct: roundPct(n, totalRows),
              autoSafe: true,
              recommendedAction: `Flip the sign of "${col.name}" so spending is positive and refunds are negative`,
              recommendedOp: { type: 'fix_negatives', table: table.name, column: col.name, mode: 'negate' },
              alternativeFixes: [
                { label: 'Convert to Positive (ABS)', description: `ABS("${col.name}"): refunds/credits are counted as spending too`, autoSafe: false, op: { type: 'fix_negatives', table: table.name, column: col.name, mode: 'abs' } }
              ]
            });
          } else if (negCnt > 0 && isAmountCol) {
            const pct = roundPct(negCnt, totalRows);
            dims.validity -= Math.min(25, Math.max(6, pct * 1.5));
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'outliers',
              detector: 'negative_domain_violation',
              severity: 'high',
              title: `${negCnt.toLocaleString()} negative value(s) in non-negative column "${col.name}"`,
              detail: `Min value is ${st.min_v}. Columns like "${col.name}" are normally >= 0 (unless representing refunds/returns).`,
              affectedRows: negCnt,
              affectedPct: pct,
              autoSafe: false,
              recommendedAction: `Convert negative values in "${col.name}" to NULL (or ABS/0)`,
              recommendedOp: { type: 'fix_negatives', table: table.name, column: col.name, mode: 'null' },
              alternativeFixes: [
                { label: 'Flip Sign (x -1)', description: `Multiply every value by -1 (use when the source records amounts as negatives)`, autoSafe: false, op: { type: 'fix_negatives', table: table.name, column: col.name, mode: 'negate' } },
                { label: 'Convert to Positive (ABS)', description: `Flip sign using ABS("${col.name}")`, autoSafe: false, op: { type: 'fix_negatives', table: table.name, column: col.name, mode: 'abs' } },
                { label: 'Clamp to 0', description: `Replace negative values with 0`, autoSafe: false, op: { type: 'fix_negatives', table: table.name, column: col.name, mode: 'zero' } },
                { label: 'Remove & Quarantine Rows', description: `Delete rows with negative "${col.name}" into quarantine`, autoSafe: false, op: { type: 'fix_negatives', table: table.name, column: col.name, mode: 'remove', quarantine: true } }
              ]
            });
          }

          // Domain violation: Percentage out of 0-100
          if (PCT_COL_RE.test(col.name) && (Number(st.max_v) > 100 || Number(st.min_v) < -100)) {
            const outPctRes = await runRawSql(
              workspaceId,
              `SELECT COUNT(*) AS c FROM ${qt} WHERE TRY_CAST(${qc} AS DOUBLE) > 100 OR TRY_CAST(${qc} AS DOUBLE) < -100`
            );
            const c = Number(outPctRes.rows[0]?.c ?? 0);
            if (c > 0) {
              dims.validity -= 10;
              findings.push({
                id: newId('anom'),
                tableName: table.name,
                columnName: col.name,
                category: 'outliers',
                detector: 'percentage_out_of_range',
                severity: 'medium',
                title: `${c.toLocaleString()} out-of-range percentage value(s) in "${col.name}"`,
                detail: `Range spans ${st.min_v} to ${st.max_v} (exceeds standard -100%..100% bounds).`,
                affectedRows: c,
                affectedPct: roundPct(c, totalRows),
                autoSafe: false,
                recommendedAction: `Flag outliers in "${col.name}" for review`,
                recommendedOp: { type: 'flag_outliers', table: table.name, column: col.name, method: 'iqr' }
              });
            }
          }

          // Statistical Outliers (IQR + MAD) on real measure columns
          const outlierCount = madOut > 0 && madOut < iqrOut ? madOut : iqrOut;
          // IQR = 0 (one value dominates, e.g. 98% of rows are 10): only flag the rare values when they are far
          // from that value, so 0/1 flags and small counts are never reported as outliers.
          const constantIqrSpike =
            iqr === 0 &&
            outlierCount / n <= 0.05 &&
            Number(st.max_v) - Number(st.min_v) > 10 * Math.max(1, Math.abs(med));
          // Amounts about to be sign-flipped are judged after the flip, not before.
          const signFlipPending = isAmountCol && negCnt / n >= 0.5;
          if (!signFlipPending && col.isMeasure && (iqr > 0 || constantIqrSpike) && outlierCount > 0 && outlierCount / n <= 0.15) {
            const pct = roundPct(outlierCount, totalRows);
            dims.accuracy -= Math.min(18, Math.max(4, pct * 1.2));
            const lowerFence = Math.round((q1 - 1.5 * iqr) * 100) / 100;
            const upperFence = Math.round((q3 + 1.5 * iqr) * 100) / 100;
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'outliers',
              detector: 'statistical_outliers_iqr_mad',
              severity: pct >= 3 ? 'high' : 'medium',
              title: `${outlierCount.toLocaleString()} statistical outlier(s) in "${col.name}" (${pct}%)`,
              detail: `Median: ${Math.round(med * 100) / 100}, IQR fences: [${lowerFence}, ${upperFence}], Observed range: [${st.min_v}, ${st.max_v}].`,
              affectedRows: outlierCount,
              affectedPct: pct,
              autoSafe: false,
              // A large purchase, rent payment or bulk order is a real amount: capping it silently changes every
              // total. For money columns the default only flags; capping stays available as a deliberate choice.
              recommendedAction: isAmountCol
                ? `Flag outliers in "${col.name}" for review (amounts are kept; capping would change totals)`
                : `Cap / Winsorize outliers in "${col.name}" to IQR fences`,
              recommendedOp: isAmountCol
                ? { type: 'flag_outliers', table: table.name, column: col.name, method: 'iqr', multiplier: 1.5 }
                : { type: 'cap_outliers', table: table.name, column: col.name, method: 'iqr', multiplier: 1.5 },
              alternativeFixes: [
                isAmountCol
                  ? { label: 'Cap / Winsorize to IQR Fences', description: `Replace extreme "${col.name}" values with the IQR fences (changes totals)`, autoSafe: false, op: { type: 'cap_outliers', table: table.name, column: col.name, method: 'iqr', multiplier: 1.5 } }
                  : { label: 'Flag Outliers (Non-Destructive)', description: `Add "${col.name}_is_outlier" boolean column`, autoSafe: true, op: { type: 'flag_outliers', table: table.name, column: col.name, method: 'iqr', multiplier: 1.5 } },
                { label: 'Replace Outliers with Median', description: `Replace extreme values with median (${Math.round(med * 100) / 100})`, autoSafe: false, op: { type: 'handle_outliers', table: table.name, column: col.name, method: 'iqr', action: 'median' } },
                { label: 'Remove & Quarantine Outliers', description: `Move outlier rows to "${table.name}_quarantine"`, autoSafe: false, op: { type: 'handle_outliers', table: table.name, column: col.name, method: 'iqr', action: 'remove', quarantine: true } }
              ]
            });
          }
        }
      } catch {
        // ignore
      }
    }

    // 2F. Text / VARCHAR Deep Checks (Disguised Nulls, Whitespace/Control, Mixed Types, Dates, Booleans, Case Drift, Typos, Formats)
    if (isVarchar && !isVeryLarge) {
      try {
        const textRes = await runRawSql(
          workspaceId,
          `SELECT
             COUNT(${qc}) AS non_null,
             SUM(CASE WHEN LOWER(TRIM(CAST(${qc} AS VARCHAR))) IN (${STRICT_NULL_SQL_LIST}) THEN 1 ELSE 0 END) AS ph_cnt,
             SUM(CASE WHEN LOWER(TRIM(CAST(${qc} AS VARCHAR))) IN (${AMBIGUOUS_NULL_SQL_LIST}) THEN 1 ELSE 0 END) AS amb_cnt,
             string_agg(DISTINCT CASE WHEN LOWER(TRIM(CAST(${qc} AS VARCHAR))) IN (${AMBIGUOUS_NULL_SQL_LIST}) THEN TRIM(CAST(${qc} AS VARCHAR)) END, '|') AS amb_vals,
             mode(LOWER(TRIM(CAST(${qc} AS VARCHAR)))) AS top_val,
             SUM(CASE WHEN CAST(${qc} AS VARCHAR) <> TRIM(CAST(${qc} AS VARCHAR)) OR regexp_matches(CAST(${qc} AS VARCHAR), '  +|[\\t\\r\\n\\x00-\\x1F]') OR contains(CAST(${qc} AS VARCHAR), chr(160)) THEN 1 ELSE 0 END) AS ws_cnt,
             SUM(CASE WHEN regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '^[\\$€£¥₹+]?-?[0-9,]+(\\.[0-9]+)?%?$') THEN 1 ELSE 0 END) AS num_like_cnt,
             SUM(CASE WHEN regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '[\\$€£¥₹%,]') AND regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '^[\\$€£¥₹+]?-?[0-9,]+(\\.[0-9]+)?%?$') THEN 1 ELSE 0 END) AS currency_like_cnt,
             SUM(CASE WHEN LOWER(TRIM(CAST(${qc} AS VARCHAR))) IN ('true','false','t','f','yes','no','y','n','0','1') THEN 1 ELSE 0 END) AS bool_like_cnt,
             SUM(CASE WHEN (${buildSmartDateExpr(qc)}) IS NOT NULL THEN 1 ELSE 0 END) AS date_like_cnt,
             SUM(CASE WHEN regexp_matches(CAST(${qc} AS VARCHAR), 'Ã[©¨¡±³º]') OR contains(CAST(${qc} AS VARCHAR), chr(65533)) THEN 1 ELSE 0 END) AS mojibake_cnt
           FROM ${qt}
           WHERE ${qc} IS NOT NULL`
        );
        const tr = textRes.rows[0];
        const nonNull = Number(tr?.non_null ?? 0);
        if (nonNull > 0) {
          const phCnt = Number(tr?.ph_cnt ?? 0);
          const ambCnt = Number(tr?.amb_cnt ?? 0);
          const ambVals = String(tr?.amb_vals || '').split('|').filter(Boolean).slice(0, 6);
          // "None" in carriageway_hazards (98% of rows) means "no hazard": a value that is the column's most common
          // answer, or a quarter of it, is a real category, not a missing-data placeholder. Never flag it.
          const topVal = String(tr?.top_val ?? '');
          const ambIsCategory = ambCnt > 0 && (AMBIGUOUS_NULL_STRINGS.includes(topVal) || ambCnt / nonNull >= 0.25);
          const wsCnt = Number(tr?.ws_cnt ?? 0);
          const numLike = Number(tr?.num_like_cnt ?? 0);
          const currLike = Number(tr?.currency_like_cnt ?? 0);
          const boolLike = Number(tr?.bool_like_cnt ?? 0);
          const dateLike = Number(tr?.date_like_cnt ?? 0);
          const mojibake = Number(tr?.mojibake_cnt ?? 0);

          // Disguised nulls
          if (phCnt > 0) {
            const pct = roundPct(phCnt, totalRows);
            dims.completeness -= Math.min(18, Math.max(4, pct * 0.8));
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'missing',
              detector: 'disguised_nulls',
              severity: pct >= 5 ? 'high' : 'medium',
              title: `${phCnt.toLocaleString()} disguised NULL/placeholder strings in "${col.name}" (${pct}%)`,
              detail: `Contains blank or placeholder strings like '', 'N/A', 'null', '-', '#N/A' or 'TBD' stored as text instead of true NULL.`,
              affectedRows: phCnt,
              affectedPct: pct,
              autoSafe: true,
              recommendedAction: `Normalize placeholders in "${col.name}" to true SQL NULL`,
              recommendedOp: { type: 'normalize_nulls', table: table.name, column: col.name },
              alternativeFixes: [
                { label: "Standardize to 'Unknown'", description: `Replace placeholders with 'Unknown'`, autoSafe: true, op: { type: 'normalize_nulls', table: table.name, column: col.name, replaceWith: 'Unknown' } }
              ]
            });
          }

          // Context-dependent placeholders: shown for review, never auto-fixed
          if (ambCnt > 0 && ambIsCategory) {
            // Information only: no fix is attached, so it can never be applied by one click or "fix all".
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'missing',
              detector: 'ambiguous_null_tokens',
              severity: 'low',
              title: `${ambVals.map((v) => `"${v}"`).join(', ')} in "${col.name}" looks like a real category (${roundPct(ambCnt, totalRows)}% of rows) — kept as is`,
              detail: `It is the most common value or a large share of the column, so it most likely means something (e.g. "None" = no hazard), not missing data. Change it only if you know it means "missing".`,
              affectedRows: ambCnt,
              affectedPct: roundPct(ambCnt, totalRows),
              autoSafe: false,
              sampleValues: ambVals,
              recommendedAction: `No change: "${col.name}" keeps ${ambVals.map((v) => `"${v}"`).join(', ')} as a real category`
            });
          }
          if (ambCnt > 0 && !ambIsCategory) {
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'missing',
              detector: 'ambiguous_null_tokens',
              severity: 'low',
              title: `${ambCnt.toLocaleString()} value(s) in "${col.name}" may mean "missing": ${ambVals.map((v) => `"${v}"`).join(', ')}`,
              detail: `These can be real values (NA = Namibia / North America, "None" = a genuine answer, "Unknown" = a deliberate category). Convert them only if they mean the data is missing.`,
              affectedRows: ambCnt,
              affectedPct: roundPct(ambCnt, totalRows),
              autoSafe: false,
              sampleValues: ambVals,
              recommendedAction: `Review: convert ${ambVals.map((v) => `"${v}"`).join(', ')} in "${col.name}" to NULL only if they mean missing`,
              // Convert exactly the listed values, nothing broader.
              recommendedOp: { type: 'normalize_nulls', table: table.name, column: col.name, includeAmbiguous: true, onlyValues: ambVals }
            });
          }

          // Dirty whitespace / control chars
          if (wsCnt > 0) {
            const pct = roundPct(wsCnt, totalRows);
            dims.consistency -= Math.min(15, Math.max(3, pct * 0.5));
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'text_consistency',
              detector: 'dirty_whitespace_control',
              severity: pct >= 5 ? 'medium' : 'low',
              title: `${wsCnt.toLocaleString()} cell(s) with extra spaces or control characters in "${col.name}"`,
              detail: `Leading/trailing spaces, double spaces, tabs, or non-breaking spaces break GROUP BY, filters, and joins.`,
              affectedRows: wsCnt,
              affectedPct: pct,
              autoSafe: true,
              recommendedAction: `Trim & collapse whitespace/control chars in "${col.name}"`,
              recommendedOp: { type: 'clean_text', table: table.name, column: col.name, trim: true, collapseSpaces: true, stripControl: true }
            });
          }

          // Encoding corruption (mojibake)
          if (mojibake > 0) {
            dims.validity -= 8;
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'text_consistency',
              detector: 'encoding_artifacts',
              severity: 'medium',
              title: `${mojibake.toLocaleString()} cell(s) with encoding artifacts (mojibake/) in "${col.name}"`,
              detail: `Characters like 'Ã©' or '\\uFFFD' indicate UTF-8/Latin-1 encoding mismatch during export.`,
              affectedRows: mojibake,
              affectedPct: roundPct(mojibake, totalRows),
              autoSafe: false,
              recommendedAction: `Inspect and clean encoding artifacts in "${col.name}"`,
              recommendedOp: { type: 'clean_text', table: table.name, column: col.name, stripControl: true, trim: true }
            });
          }

          // Mixed numeric / dirty currency column stored as VARCHAR
          const effectiveNonNull = Math.max(1, nonNull - phCnt);
          if (
            numLike / effectiveNonNull >= 0.7 &&
            !CANDIDATE_KEY_RE.test(col.name) &&
            !/(zip|postal|phone|mobile|tel|code|ssn)/i.test(col.name)
          ) {
            const nonNumericCnt = effectiveNonNull - numLike;
            dims.validity -= Math.min(20, currLike > 0 ? 14 : 10);
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'type_format',
              detector: currLike > 0 ? 'dirty_currency_numeric' : 'mixed_numeric_text',
              severity: 'high',
              title:
                currLike > 0
                  ? `"${col.name}" stores currency/formatted numbers as text`
                  : `"${col.name}" is mostly numeric (${Math.round((numLike / effectiveNonNull) * 100)}%) stored as VARCHAR${nonNumericCnt > 0 ? ` (${nonNumericCnt} non-numeric rows)` : ''}`,
              detail: `Text-stored numbers cannot be summed, averaged, or charted accurately.${nonNumericCnt > 0 ? ` ${nonNumericCnt} non-numeric entries will become NULL on cast.` : ''}`,
              affectedRows: currLike > 0 ? currLike : nonNull,
              affectedPct: roundPct(currLike > 0 ? currLike : nonNull, totalRows),
              autoSafe: nonNumericCnt === 0,
              recommendedAction: `Strip currency/symbols and convert "${col.name}" to DOUBLE`,
              recommendedOp: { type: 'cast_numeric', table: table.name, column: col.name }
            });
          } else if (
            boolLike / effectiveNonNull >= 0.85 &&
            col.distinctCount >= 2 &&
            col.distinctCount <= 8 &&
            !CANDIDATE_KEY_RE.test(col.name)
          ) {
            // Inconsistent boolean column
            dims.consistency -= 8;
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'type_format',
              detector: 'inconsistent_boolean',
              severity: 'medium',
              title: `"${col.name}" stores boolean flags as text (${col.sampleValues.slice(0, 4).join(', ')})`,
              detail: `Mixed Yes/No/1/0/True/False strings should be standardized to native BOOLEAN.`,
              affectedRows: nonNull,
              affectedPct: roundPct(nonNull, totalRows),
              autoSafe: true,
              recommendedAction: `Convert "${col.name}" to native BOOLEAN`,
              recommendedOp: { type: 'cast_boolean', table: table.name, column: col.name }
            });
          } else if (
            dateLike / effectiveNonNull >= 0.7 &&
            !CANDIDATE_KEY_RE.test(col.name)
          ) {
            // Date strings stored as VARCHAR (including mixed formats!)
            const unparseable = effectiveNonNull - dateLike;
            dims.validity -= 12;
            findings.push({
              id: newId('anom'),
              tableName: table.name,
              columnName: col.name,
              category: 'temporal',
              detector: 'varchar_mixed_dates',
              severity: 'high',
              title: `"${col.name}" stores dates as text (${Math.round((dateLike / effectiveNonNull) * 100)}% parseable${unparseable > 0 ? `, ${unparseable} invalid` : ''})`,
              detail: `Text dates prevent time-series grouping, forecasting, and chronological sorting. Multi-format parser handles ISO, US, EU, and month-name formats.${unparseable > 0 ? ` ${unparseable} cell(s) that are not dates (e.g. "Multiple", "?????") become empty dates; their rows are kept.` : ''}`,
              affectedRows: nonNull,
              affectedPct: roundPct(nonNull, totalRows),
              // A stray note in one cell ("?????", "Multiple") turns the whole column into text, which breaks every
              // date filter, calendar join and trend for the table. When almost every value is a date, parse it.
              autoSafe: unparseable === 0 || unparseable / effectiveNonNull <= 0.02 || (unparseable <= 1 && effectiveNonNull >= 20),
              recommendedAction: `Smart-parse "${col.name}" to native DATE`,
              recommendedOp: { type: 'smart_cast_date', table: table.name, column: col.name, formatHint: 'auto' },
              alternativeFixes: [
                { label: 'Parse as DD/MM/YYYY (EU)', description: `Prefer Day/Month/Year format`, autoSafe: false, op: { type: 'smart_cast_date', table: table.name, column: col.name, formatHint: 'dmy' } },
                { label: 'Parse as MM/DD/YYYY (US)', description: `Prefer Month/Day/Year format`, autoSafe: false, op: { type: 'smart_cast_date', table: table.name, column: col.name, formatHint: 'mdy' } }
              ]
            });
          }

          // Email / URL / Phone format validation
          if (/email/i.test(col.name)) {
            const badEmailRes = await runRawSql(
              workspaceId,
              `SELECT COUNT(*) AS c FROM ${qt} WHERE ${qc} IS NOT NULL AND LOWER(TRIM(CAST(${qc} AS VARCHAR))) NOT IN (${DISGUISED_NULL_SQL_LIST}) AND NOT regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$')`
            );
            const badCnt = Number(badEmailRes.rows[0]?.c ?? 0);
            // The exact invalid values, so the fix changes those cells only (a trim/lowercase would not make
            // "not-an-email" valid, and a preview would show nothing changing).
            const badValsRes = badCnt > 0 && badCnt <= 5000
              ? await runRawSql(
                  workspaceId,
                  `SELECT DISTINCT TRIM(CAST(${qc} AS VARCHAR)) AS v FROM ${qt} WHERE ${qc} IS NOT NULL AND LOWER(TRIM(CAST(${qc} AS VARCHAR))) NOT IN (${DISGUISED_NULL_SQL_LIST}) AND NOT regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$') LIMIT 500`
                )
              : null;
            const badVals = (badValsRes?.rows || []).map((r) => String(r.v));
            if (badCnt > 0) {
              dims.validity -= Math.min(20, Math.max(5, roundPct(badCnt, totalRows)));
              findings.push({
                id: newId('anom'),
                tableName: table.name,
                columnName: col.name,
                category: 'type_format',
                detector: 'invalid_email_format',
                severity: 'high',
                title: `${badCnt.toLocaleString()} invalid email address(es) in "${col.name}"`,
                detail: `Values fail standard user@domain.tld email validation.`,
                affectedRows: badCnt,
                affectedPct: roundPct(badCnt, totalRows),
                autoSafe: false,
                sampleValues: badVals.slice(0, 5),
                recommendedAction: badVals.length
                  ? `Set the ${badCnt.toLocaleString()} invalid email(s) in "${col.name}" to empty (rows are kept)`
                  : `Review invalid emails in "${col.name}"`,
                recommendedOp: badVals.length
                  ? { type: 'normalize_nulls', table: table.name, column: col.name, includeAmbiguous: true, onlyValues: badVals }
                  : undefined,
                alternativeFixes: [
                  { label: 'Trim & lowercase only', description: `Fixes spacing / capitals; invalid addresses stay invalid`, autoSafe: false, op: { type: 'clean_text', table: table.name, column: col.name, trim: true, caseMode: 'lower' } }
                ]
              });
            }
          }

          // Categorical Case Drift & Near-Duplicate Typo Clustering
          if (col.distinctCount >= 2 && col.distinctCount <= 250 && !CANDIDATE_KEY_RE.test(col.name) && dateLike / effectiveNonNull < 0.5 && numLike / effectiveNonNull < 0.5) {
            const driftRes = await runRawSql(
              workspaceId,
              `SELECT
                 COUNT(DISTINCT CAST(${qc} AS VARCHAR)) AS raw_d,
                 COUNT(DISTINCT LOWER(TRIM(regexp_replace(CAST(${qc} AS VARCHAR), '\\s+', ' ', 'g')))) AS norm_d
               FROM ${qt}
               WHERE ${qc} IS NOT NULL AND LOWER(TRIM(CAST(${qc} AS VARCHAR))) NOT IN (${DISGUISED_NULL_SQL_LIST})`
            );
            const rawD = Number(driftRes.rows[0]?.raw_d ?? 0);
            const normD = Number(driftRes.rows[0]?.norm_d ?? 0);
            if (rawD > normD && normD > 0) {
              const extraVariants = rawD - normD;
              dims.consistency -= Math.min(18, extraVariants * 2);
              findings.push({
                id: newId('anom'),
                tableName: table.name,
                columnName: col.name,
                category: 'text_consistency',
                detector: 'categorical_case_drift',
                severity: extraVariants >= 3 ? 'high' : 'medium',
                title: `${extraVariants} inconsistent casing/spacing variant(s) in "${col.name}" (${rawD} → ${normD} categories)`,
                detail: `Same categories appear with different capitalization or spacing (e.g. "India" vs "INDIA"), splitting chart bars and KPIs.`,
                affectedRows: extraVariants,
                affectedPct: roundPct(extraVariants, rawD),
                autoSafe: true,
                recommendedAction: `Use the most common spelling of each "${col.name}" value (keeps acronyms like USA and brand casing like iPhone)`,
                recommendedOp: { type: 'standardize_variants', table: table.name, column: col.name },
                alternativeFixes: [
                  { label: 'Title Case Everything', description: `Trim and convert every value in "${col.name}" to Title Case (changes acronyms such as USA -> Usa)`, autoSafe: false, op: { type: 'clean_text', table: table.name, column: col.name, trim: true, collapseSpaces: true, caseMode: 'title' } },
                  { label: 'Trim Spaces Only', description: `Remove leading/trailing and repeated spaces, keep the original casing`, autoSafe: true, op: { type: 'trim', table: table.name, column: col.name } }
                ]
              });
            }

            // Fuzzy typo clustering via DuckDB jaro_winkler_similarity + levenshtein
            // Exclude model/SKU/version columns and values containing digits (e.g. "iPhone 14" vs "iPhone SE", "Pixel 9" vs "Pixel 8a", "Galaxy A55" vs "Galaxy M15")
            if (normD >= 2 && normD <= 120 && !/(^|_)(model|sku|part_no|version|series|code|serial|tier|plan)(_|$)/i.test(col.name)) {
              try {
                const typoRes = await runRawSql(
                  workspaceId,
                  `WITH vals AS (
                     SELECT TRIM(CAST(${qc} AS VARCHAR)) AS v, COUNT(*) AS cnt
                     FROM ${qt}
                     WHERE ${qc} IS NOT NULL AND LENGTH(TRIM(CAST(${qc} AS VARCHAR))) >= 4
                       AND NOT regexp_matches(CAST(${qc} AS VARCHAR), '[0-9]')
                       AND LOWER(TRIM(CAST(${qc} AS VARCHAR))) NOT IN (${DISGUISED_NULL_SQL_LIST})
                     GROUP BY 1
                   )
                   SELECT a.v AS canonical, a.cnt AS canon_cnt, b.v AS variant, b.cnt AS var_cnt
                   FROM vals a
                   JOIN vals b
                     ON a.v <> b.v
                    AND LOWER(a.v) <> LOWER(b.v)
                    AND (a.cnt > b.cnt OR (a.cnt = b.cnt AND a.v < b.v))
                    AND levenshtein(LOWER(a.v), LOWER(b.v)) BETWEEN 1 AND 2
                    AND jaro_winkler_similarity(LOWER(a.v), LOWER(b.v)) >= 0.88
                   ORDER BY b.cnt DESC
                   LIMIT 60`
                );
                const plausibleTypos = typoRes.rows.filter((r) => isPlausibleTypoPair(String(r.canonical), String(r.variant), Number(r.canon_cnt ?? 0), Number(r.var_cnt ?? 0))).slice(0, 8);
                if (plausibleTypos.length > 0) {
                  const mappings: Record<string, string> = {};
                  const pairs: string[] = [];
                  let affectedTypoRows = 0;
                  for (const r of plausibleTypos) {
                    const variant = String(r.variant);
                    const canonical = String(r.canonical);
                    if (!mappings[variant]) {
                      mappings[variant] = canonical;
                      pairs.push(`"${variant}" → "${canonical}"`);
                      affectedTypoRows += Number(r.var_cnt ?? 0);
                    }
                  }
                  if (Object.keys(mappings).length > 0) {
                    dims.consistency -= Math.min(18, Object.keys(mappings).length * 4);
                    findings.push({
                      id: newId('anom'),
                      tableName: table.name,
                      columnName: col.name,
                      category: 'text_consistency',
                      detector: 'fuzzy_category_typos',
                      severity: 'medium',
                      title: `${Object.keys(mappings).length} suspected typo / near-duplicate category pair(s) in "${col.name}"`,
                      detail: `Fuzzy similarity detected likely misspellings: ${pairs.slice(0, 4).join(', ')}.`,
                      affectedRows: affectedTypoRows,
                      affectedPct: roundPct(affectedTypoRows, totalRows),
                      autoSafe: false,
                      sampleValues: pairs,
                      recommendedAction: `Merge ${Object.keys(mappings).length} typo variant(s) into canonical labels in "${col.name}"`,
                      recommendedOp: { type: 'map_values', table: table.name, column: col.name, mappings, caseInsensitive: false }
                    });
                  }
                }
              } catch {
                // ignore if string similarity unavailable
              }
            }
          }
        }
      } catch {
        // ignore
      }
    }

    // 2G. Native DATE / TIMESTAMP Checks (Future Dates, Sentinel Dates 1900/1970)
    if (isDate && !isVeryLarge) {
      try {
        const dRes = await runRawSql(
          workspaceId,
          `SELECT
             SUM(CASE WHEN CAST(${qc} AS DATE) > CURRENT_DATE THEN 1 ELSE 0 END) AS future_cnt,
             SUM(CASE WHEN CAST(${qc} AS DATE) IN (DATE '1900-01-01', DATE '1970-01-01', DATE '9999-12-31') THEN 1 ELSE 0 END) AS sentinel_cnt
           FROM ${qt}
           WHERE ${qc} IS NOT NULL`
        );
        const futureCnt = Number(dRes.rows[0]?.future_cnt ?? 0);
        const sentinelCnt = Number(dRes.rows[0]?.sentinel_cnt ?? 0);
        if (sentinelCnt > 0) {
          dims.accuracy -= 10;
          findings.push({
            id: newId('anom'),
            tableName: table.name,
            columnName: col.name,
            category: 'temporal',
            detector: 'sentinel_dates',
            severity: 'high',
            title: `${sentinelCnt.toLocaleString()} sentinel placeholder date(s) (1900-01-01 / 1970-01-01) in "${col.name}"`,
            detail: `Default epoch/placeholder dates corrupt time-series axes and duration calculations.`,
            affectedRows: sentinelCnt,
            affectedPct: roundPct(sentinelCnt, totalRows),
            autoSafe: true,
            recommendedAction: `Convert sentinel dates in "${col.name}" to NULL`,
            recommendedOp: { type: 'normalize_nulls', table: table.name, column: col.name }
          });
        }
        if (futureCnt > 0 && HISTORICAL_DATE_COL_RE.test(col.name)) {
          dims.accuracy -= 12;
          findings.push({
            id: newId('anom'),
            tableName: table.name,
            columnName: col.name,
            category: 'temporal',
            detector: 'future_historical_dates',
            severity: 'high',
            title: `${futureCnt.toLocaleString()} future date(s) in historical column "${col.name}"`,
            detail: `Historical date column "${col.name}" contains dates later than today.`,
            affectedRows: futureCnt,
            affectedPct: roundPct(futureCnt, totalRows),
            autoSafe: false,
            recommendedAction: `Filter out future dates in "${col.name}"`,
            recommendedOp: {
              type: 'custom_sql',
              table: table.name,
              sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * FROM ${qt} WHERE ${qc} IS NULL OR CAST(${qc} AS DATE) <= CURRENT_DATE`
            }
          });
        }
      } catch {
        // ignore
      }
    }
  }

  // --- 3. Bulk Messy Column Names Finding ---
  if (messyColNamesCount > 0) {
    dims.consistency -= Math.min(10, messyColNamesCount * 2);
    findings.push({
      id: newId('anom'),
      tableName: table.name,
      category: 'schema',
      detector: 'messy_column_names',
      severity: 'low',
      title: `${messyColNamesCount} column name(s) have spaces, symbols, or mixed case`,
      detail: `Standardizing column names to clean snake_case simplifies SQL, DAX, and AI queries.`,
      affectedRows: messyColNamesCount,
      affectedPct: roundPct(messyColNamesCount, table.columns.length),
      autoSafe: true,
      recommendedAction: `Standardize all ${messyColNamesCount} column names to clean snake_case`,
      recommendedOp: { type: 'standardize_column_names', table: table.name }
    });
  }

  // --- 4. Cross-Column Chronological Logic Checks (e.g. ship_date < order_date, end_date < start_date) ---
  if (!isVeryLarge) {
    const dateCols = table.columns.filter((c) => DATE_TYPE_RE.test(c.type));
    const pairs: [string, string][] = [];
    for (const a of dateCols) {
      for (const b of dateCols) {
        if (a.name === b.name) continue;
        const la = a.name.toLowerCase();
        const lb = b.name.toLowerCase();
        if (
          (/start|order|create|open|begin|purchase|signup/.test(la) && /end|ship|deliver|close|finish|cancel|update/.test(lb))
        ) {
          pairs.push([a.name, b.name]);
        }
      }
    }
    for (const [startCol, endCol] of pairs.slice(0, 3)) {
      try {
        const r = await runRawSql(
          workspaceId,
          `SELECT COUNT(*) AS c FROM ${qt} WHERE ${quoteIdent(startCol)} IS NOT NULL AND ${quoteIdent(endCol)} IS NOT NULL AND CAST(${quoteIdent(endCol)} AS DATE) < CAST(${quoteIdent(startCol)} AS DATE)`
        );
        const c = Number(r.rows[0]?.c ?? 0);
        if (c > 0) {
          dims.integrity -= Math.min(25, Math.max(8, roundPct(c, totalRows) * 1.5));
          findings.push({
            id: newId('anom'),
            tableName: table.name,
            columnName: endCol,
            category: 'temporal',
            detector: 'chronological_inversion',
            severity: 'high',
            title: `${c.toLocaleString()} chronological violation(s): "${endCol}" < "${startCol}"`,
            detail: `End/delivery date occurs before start/order date in ${c.toLocaleString()} row(s).`,
            affectedRows: c,
            affectedPct: roundPct(c, totalRows),
            autoSafe: false,
            recommendedAction: `Filter out rows where "${endCol}" < "${startCol}"`,
            recommendedOp: {
              type: 'custom_sql',
              table: table.name,
              sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * FROM ${qt} WHERE ${quoteIdent(startCol)} IS NULL OR ${quoteIdent(endCol)} IS NULL OR CAST(${quoteIdent(endCol)} AS DATE) >= CAST(${quoteIdent(startCol)} AS DATE)`
            }
          });
        }
      } catch {
        // ignore
      }
    }
  }

  // --- 5. Referential Integrity (Orphan Foreign Keys) ---
  const rels = store.data.relationships.filter(
    (r) => r.workspaceId === workspaceId && r.active && r.fromTable === table.name
  );
  for (const rel of rels) {
    try {
      const orphRes = await runRawSql(
        workspaceId,
        `SELECT COUNT(*) AS c
         FROM ${quoteIdent(rel.fromTable)} f
         LEFT JOIN (SELECT DISTINCT CAST(${quoteIdent(rel.toColumn)} AS VARCHAR) AS k FROM ${quoteIdent(rel.toTable)} WHERE ${quoteIdent(rel.toColumn)} IS NOT NULL) d
           ON CAST(f.${quoteIdent(rel.fromColumn)} AS VARCHAR) = d.k
         WHERE f.${quoteIdent(rel.fromColumn)} IS NOT NULL AND d.k IS NULL`
      );
      const orphCnt = Number(orphRes.rows[0]?.c ?? 0);
      if (orphCnt > 0) {
        const pct = roundPct(orphCnt, totalRows);
        dims.integrity -= Math.min(30, Math.max(8, pct * 1.2));
        findings.push({
          id: newId('anom'),
          tableName: table.name,
          columnName: rel.fromColumn,
          category: 'integrity',
          detector: 'orphan_foreign_keys',
          severity: pct >= 5 ? 'high' : 'medium',
          title: `${orphCnt.toLocaleString()} orphan foreign key(s) in "${rel.fromColumn}" → "${rel.toTable}.${rel.toColumn}"`,
          detail: `${pct}% of rows reference a key that does not exist in "${rel.toTable}". INNER JOINs will drop these rows.`,
          affectedRows: orphCnt,
          affectedPct: pct,
          autoSafe: false,
          recommendedAction: `Remove & quarantine orphan rows not found in "${rel.toTable}"`,
          recommendedOp: {
            type: 'drop_orphan_rows',
            table: rel.fromTable,
            column: rel.fromColumn,
            refTable: rel.toTable,
            refColumn: rel.toColumn,
            quarantine: true
          }
        });
      }
    } catch {
      // ignore
    }
  }

  // Clamp dimensions 0..100
  (Object.keys(dims) as (keyof QualityDimensionScores)[]).forEach((k) => {
    dims[k] = Math.max(0, Math.min(100, Math.round(dims[k])));
  });

  const highPenalty = findings.filter((f) => f.severity === 'high').length * 4;
  const medPenalty = findings.filter((f) => f.severity === 'medium').length * 1.5;
  // Weighted Health Score
  const healthScore = Math.max(
    0,
    Math.round(
      dims.completeness * 0.20 +
        dims.uniqueness * 0.20 +
        dims.validity * 0.20 +
        dims.consistency * 0.15 +
        dims.accuracy * 0.15 +
        dims.integrity * 0.10 -
        Math.min(25, highPenalty + medPenalty)
    )
  );

  // Sort findings: high -> medium -> low, then affectedRows desc
  const sevRank = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || b.affectedRows - a.affectedRows);

  return {
    tableName: table.name,
    rowCount: totalRows,
    columnCount: table.columns.length,
    isView,
    healthScore,
    grade: gradeFromScore(healthScore),
    dimensions: dims,
    findings,
    summary: {
      totalFindings: findings.length,
      high: findings.filter((f) => f.severity === 'high').length,
      medium: findings.filter((f) => f.severity === 'medium').length,
      low: findings.filter((f) => f.severity === 'low').length,
      autoSafeCount: findings.filter((f) => f.autoSafe).length,
      reviewCount: findings.filter((f) => !f.autoSafe).length
    },
    auditedAt: new Date().toISOString()
  };
}

export async function runWorkspaceHealthAudit(workspaceId: string, tableName?: string): Promise<WorkspaceHealthAudit> {
  const started = performance.now();
  const schemas = await getAllTableSchemas(workspaceId);
  const targets = tableName ? schemas.filter((s) => s.name === tableName) : schemas;
  const reports: TableHealthReport[] = [];
  for (const t of targets) {
    // Skip internal quarantine tables from audit clutter
    if (t.name.endsWith('_quarantine')) continue;
    reports.push(await auditTableHealth(workspaceId, t));
  }
  // Stable finding ids: the same issue keeps the same id from one audit to the next. Ids used to be random, so
  // "apply selected fixes" (which re-audits, then matches the ids the user picked) silently applied nothing.
  for (const r of reports) {
    const used = new Map<string, number>();
    for (const f of r.findings) {
      const basis = [r.tableName, f.columnName || '', f.detector || '', f.category || '', JSON.stringify(f.recommendedOp || {})].join('|');
      const h = crypto.createHash('sha1').update(basis).digest('hex').slice(0, 16);
      const n = used.get(h) || 0;
      used.set(h, n + 1);
      f.id = n === 0 ? `anom_${h}` : `anom_${h}_${n}`;
    }
  }

  const totalRows = reports.reduce((acc, r) => acc + r.rowCount, 0);
  const totalFindings = reports.reduce((acc, r) => acc + r.summary.totalFindings, 0);
  const autoSafeCount = reports.reduce((acc, r) => acc + r.summary.autoSafeCount, 0);
  const reviewCount = reports.reduce((acc, r) => acc + r.summary.reviewCount, 0);
  // Weight overall score by log(rowCount + 10) and include worst-table signal so dirty fact tables aren't masked
  let overallScore = 100;
  if (reports.length > 0) {
    const totalWeight = reports.reduce((acc, r) => acc + Math.log10(Math.max(10, r.rowCount + 10)), 0);
    const weightedAvg =
      totalWeight > 0
        ? reports.reduce((acc, r) => acc + r.healthScore * Math.log10(Math.max(10, r.rowCount + 10)), 0) / totalWeight
        : 100;
    const minScore = Math.min(...reports.map((r) => r.healthScore));
    overallScore = Math.round(weightedAvg * 0.7 + minScore * 0.3);
  }

  return {
    workspaceId,
    overallScore,
    grade: gradeFromScore(overallScore),
    totalTables: reports.length,
    totalRows,
    totalFindings,
    autoSafeCount,
    reviewCount,
    tables: reports,
    auditedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started)
  };
}

/** Convert deep WonderPrep findings into CleaningSuggestion[] for backward compatibility (Autopilot Stage 1, etc.). */
export async function generateAdvancedCleaningSuggestions(workspaceId: string): Promise<CleaningSuggestion[]> {
  const audit = await runWorkspaceHealthAudit(workspaceId);
  const out: CleaningSuggestion[] = [];
  for (const t of audit.tables) {
    for (const f of t.findings) {
      let sql = f.sql || '';
      if (!sql && f.recommendedOp) {
        try {
          const built = await buildWonderPrepSql(workspaceId, f.recommendedOp as WonderPrepOp);
          sql = built.sql;
        } catch {
          sql = '';
        }
      }
      if (!sql) continue;
      out.push({
        id: f.id,
        tableName: f.tableName,
        columnName: f.columnName,
        category: f.category,
        detector: f.detector,
        issue: f.title,
        severity: f.severity,
        actionDescription: f.recommendedAction,
        sql,
        approved: f.autoSafe,
        autoSafe: f.autoSafe,
        affectedRows: f.affectedRows,
        affectedPct: f.affectedPct,
        recommendedOp: f.recommendedOp
      });
    }
  }
  return out;
}

// ============================================================================
// 2. Comprehensive WonderPrep Operations (35+ Solid DuckDB Transforms)
// ============================================================================

export type WonderPrepOp =
  // --- Deduplication ---
  | { type: 'dedupe'; table: string; quarantine?: boolean }
  | { type: 'flag_duplicates'; table: string; keys: string[]; outputColumn?: string }
  | {
      type: 'dedupe_by_key';
      table: string;
      keys: string[];
      strategy: 'keep_first' | 'keep_last' | 'most_complete' | 'keep_max' | 'keep_min';
      orderColumn?: string;
      quarantine?: boolean;
    }
  // --- Missing & Imputation ---
  | { type: 'normalize_nulls'; table: string; column?: string; replaceWith?: string; includeAmbiguous?: boolean; onlyValues?: string[] }
  | { type: 'fill_null'; table: string; column: string; fillValue: string }
  | {
      type: 'impute_null';
      table: string;
      column: string;
      strategy: 'mean' | 'median' | 'mode' | 'forward_fill' | 'backward_fill' | 'zero' | 'constant';
      constantValue?: string;
      orderColumn?: string;
      groupByColumn?: string;
    }
  | { type: 'drop_null_rows'; table: string; columns?: string[]; thresholdPct?: number; quarantine?: boolean; /** 'all': drop only rows where every listed column is NULL. Default 'any'. */ match?: 'any' | 'all' }
  | { type: 'remove_empty_rows'; table: string; column: string }
  // --- Outliers & Domain Violations ---
  | { type: 'flag_outliers'; table: string; column: string; method?: 'iqr' | 'zscore' | 'mad'; multiplier?: number; outputColumn?: string }
  | { type: 'cap_outliers'; table: string; column: string; method?: 'iqr' | 'percentile'; multiplier?: number; lowerPct?: number; upperPct?: number }
  | { type: 'handle_outliers'; table: string; column: string; method?: 'iqr' | 'mad'; action: 'remove' | 'nullify' | 'median'; multiplier?: number; quarantine?: boolean }
  | { type: 'fix_negatives'; table: string; column: string; mode: 'abs' | 'negate' | 'zero' | 'null' | 'remove'; quarantine?: boolean }
  // --- Text, Type & Category Standardization ---
  | {
      type: 'clean_text';
      table: string;
      column: string;
      trim?: boolean;
      collapseSpaces?: boolean;
      stripControl?: boolean;
      removePunctuation?: boolean;
      caseMode?: 'none' | 'upper' | 'lower' | 'title';
    }
  | { type: 'trim'; table: string; column: string }
  /** Map every case / spacing variant ("USA", "usa ", "Usa") to the most frequent real spelling ("USA"). */
  | { type: 'standardize_variants'; table: string; column: string }
  | { type: 'text_case'; table: string; column: string; mode: 'upper' | 'lower' | 'title' }
  | { type: 'replace_value'; table: string; column: string; findValue: string; replaceWith: string }
  | { type: 'map_values'; table: string; column: string; mappings: Record<string, string>; caseInsensitive?: boolean }
  | { type: 'regex_replace'; table: string; column: string; pattern: string; replacement: string }
  | { type: 'regex_extract'; table: string; column: string; pattern: string; newColumn: string; groupIndex?: number }
  | { type: 'cast_numeric'; table: string; column: string }
  | { type: 'cast_int'; table: string; column: string }
  | { type: 'cast_text'; table: string; column: string }
  | { type: 'cast_date'; table: string; column: string }
  | { type: 'smart_cast_date'; table: string; column: string; formatHint?: 'auto' | 'mdy' | 'dmy' | 'iso'; customFormat?: string }
  | { type: 'cast_boolean'; table: string; column: string }
  // --- Column Operations ---
  | { type: 'standardize_column_names'; table: string }
  | { type: 'rename_column'; table: string; column: string; newName: string }
  | { type: 'drop_column'; table: string; column: string }
  | { type: 'drop_columns'; table: string; columns: string[] }
  | { type: 'select_columns'; table: string; columns: string[] }
  | { type: 'duplicate_column'; table: string; column: string; newName: string }
  | { type: 'split_column'; table: string; column: string; delimiter: string; numParts?: number }
  | { type: 'merge_columns'; table: string; columns: string[]; separator: string; newColumn: string; dropOriginal?: boolean }
  | { type: 'round_column'; table: string; column: string; decimals?: number }
  | { type: 'extract_date_part'; table: string; column: string; part: 'year' | 'month' | 'quarter' | 'day' | 'dow' | 'week' | 'is_weekend' }
  | { type: 'bin_column'; table: string; column: string; newColumn: string; method: 'equal_width' | 'quantile'; bins: number }
  | { type: 'scale_column'; table: string; column: string; method: 'minmax' | 'zscore' | 'log'; newColumn?: string }
  | {
      type: 'window_column';
      table: string;
      newColumn: string;
      func: 'row_number' | 'rank' | 'dense_rank' | 'running_total' | 'pct_of_total' | 'lag' | 'lead';
      valueColumn?: string;
      partitionBy?: string[];
      orderBy?: string;
      direction?: 'ASC' | 'DESC';
    }
  | { type: 'index_column'; table: string; newColumn?: string }
  | { type: 'calculated_column'; table: string; newColumn: string; expression: string }
  | {
      type: 'conditional_column';
      table: string;
      newColumn: string;
      sourceColumn: string;
      operator: 'equals' | 'not_equals' | 'contains' | 'gt' | 'lt' | 'is_null';
      compareValue: string;
      thenValue: string;
      elseValue: string;
    }
  // --- Table Operations ---
  | { type: 'promote_headers'; table: string }
  | { type: 'remove_edge_rows'; table: string; topN?: number; bottomN?: number }
  | {
      type: 'filter_rows';
      table: string;
      column: string;
      operator: 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'gt' | 'lt' | 'in' | 'not_in' | 'is_null' | 'not_null';
      value: string | string[];
      /**
       * Explicit NULL handling. SQL comparisons are never true for NULL, so without this an exclusion filter
       * ("not X") silently dropped every empty row. 'keep' keeps NULL rows, 'drop' removes them.
       * Absent = legacy behaviour, so steps saved before this field existed replay exactly as before.
       */
      nulls?: 'keep' | 'drop';
    }
  | { type: 'sort_table'; table: string; column: string; direction: 'ASC' | 'DESC' }
  | {
      /** Group many labels into categories in a NEW column (e.g. 15 vehicle types -> Car/Bike/Bus/Van/...). */
      type: 'group_values';
      table: string;
      column: string;
      newColumn: string;
      /** group label -> source values (each value in exactly one group) */
      groups: Record<string, string[]>;
      /** values not listed: keep their own label (default), become NULL, or get this label */
      otherwise?: 'keep' | 'null' | { label: string };
    }
  | {
      type: 'group_by';
      table: string;
      groupColumns: string[];
      aggColumn: string;
      aggFunc: 'SUM' | 'AVG' | 'MEDIAN' | 'COUNT' | 'MIN' | 'MAX' | 'COUNT_DISTINCT' | 'STDDEV';
      outputColumn: string;
      outputTable: string;
    }
  | { type: 'pivot_table'; table: string; pivotColumn: string; valueColumn: string; aggFunc?: 'SUM' | 'AVG' | 'COUNT' | 'MAX' | 'MIN'; outputTable?: string }
  | { type: 'unpivot_table'; table: string; idColumns: string[]; valueColumns: string[]; nameColumn?: string; valueColumn?: string; outputTable?: string }
  | { type: 'sample_table'; table: string; mode: 'rows' | 'percent'; value: number; outputTable?: string }
  | { type: 'drop_orphan_rows'; table: string; column: string; refTable: string; refColumn: string; quarantine?: boolean }
  | { type: 'rename_table'; table: string; newName: string }
  | { type: 'duplicate_table'; table: string; newName: string }
  | { type: 'drop_table'; table: string }
  | {
      type: 'merge_tables';
      leftTable: string;
      rightTable: string;
      leftKey: string;
      rightKey: string;
      joinType: 'LEFT' | 'INNER' | 'RIGHT' | 'FULL' | 'ANTI' | 'SEMI';
      outputTable: string;
    }
  | { type: 'append_tables'; tables: string[]; outputTable: string }
  | {
      type: 'custom_sql';
      sql: string;
      table?: string;
      /** For a query (SELECT/WITH): save its result as this table. Without it a query is refused (it changes nothing). */
      outputTable?: string;
    };

export interface BuiltPrepSql {
  sql: string;
  quarantineSql?: string;
  sourceTable?: string;
  targetTable?: string;
  isTableDrop?: boolean;
}

/**
 * Compile any WonderPrepOp into safe, type-preserving DuckDB SQL.
 * If `overrideTargetTable` is provided (for Dry-Run preview), writes to that table instead of mutating live data.
 */
/**
 * Row-wise in-place transforms (t rebuilt from t, same rows or a filtered subset). Their result is written with
 * an explicit ORDER BY on the source row number, so the table's row order is guaranteed regardless of DuckDB's
 * parallel write path (an intermittent row-group swap was observed on file-backed databases without it).
 */
const ROW_WISE_OPS = new Set([
  'normalize_nulls', 'fill_null', 'impute_null', 'drop_null_rows', 'remove_empty_rows', 'flag_outliers', 'cap_outliers',
  'handle_outliers', 'fix_negatives', 'clean_text', 'trim', 'text_case', 'replace_value', 'map_values', 'regex_replace',
  'regex_extract', 'cast_numeric', 'cast_int', 'cast_text', 'cast_date', 'smart_cast_date', 'cast_boolean', 'drop_columns',
  'duplicate_column', 'split_column', 'merge_columns', 'round_column', 'extract_date_part', 'scale_column', 'bin_column',
  'calculated_column', 'conditional_column', 'filter_rows', 'group_values'
]);

export async function buildWonderPrepSql(
  workspaceId: string,
  op: WonderPrepOp,
  overrideTargetTable?: string
): Promise<BuiltPrepSql> {
  const built = await buildWonderPrepSqlUnordered(workspaceId, op, overrideTargetTable);
  if (!ROW_WISE_OPS.has(op.type) || !built.sourceTable || built.targetTable !== built.sourceTable) return built;
  const target = overrideTargetTable || `main.${quoteIdent(built.sourceTable)}`;
  const prefix = `CREATE OR REPLACE TABLE ${target} AS`;
  if (!built.sql.startsWith(prefix) || built.sql.includes('_wt_ord')) return built;
  const src = `main.${quoteIdent(built.sourceTable)}`;
  const body = built.sql.slice(prefix.length).split(src).join(`(SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${src})`);
  return { ...built, sql: `${prefix} SELECT * EXCLUDE (_wt_ord) FROM (${body}) ORDER BY _wt_ord` };
}

async function buildWonderPrepSqlUnordered(
  workspaceId: string,
  op: WonderPrepOp,
  overrideTargetTable?: string
): Promise<BuiltPrepSql> {
  const sourceTable =
    'table' in op && op.table
      ? op.table
      : op.type === 'merge_tables'
        ? op.leftTable
        : op.type === 'append_tables'
          ? op.tables[0]
          : undefined;

  const targetRef = (defaultTbl: string) =>
    overrideTargetTable ? overrideTargetTable : `main.${quoteIdent(defaultTbl)}`;

  const srcRef = (tbl: string) => `main.${quoteIdent(tbl)}`;

  // Helper to get column profile when type-aware SQL is needed
  const getColMeta = async (tbl: string, colName: string) => {
    const schema = await profileTable(workspaceId, tbl);
    return { schema, col: schema.columns.find((c) => c.name === colName) };
  };

  switch (op.type) {
    case 'dedupe': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      // Partition by an explicit column list. `PARTITION BY COLUMNS(*)` is expanded by DuckDB into one
      // ROW_NUMBER per column (partitioned by that column alone), so "_wt_rn = 1" kept only the first row
      // per value of the first column (e.g. one purchase per date) and leaked _wt_rn_1.. columns.
      const allCols = (await profileTable(workspaceId, op.table)).columns.map((c) => quoteIdent(c.name)).join(', ');
      let quarantineSql: string | undefined;
      if (op.quarantine && !overrideTargetTable) {
        const qTbl = `main.${quoteIdent(`${op.table}_quarantine`)}`;
        quarantineSql = `CREATE OR REPLACE TABLE ${qTbl} AS SELECT * EXCLUDE (_wt_rn), 'exact_duplicate' AS _quarantine_reason FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${allCols}) AS _wt_rn FROM ${st}) WHERE _wt_rn > 1`;
      }
      return {
        // Keep-first instead of SELECT DISTINCT: DISTINCT is a hash aggregate and returned rows in arbitrary order.
        sql: `CREATE OR REPLACE TABLE ${qt} AS
          WITH _wt_n AS (SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${st}),
               _wt_r AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${allCols} ORDER BY _wt_ord) AS _wt_rn FROM _wt_n)
          SELECT * EXCLUDE (_wt_ord, _wt_rn) FROM _wt_r WHERE _wt_rn = 1 ORDER BY _wt_ord`,
        quarantineSql,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'flag_duplicates': {
      if (!op.keys || op.keys.length === 0) throw new Error('At least one key column is required.');
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const partBy = op.keys.map(quoteIdent).join(', ');
      const outCol = quoteIdent(op.outputColumn || `${op.keys[0]}_is_duplicate`);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * EXCLUDE (_wt_ord) FROM (SELECT *, (COUNT(*) OVER (PARTITION BY ${partBy}) > 1) AS ${outCol} FROM (SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${st})) ORDER BY _wt_ord`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'dedupe_by_key': {
      if (!op.keys || op.keys.length === 0) throw new Error('At least one key column is required for key deduplication.');
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const schema = await profileTable(workspaceId, op.table);
      const partBy = op.keys.map(quoteIdent).join(', ');
      let orderClause = '1';
      if (op.strategy === 'most_complete') {
        const nonNullScore = schema.columns
          .map((c) => `CASE WHEN ${quoteIdent(c.name)} IS NOT NULL THEN 1 ELSE 0 END`)
          .join(' + ');
        orderClause = `(${nonNullScore}) DESC`;
      } else if (op.strategy === 'keep_last') {
        orderClause = op.orderColumn ? `${quoteIdent(op.orderColumn)} DESC NULLS LAST` : `_wt_orig_row DESC`;
      } else if (op.strategy === 'keep_first') {
        orderClause = op.orderColumn ? `${quoteIdent(op.orderColumn)} ASC NULLS LAST` : `_wt_orig_row ASC`;
      } else if (op.strategy === 'keep_max' && op.orderColumn) {
        orderClause = `${quoteIdent(op.orderColumn)} DESC NULLS LAST`;
      } else if (op.strategy === 'keep_min' && op.orderColumn) {
        orderClause = `${quoteIdent(op.orderColumn)} ASC NULLS LAST`;
      }
      const rankedCte = `WITH _wt_numbered AS (SELECT *, ROW_NUMBER() OVER () AS _wt_orig_row FROM ${st}),
        _wt_ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${partBy} ORDER BY ${orderClause}) AS _wt_rn FROM _wt_numbered)`;
      let quarantineSql: string | undefined;
      if (op.quarantine && !overrideTargetTable) {
        const qTbl = `main.${quoteIdent(`${op.table}_quarantine`)}`;
        quarantineSql = `CREATE OR REPLACE TABLE ${qTbl} AS ${rankedCte} SELECT * EXCLUDE (_wt_orig_row, _wt_rn), 'duplicate_key' AS _quarantine_reason FROM _wt_ranked WHERE _wt_rn > 1`;
      }
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS ${rankedCte} SELECT * EXCLUDE (_wt_orig_row, _wt_rn) FROM _wt_ranked WHERE _wt_rn = 1 ORDER BY _wt_orig_row`,
        quarantineSql,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'normalize_nulls': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const schema = await profileTable(workspaceId, op.table);
      const targetCols = op.column ? schema.columns.filter((c) => c.name === op.column) : schema.columns;
      if (targetCols.length === 0) throw new Error(`Column "${op.column}" not found in "${op.table}".`);
      const replacements: string[] = [];
      for (const c of targetCols) {
        const qc = quoteIdent(c.name);
        if (/VARCHAR|TEXT|STRING/i.test(c.type)) {
          const fallback = op.replaceWith !== undefined ? escapeSqlLiteral(op.replaceWith) : 'NULL';
          replacements.push(
            `CASE WHEN LOWER(TRIM(COALESCE(CAST(${qc} AS VARCHAR), ''))) IN (${
              op.includeAmbiguous
                ? op.onlyValues && op.onlyValues.length > 0
                  ? [STRICT_NULL_SQL_LIST, ...op.onlyValues.map((v) => escapeSqlLiteral(v.trim().toLowerCase()))].join(', ')
                  : DISGUISED_NULL_SQL_LIST
                : STRICT_NULL_SQL_LIST
            }) THEN ${fallback} ELSE ${qc} END AS ${qc}`
          );
        } else if (!op.column) {
          // Table-wide clean-up never touches numbers or dates: 999999 can be a real amount and 1970-01-01 a real
          // birth date. Sentinel values are only replaced on a column the audit flagged (op.column set).
          continue;
        } else if (NUMERIC_TYPE_RE.test(c.type)) {
          replacements.push(
            `CASE WHEN TRY_CAST(${qc} AS DOUBLE) IN (-999, -9999, -99999, 999999, 9999999) THEN NULL ELSE ${qc} END AS ${qc}`
          );
        } else if (DATE_TYPE_RE.test(c.type)) {
          replacements.push(
            `CASE WHEN CAST(${qc} AS DATE) IN (DATE '1900-01-01', DATE '1970-01-01', DATE '9999-12-31') THEN NULL ELSE ${qc} END AS ${qc}`
          );
        }
      }
      if (replacements.length === 0) {
        return { sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * FROM ${st}`, sourceTable: op.table, targetTable: op.table };
      }
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (${replacements.join(', ')}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'fill_null': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const { col } = await getColMeta(op.table, op.column);
      let expr: string;
      if (col && NUMERIC_TYPE_RE.test(col.type)) {
        const num = Number(op.fillValue);
        if (!Number.isFinite(num)) throw new Error(`Cannot fill numeric column "${op.column}" with non-numeric value "${op.fillValue}".`);
        expr = `COALESCE(${qc}, ${num})`;
      } else if (col && DATE_TYPE_RE.test(col.type)) {
        expr = `COALESCE(${qc}, TRY_CAST(${escapeSqlLiteral(op.fillValue)} AS DATE))`;
      } else if (col && /BOOL/i.test(col.type)) {
        const b = /^true|1|yes$/i.test(op.fillValue.trim()) ? 'TRUE' : 'FALSE';
        expr = `COALESCE(${qc}, ${b})`;
      } else {
        expr = `COALESCE(CAST(${qc} AS VARCHAR), ${escapeSqlLiteral(op.fillValue)})`;
      }
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (${expr} AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'impute_null': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const partClause = op.groupByColumn ? `PARTITION BY ${quoteIdent(op.groupByColumn)}` : '';
      let sql = '';
      if (op.strategy === 'zero') {
        sql = `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (COALESCE(${qc}, 0) AS ${qc}) FROM ${st}`;
      } else if (op.strategy === 'constant') {
        return buildWonderPrepSql(workspaceId, { type: 'fill_null', table: op.table, column: op.column, fillValue: op.constantValue ?? '' }, overrideTargetTable);
      } else if (op.strategy === 'mean') {
        sql = `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (COALESCE(TRY_CAST(${qc} AS DOUBLE), ROUND(AVG(TRY_CAST(${qc} AS DOUBLE)) OVER (${partClause}), 4)) AS ${qc}) FROM ${st}`;
      } else if (op.strategy === 'median') {
        if (op.groupByColumn) {
          const gc = quoteIdent(op.groupByColumn);
          sql = `CREATE OR REPLACE TABLE ${qt} AS
            WITH _med AS (SELECT ${gc} AS _g, MEDIAN(TRY_CAST(${qc} AS DOUBLE)) AS _m FROM ${st} WHERE ${qc} IS NOT NULL GROUP BY 1),
            _gmed AS (SELECT MEDIAN(TRY_CAST(${qc} AS DOUBLE)) AS _gm FROM ${st} WHERE ${qc} IS NOT NULL)
            SELECT s.* REPLACE (COALESCE(TRY_CAST(s.${qc} AS DOUBLE), _med._m, _gmed._gm) AS ${qc})
            FROM ${st} s LEFT JOIN _med ON s.${gc} = _med._g CROSS JOIN _gmed`;
        } else {
          sql = `CREATE OR REPLACE TABLE ${qt} AS
            WITH _gmed AS (SELECT MEDIAN(TRY_CAST(${qc} AS DOUBLE)) AS _gm FROM ${st} WHERE ${qc} IS NOT NULL)
            SELECT s.* REPLACE (COALESCE(TRY_CAST(s.${qc} AS DOUBLE), _gmed._gm) AS ${qc})
            FROM ${st} s CROSS JOIN _gmed`;
        }
      } else if (op.strategy === 'mode') {
        sql = `CREATE OR REPLACE TABLE ${qt} AS
          WITH _m AS (SELECT ${qc} AS _mv FROM ${st} WHERE ${qc} IS NOT NULL GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 1)
          SELECT s.* REPLACE (COALESCE(s.${qc}, (SELECT _mv FROM _m)) AS ${qc}) FROM ${st} s`;
      } else if (op.strategy === 'forward_fill' || op.strategy === 'backward_fill') {
        const ord = op.orderColumn ? `${quoteIdent(op.orderColumn)} ASC` : `_wt_row_ord ASC`;
        const frame =
          op.strategy === 'forward_fill'
            ? `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`
            : `ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING`;
        const fn = op.strategy === 'forward_fill' ? 'LAST_VALUE' : 'FIRST_VALUE';
        sql = `CREATE OR REPLACE TABLE ${qt} AS
          WITH _ord AS (SELECT *, ROW_NUMBER() OVER () AS _wt_row_ord FROM ${st})
          SELECT * EXCLUDE (_wt_row_ord) REPLACE (COALESCE(${qc}, ${fn}(${qc} IGNORE NULLS) OVER (${partClause} ORDER BY ${ord} ${frame})) AS ${qc})
          FROM _ord`;
      }
      return { sql, sourceTable: op.table, targetTable: op.table };
    }

    case 'drop_null_rows': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const schema = await profileTable(workspaceId, op.table);
      let keepCond = '1=1';
      if (op.columns && op.columns.length > 0) {
        keepCond = op.columns.map((c) => `${quoteIdent(c)} IS NOT NULL`).join(op.match === 'all' ? ' OR ' : ' AND ');
      } else if (op.thresholdPct !== undefined) {
        const nullSum = schema.columns.map((c) => `CASE WHEN ${quoteIdent(c.name)} IS NULL THEN 1 ELSE 0 END`).join(' + ');
        const maxNulls = Math.floor((schema.columns.length * op.thresholdPct) / 100);
        keepCond = `(${nullSum}) <= ${maxNulls}`;
      }
      let quarantineSql: string | undefined;
      if (op.quarantine && !overrideTargetTable) {
        quarantineSql = `CREATE OR REPLACE TABLE main.${quoteIdent(`${op.table}_quarantine`)} AS SELECT *, 'null_row_removed' AS _quarantine_reason FROM ${st} WHERE NOT (${keepCond})`;
      }
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * FROM ${st} WHERE ${keepCond}`,
        quarantineSql,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'remove_empty_rows': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * FROM ${st} WHERE ${qc} IS NOT NULL AND TRIM(CAST(${qc} AS VARCHAR)) <> ''`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'flag_outliers': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const outCol = quoteIdent(op.outputColumn || `${op.column}_is_outlier`);
      const method = op.method || 'iqr';
      const mult = op.multiplier ?? (method === 'iqr' ? 1.5 : 3.5);
      let sql = '';
      if (method === 'zscore') {
        sql = `CREATE OR REPLACE TABLE ${qt} AS
          WITH _st AS (SELECT AVG(TRY_CAST(${qc} AS DOUBLE)) AS mu, STDDEV_SAMP(TRY_CAST(${qc} AS DOUBLE)) AS sd FROM ${st} WHERE ${qc} IS NOT NULL)
          SELECT s.*, CASE WHEN _st.sd > 0 AND ABS(TRY_CAST(s.${qc} AS DOUBLE) - _st.mu) / _st.sd > ${mult} THEN TRUE ELSE FALSE END AS ${outCol}
          FROM ${st} s CROSS JOIN _st`;
      } else if (method === 'mad') {
        sql = `CREATE OR REPLACE TABLE ${qt} AS
          WITH _m AS (SELECT MEDIAN(TRY_CAST(${qc} AS DOUBLE)) AS med FROM ${st} WHERE ${qc} IS NOT NULL),
          _mad AS (SELECT MEDIAN(ABS(TRY_CAST(s.${qc} AS DOUBLE) - _m.med)) AS mad, _m.med FROM ${st} s CROSS JOIN _m WHERE s.${qc} IS NOT NULL GROUP BY _m.med)
          SELECT s.*, CASE WHEN _mad.mad > 0 AND (0.6745 * ABS(TRY_CAST(s.${qc} AS DOUBLE) - _mad.med) / _mad.mad) > ${mult} THEN TRUE ELSE FALSE END AS ${outCol}
          FROM ${st} s CROSS JOIN _mad`;
      } else {
        sql = `CREATE OR REPLACE TABLE ${qt} AS
          WITH _q AS (SELECT QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.25) AS q1, QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.75) AS q3 FROM ${st} WHERE ${qc} IS NOT NULL)
          SELECT s.*, CASE WHEN TRY_CAST(s.${qc} AS DOUBLE) < (_q.q1 - ${mult} * (_q.q3 - _q.q1)) OR TRY_CAST(s.${qc} AS DOUBLE) > (_q.q3 + ${mult} * (_q.q3 - _q.q1)) THEN TRUE ELSE FALSE END AS ${outCol}
          FROM ${st} s CROSS JOIN _q`;
      }
      return { sql, sourceTable: op.table, targetTable: op.table };
    }

    case 'cap_outliers': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const method = op.method || 'iqr';
      let sql = '';
      if (method === 'percentile') {
        const lo = Math.max(0.001, Math.min(0.49, (op.lowerPct ?? 1) / 100));
        const hi = Math.max(0.51, Math.min(0.999, (op.upperPct ?? 99) / 100));
        sql = `CREATE OR REPLACE TABLE ${qt} AS
          WITH _b AS (SELECT QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), ${lo}) AS lo, QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), ${hi}) AS hi FROM ${st} WHERE ${qc} IS NOT NULL)
          SELECT s.* REPLACE (LEAST(GREATEST(TRY_CAST(s.${qc} AS DOUBLE), _b.lo), _b.hi) AS ${qc})
          FROM ${st} s CROSS JOIN _b`;
      } else {
        const mult = op.multiplier ?? 1.5;
        sql = `CREATE OR REPLACE TABLE ${qt} AS
          WITH _q AS (SELECT QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.25) AS q1, QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.75) AS q3 FROM ${st} WHERE ${qc} IS NOT NULL),
          _b AS (SELECT (q1 - ${mult} * (q3 - q1)) AS lo, (q3 + ${mult} * (q3 - q1)) AS hi FROM _q)
          SELECT s.* REPLACE (LEAST(GREATEST(TRY_CAST(s.${qc} AS DOUBLE), _b.lo), _b.hi) AS ${qc})
          FROM ${st} s CROSS JOIN _b`;
      }
      return { sql, sourceTable: op.table, targetTable: op.table };
    }

    case 'handle_outliers': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const mult = op.multiplier ?? 1.5;
      const boundsCte = `WITH _q AS (
          SELECT QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.25) AS q1,
                 QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.50) AS med,
                 QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.75) AS q3
          FROM ${st} WHERE ${qc} IS NOT NULL
        ),
        _b AS (SELECT (q1 - ${mult} * (q3 - q1)) AS lo, (q3 + ${mult} * (q3 - q1)) AS hi, med FROM _q)`;
      const isOut = `(TRY_CAST(s.${qc} AS DOUBLE) < _b.lo OR TRY_CAST(s.${qc} AS DOUBLE) > _b.hi)`;
      if (op.action === 'remove') {
        let quarantineSql: string | undefined;
        if (op.quarantine && !overrideTargetTable) {
          quarantineSql = `CREATE OR REPLACE TABLE main.${quoteIdent(`${op.table}_quarantine`)} AS ${boundsCte} SELECT s.*, 'outlier_removed' AS _quarantine_reason FROM ${st} s CROSS JOIN _b WHERE ${isOut}`;
        }
        return {
          sql: `CREATE OR REPLACE TABLE ${qt} AS ${boundsCte} SELECT s.* FROM ${st} s CROSS JOIN _b WHERE s.${qc} IS NULL OR NOT ${isOut}`,
          quarantineSql,
          sourceTable: op.table,
          targetTable: op.table
        };
      }
      const repl = op.action === 'median' ? '_b.med' : 'NULL';
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS ${boundsCte} SELECT s.* REPLACE (CASE WHEN ${isOut} THEN ${repl} ELSE TRY_CAST(s.${qc} AS DOUBLE) END AS ${qc}) FROM ${st} s CROSS JOIN _b`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'fix_negatives': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      if (op.mode === 'remove') {
        let quarantineSql: string | undefined;
        if (op.quarantine && !overrideTargetTable) {
          quarantineSql = `CREATE OR REPLACE TABLE main.${quoteIdent(`${op.table}_quarantine`)} AS SELECT *, 'negative_value_removed' AS _quarantine_reason FROM ${st} WHERE TRY_CAST(${qc} AS DOUBLE) < 0`;
        }
        return {
          sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * FROM ${st} WHERE ${qc} IS NULL OR TRY_CAST(${qc} AS DOUBLE) >= 0`,
          quarantineSql,
          sourceTable: op.table,
          targetTable: op.table
        };
      }
      const expr =
        op.mode === 'abs'
          ? `ABS(TRY_CAST(${qc} AS DOUBLE))`
          : op.mode === 'negate'
            ? `-TRY_CAST(${qc} AS DOUBLE)`
            : op.mode === 'zero'
            ? `CASE WHEN TRY_CAST(${qc} AS DOUBLE) < 0 THEN 0 ELSE TRY_CAST(${qc} AS DOUBLE) END`
            : `CASE WHEN TRY_CAST(${qc} AS DOUBLE) < 0 THEN NULL ELSE TRY_CAST(${qc} AS DOUBLE) END`;
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (${expr} AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'clean_text': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      let expr = `CAST(${qc} AS VARCHAR)`;
      if (op.stripControl !== false) {
        expr = `replace(regexp_replace(${expr}, '[\\x00-\\x1F\\x7F]', ' ', 'g'), chr(160), ' ')`;
      }
      if (op.removePunctuation) {
        expr = `regexp_replace(${expr}, '[^\\p{L}\\p{N}\\s]', '', 'g')`;
      }
      if (op.collapseSpaces !== false) {
        expr = `regexp_replace(${expr}, '\\s+', ' ', 'g')`;
      }
      if (op.trim !== false) {
        expr = `TRIM(${expr})`;
      }
      if (op.caseMode === 'upper') {
        expr = `UPPER(${expr})`;
      } else if (op.caseMode === 'lower') {
        expr = `LOWER(${expr})`;
      } else if (op.caseMode === 'title') {
        // Word-level Title Case in DuckDB via list_transform
        expr = `CASE WHEN ${expr} IS NULL THEN NULL ELSE array_to_string(list_transform(string_split(${expr}, ' '), lambda w: CASE WHEN LENGTH(w) > 0 THEN UPPER(SUBSTR(w, 1, 1)) || LOWER(SUBSTR(w, 2)) ELSE '' END), ' ') END`;
      }
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (${expr} AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'standardize_variants': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const key = (ref: string) => `LOWER(TRIM(regexp_replace(replace(CAST(${ref} AS VARCHAR), chr(160), ' '), '\\s+', ' ', 'g')))`;
      const tidy = (ref: string) => `TRIM(regexp_replace(replace(CAST(${ref} AS VARCHAR), chr(160), ' '), '\\s+', ' ', 'g'))`;
      // Canonical spelling per key = most frequent tidy variant (ties: alphabetical, so the result is deterministic).
      // The canon CTE has one row per key, so the join can never duplicate rows.
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS
          WITH _variants AS (SELECT ${key(qc)} AS _k, ${tidy(qc)} AS _v, COUNT(*) AS _n FROM ${st} WHERE ${qc} IS NOT NULL GROUP BY ALL),
               _canon AS (SELECT _k, first(_v ORDER BY _n DESC, _v ASC) AS _canonical FROM _variants GROUP BY _k)
          SELECT _src.* EXCLUDE (_wt_ord) REPLACE (CASE WHEN _src.${qc} IS NULL THEN NULL ELSE COALESCE(_canon._canonical, _src.${qc}) END AS ${qc})
          FROM (SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${st}) AS _src LEFT JOIN _canon ON ${key(`_src.${qc}`)} = _canon._k
          ORDER BY _src._wt_ord`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'trim':
      return buildWonderPrepSql(workspaceId, { type: 'clean_text', table: op.table, column: op.column, trim: true, collapseSpaces: true, stripControl: true }, overrideTargetTable);

    case 'text_case':
      return buildWonderPrepSql(workspaceId, { type: 'clean_text', table: op.table, column: op.column, trim: false, collapseSpaces: false, stripControl: false, caseMode: op.mode }, overrideTargetTable);

    case 'replace_value': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (REPLACE(CAST(${qc} AS VARCHAR), ${escapeSqlLiteral(op.findValue)}, ${escapeSqlLiteral(op.replaceWith)}) AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'map_values': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const entries = Object.entries(op.mappings || {});
      if (entries.length === 0) throw new Error('At least one value mapping is required.');
      const lhs = op.caseInsensitive ? `LOWER(TRIM(CAST(${qc} AS VARCHAR)))` : `TRIM(CAST(${qc} AS VARCHAR))`;
      const whenClauses = entries
        .map(([from, to]) => `WHEN ${lhs} = ${escapeSqlLiteral(op.caseInsensitive ? from.trim().toLowerCase() : from.trim())} THEN ${escapeSqlLiteral(to)}`)
        .join(' ');
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (CASE ${whenClauses} ELSE ${qc} END AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'regex_replace': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (regexp_replace(CAST(${qc} AS VARCHAR), ${escapeSqlLiteral(op.pattern)}, ${escapeSqlLiteral(op.replacement)}, 'g') AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'regex_extract': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      const grp = Math.max(0, Number(op.groupIndex ?? 0));
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT *, NULLIF(regexp_extract(CAST(${qc} AS VARCHAR), ${escapeSqlLiteral(op.pattern)}, ${grp}), '') AS ${quoteIdent(op.newColumn)} FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'cast_numeric': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (${buildNumericExpr(qc)} AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'cast_int': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (TRY_CAST(ROUND(${buildNumericExpr(qc)}) AS BIGINT) AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'cast_text': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (CAST(${qc} AS VARCHAR) AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'cast_date':
    case 'smart_cast_date': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      let hint = op.type === 'smart_cast_date' ? op.formatHint || 'auto' : 'auto';
      const custom = op.type === 'smart_cast_date' ? op.customFormat : undefined;
      if (hint === 'auto' && !custom) hint = (await resolveDateOrder(workspaceId, op.table, op.column)).order;
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (${buildSmartDateExpr(qc, hint, custom)} AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'cast_boolean': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (${buildBooleanExpr(qc)} AS ${qc}) FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'standardize_column_names': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const schema = await profileTable(workspaceId, op.table);
      const used = new Set<string>();
      const selectCols = schema.columns.map((c, idx) => {
        let clean = c.name
          .trim()
          .replace(/[^a-zA-Z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .toLowerCase();
        if (!clean) clean = `col_${idx + 1}`;
        if (/^[0-9]/.test(clean)) clean = `c_${clean}`;
        let unique = clean;
        let suffix = 2;
        while (used.has(unique)) {
          unique = `${clean}_${suffix++}`;
        }
        used.add(unique);
        return `${quoteIdent(c.name)} AS ${quoteIdent(unique)}`;
      });
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT ${selectCols.join(', ')} FROM ${st}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'rename_column': {
      if (overrideTargetTable) {
        const schema = await profileTable(workspaceId, op.table);
        const sel = schema.columns.map((c) => (c.name === op.column ? `${quoteIdent(c.name)} AS ${quoteIdent(op.newName)}` : quoteIdent(c.name))).join(', ');
        return { sql: `CREATE OR REPLACE TABLE ${overrideTargetTable} AS SELECT ${sel} FROM ${srcRef(op.table)}`, sourceTable: op.table, targetTable: op.table };
      }
      return {
        sql: `ALTER TABLE ${srcRef(op.table)} RENAME COLUMN ${quoteIdent(op.column)} TO ${quoteIdent(op.newName)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'drop_column': {
      if (overrideTargetTable) {
        return { sql: `CREATE OR REPLACE TABLE ${overrideTargetTable} AS SELECT * EXCLUDE (${quoteIdent(op.column)}) FROM ${srcRef(op.table)}`, sourceTable: op.table, targetTable: op.table };
      }
      return {
        sql: `ALTER TABLE ${srcRef(op.table)} DROP COLUMN ${quoteIdent(op.column)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'drop_columns': {
      if (!op.columns || op.columns.length === 0) throw new Error('Specify at least one column to drop.');
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT * EXCLUDE (${op.columns.map(quoteIdent).join(', ')}) FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'select_columns': {
      if (!op.columns || op.columns.length === 0) throw new Error('Specify at least one column to keep.');
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT ${op.columns.map(quoteIdent).join(', ')} FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'duplicate_column':
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT *, ${quoteIdent(op.column)} AS ${quoteIdent(op.newName)} FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };

    case 'split_column': {
      const d = escapeSqlLiteral(op.delimiter || ',');
      const parts = Math.max(2, Math.min(10, Number(op.numParts ?? 2)));
      const exprs = Array.from({ length: parts }, (_, i) => `NULLIF(TRIM(SPLIT_PART(CAST(${quoteIdent(op.column)} AS VARCHAR), ${d}, ${i + 1})), '') AS ${quoteIdent(`${op.column}_${i + 1}`)}`);
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT *, ${exprs.join(', ')} FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'merge_columns': {
      if (!op.columns || op.columns.length < 2) throw new Error('Select at least 2 columns to merge.');
      const sep = escapeSqlLiteral(op.separator ?? ' ');
      const concatExpr = `CONCAT_WS(${sep}, ${op.columns.map((c) => `NULLIF(TRIM(CAST(${quoteIdent(c)} AS VARCHAR)), '')`).join(', ')})`;
      const excludeClause = op.dropOriginal ? `EXCLUDE (${op.columns.map(quoteIdent).join(', ')})` : '';
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT * ${excludeClause}, ${concatExpr} AS ${quoteIdent(op.newColumn)} FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'round_column': {
      const dec = Math.max(0, Math.min(6, Number(op.decimals ?? 2)));
      const qc = quoteIdent(op.column);
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT * REPLACE (ROUND(TRY_CAST(${qc} AS DOUBLE), ${dec}) AS ${qc}) FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'extract_date_part': {
      const qc = quoteIdent(op.column);
      // Text dates use the column's own day/month order (never a blanket day-first guess)
      const { col: dateMeta } = await getColMeta(op.table, op.column);
      const dExpr = dateMeta && DATE_TYPE_RE.test(dateMeta.type)
        ? `CAST(${qc} AS DATE)`
        : buildSmartDateExpr(qc, (await resolveDateOrder(workspaceId, op.table, op.column)).order);
      let expr = `EXTRACT(YEAR FROM ${dExpr})`;
      if (op.part === 'month') expr = `strftime(${dExpr}, '%Y-%m')`;
      else if (op.part === 'quarter') expr = `'Q' || CAST(EXTRACT(QUARTER FROM ${dExpr}) AS VARCHAR)`;
      else if (op.part === 'day') expr = `EXTRACT(DAY FROM ${dExpr})`;
      else if (op.part === 'dow') expr = `strftime(${dExpr}, '%A')`;
      else if (op.part === 'week') expr = `EXTRACT(WEEK FROM ${dExpr})`;
      else if (op.part === 'is_weekend') expr = `CASE WHEN EXTRACT(ISODOW FROM ${dExpr}) IN (6, 7) THEN TRUE ELSE FALSE END`;
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT *, (${expr}) AS ${quoteIdent(`${op.column}_${op.part}`)} FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'bin_column': {
      const qc = quoteIdent(op.column);
      const bins = Math.max(2, Math.min(20, Number(op.bins || 4)));
      const outCol = quoteIdent(op.newColumn || `${op.column}_bin`);
      let sql = '';
      if (op.method === 'quantile') {
        sql = `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS
          SELECT * EXCLUDE (_wt_ord) FROM (
            SELECT *, CASE WHEN ${qc} IS NULL THEN NULL ELSE 'Q' || CAST(NTILE(${bins}) OVER (ORDER BY TRY_CAST(${qc} AS DOUBLE)) AS VARCHAR) END AS ${outCol}
            FROM (SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${srcRef(op.table)})
          ) ORDER BY _wt_ord`;
      } else {
        sql = `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS
          WITH _r AS (SELECT MIN(TRY_CAST(${qc} AS DOUBLE)) AS mn, MAX(TRY_CAST(${qc} AS DOUBLE)) AS mx FROM ${srcRef(op.table)} WHERE ${qc} IS NOT NULL)
          SELECT s.*,
            CASE WHEN s.${qc} IS NULL THEN NULL
                 WHEN _r.mx = _r.mn THEN 'Bin 1'
                 ELSE 'Bin ' || CAST(LEAST(${bins}, FLOOR((TRY_CAST(s.${qc} AS DOUBLE) - _r.mn) / ((_r.mx - _r.mn) / ${bins})) + 1) AS VARCHAR)
            END AS ${outCol}
          FROM ${srcRef(op.table)} s CROSS JOIN _r`;
      }
      return { sql, sourceTable: op.table, targetTable: op.table };
    }

    case 'scale_column': {
      const qc = quoteIdent(op.column);
      const outCol = quoteIdent(op.newColumn || `${op.column}_${op.method}`);
      let sql = '';
      if (op.method === 'minmax') {
        sql = `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS
          WITH _r AS (SELECT MIN(TRY_CAST(${qc} AS DOUBLE)) AS mn, MAX(TRY_CAST(${qc} AS DOUBLE)) AS mx FROM ${srcRef(op.table)})
          SELECT s.*, CASE WHEN _r.mx = _r.mn THEN 0.0 ELSE ROUND((TRY_CAST(s.${qc} AS DOUBLE) - _r.mn) / NULLIF(_r.mx - _r.mn, 0), 6) END AS ${outCol}
          FROM ${srcRef(op.table)} s CROSS JOIN _r`;
      } else if (op.method === 'zscore') {
        sql = `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS
          WITH _r AS (SELECT AVG(TRY_CAST(${qc} AS DOUBLE)) AS mu, STDDEV_SAMP(TRY_CAST(${qc} AS DOUBLE)) AS sd FROM ${srcRef(op.table)})
          SELECT s.*, ROUND((TRY_CAST(s.${qc} AS DOUBLE) - _r.mu) / NULLIF(_r.sd, 0), 6) AS ${outCol}
          FROM ${srcRef(op.table)} s CROSS JOIN _r`;
      } else {
        sql = `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS
          SELECT *, CASE WHEN TRY_CAST(${qc} AS DOUBLE) > 0 THEN ROUND(LN(TRY_CAST(${qc} AS DOUBLE)), 6) ELSE NULL END AS ${outCol}
          FROM ${srcRef(op.table)}`;
      }
      return { sql, sourceTable: op.table, targetTable: op.table };
    }

    case 'window_column': {
      const part = op.partitionBy && op.partitionBy.length > 0 ? `PARTITION BY ${op.partitionBy.map(quoteIdent).join(', ')}` : '';
      const ord = op.orderBy ? `ORDER BY ${quoteIdent(op.orderBy)} ${op.direction === 'DESC' ? 'DESC' : 'ASC'}` : '';
      const over = `OVER (${[part, ord].filter(Boolean).join(' ')})`;
      const vc = op.valueColumn ? quoteIdent(op.valueColumn) : undefined;
      let expr = `ROW_NUMBER() ${over}`;
      if (op.func === 'rank') expr = `RANK() ${over}`;
      else if (op.func === 'dense_rank') expr = `DENSE_RANK() ${over}`;
      else if (op.func === 'running_total' && vc) expr = `SUM(TRY_CAST(${vc} AS DOUBLE)) OVER (${[part, ord].filter(Boolean).join(' ')} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`;
      else if (op.func === 'pct_of_total' && vc) expr = `ROUND(100.0 * TRY_CAST(${vc} AS DOUBLE) / NULLIF(SUM(TRY_CAST(${vc} AS DOUBLE)) OVER (${part}), 0), 2)`;
      else if (op.func === 'lag' && vc) expr = `LAG(${vc}) ${over}`;
      else if (op.func === 'lead' && vc) expr = `LEAD(${vc}) ${over}`;
      return {
        // Window functions emit rows in partition order: number the rows first and restore the table's order.
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT * EXCLUDE (_wt_ord) FROM (SELECT *, (${expr}) AS ${quoteIdent(op.newColumn)} FROM (SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${srcRef(op.table)})) ORDER BY _wt_ord`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'index_column':
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT ROW_NUMBER() OVER () AS ${quoteIdent(op.newColumn || 'row_index')}, * FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };

    case 'calculated_column':
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT *, (${op.expression}) AS ${quoteIdent(op.newColumn)} FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };

    case 'conditional_column': {
      const sc = quoteIdent(op.sourceColumn);
      const cond =
        op.operator === 'gt'
          ? `TRY_CAST(${sc} AS DOUBLE) > ${Number(op.compareValue) || 0}`
          : op.operator === 'lt'
            ? `TRY_CAST(${sc} AS DOUBLE) < ${Number(op.compareValue) || 0}`
            : op.operator === 'contains'
              ? `CAST(${sc} AS VARCHAR) ILIKE ${escapeSqlLiteral(`%${op.compareValue}%`)}`
              : op.operator === 'not_equals'
                ? `CAST(${sc} AS VARCHAR) <> ${escapeSqlLiteral(op.compareValue)}`
                : op.operator === 'is_null'
                  ? `${sc} IS NULL`
                  : `CAST(${sc} AS VARCHAR) = ${escapeSqlLiteral(op.compareValue)}`;
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT *, CASE WHEN ${cond} THEN ${escapeSqlLiteral(op.thenValue)} ELSE ${escapeSqlLiteral(op.elseValue)} END AS ${quoteIdent(op.newColumn)} FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'group_values': {
      const sc = quoteIdent(op.column);
      const out = String(op.newColumn || '').trim();
      if (!out) throw new Error('Group Values needs a name for the new column.');
      const entries = Object.entries(op.groups || {}).filter(([label, vals]) => String(label).trim() && Array.isArray(vals) && vals.length > 0);
      if (entries.length === 0) throw new Error('Group Values needs at least one group with values.');
      const seen = new Map<string, string>();
      for (const [label, vals] of entries) {
        for (const v of vals) {
          const prev = seen.get(String(v));
          if (prev !== undefined && prev !== label) throw new Error(`"${v}" is in two groups ("${prev}" and "${label}"). Each value must belong to one group.`);
          seen.set(String(v), label);
        }
      }
      const whens = entries
        .map(([label, vals]) => `WHEN CAST(${sc} AS VARCHAR) IN (${vals.map((v) => escapeSqlLiteral(String(v))).join(', ')}) THEN ${escapeSqlLiteral(String(label).trim())}`)
        .join(' ');
      const other =
        op.otherwise === 'null' ? 'NULL' : typeof op.otherwise === 'object' && op.otherwise?.label !== undefined ? escapeSqlLiteral(op.otherwise.label) : `CAST(${sc} AS VARCHAR)`;
      const expr = `CASE ${whens} ELSE ${other} END`;
      const cols = (await profileTable(workspaceId, op.table)).columns.map((c) => c.name);
      if (!cols.includes(op.column)) throw new Error(`Column "${op.column}" not found in "${op.table}".`);
      // Same name as an existing column (including the source itself) = replace its values in place.
      // A new column is placed right after its source column, where the user is looking, not at the far end.
      const select = cols.includes(out)
        ? `SELECT * EXCLUDE (_wt_ord) REPLACE (${expr} AS ${quoteIdent(out)})`
        : `SELECT ${cols.map((c) => (c === op.column ? `${quoteIdent(c)}, ${expr} AS ${quoteIdent(out)}` : quoteIdent(c))).join(', ')}`;
      // Self-contained row order: an explicit column list cannot pass through the generic _wt_ord wrapper.
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS ${select} FROM (SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${srcRef(op.table)}) ORDER BY _wt_ord`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'promote_headers': {
      const st = srcRef(op.table);
      const firstRowRes = await runRawSql(workspaceId, `SELECT * FROM ${st} LIMIT 1`);
      if (firstRowRes.rows.length === 0) throw new Error('Table has no rows to promote as headers.');
      const firstRow = firstRowRes.rows[0];
      const used = new Set<string>();
      const colExprs = firstRowRes.columns.map((c, idx) => {
        const rawHdr = firstRow[c.name];
        let clean = String(rawHdr ?? '')
          .trim()
          .replace(/[^a-zA-Z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .toLowerCase();
        if (!clean) clean = `col_${idx + 1}`;
        if (/^[0-9]/.test(clean)) clean = `c_${clean}`;
        let unique = clean;
        let n = 2;
        while (used.has(unique)) unique = `${clean}_${n++}`;
        used.add(unique);
        return `${quoteIdent(c.name)} AS ${quoteIdent(unique)}`;
      });
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS WITH _n AS (SELECT *, ROW_NUMBER() OVER () AS _wt_rn FROM ${st}) SELECT ${colExprs.join(', ')} FROM _n WHERE _wt_rn > 1`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'remove_edge_rows': {
      const topN = Math.max(0, Number(op.topN ?? 0));
      const bottomN = Math.max(0, Number(op.bottomN ?? 0));
      const st = srcRef(op.table);
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS
          WITH _n AS (SELECT *, ROW_NUMBER() OVER () AS _wt_rn, COUNT(*) OVER () AS _wt_tot FROM ${st})
          SELECT * EXCLUDE (_wt_rn, _wt_tot) FROM _n WHERE _wt_rn > ${topN} AND _wt_rn <= (_wt_tot - ${bottomN})`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'filter_rows': {
      const c = quoteIdent(op.column);
      let cond = '1=1';
      if (op.operator === 'in' || op.operator === 'not_in') {
        const vals = Array.isArray(op.value) ? op.value : String(op.value).split(',').map((s) => s.trim());
        const list = vals.map(escapeSqlLiteral).join(', ');
        cond = op.operator === 'in' ? `CAST(${c} AS VARCHAR) IN (${list})` : `CAST(${c} AS VARCHAR) NOT IN (${list})`;
      } else if (op.operator === 'contains') {
        cond = `CAST(${c} AS VARCHAR) ILIKE ${escapeSqlLiteral(`%${op.value}%`)}`;
      } else if (op.operator === 'not_contains') {
        cond = `CAST(${c} AS VARCHAR) NOT ILIKE ${escapeSqlLiteral(`%${op.value}%`)}`;
      } else if (op.operator === 'gt') {
        cond = `TRY_CAST(${c} AS DOUBLE) > ${Number(op.value) || 0}`;
      } else if (op.operator === 'lt') {
        cond = `TRY_CAST(${c} AS DOUBLE) < ${Number(op.value) || 0}`;
      } else if (op.operator === 'not_equals') {
        cond = `CAST(${c} AS VARCHAR) <> ${escapeSqlLiteral(op.value)}`;
      } else if (op.operator === 'is_null') {
        cond = `${c} IS NULL`;
      } else if (op.operator === 'not_null') {
        cond = `${c} IS NOT NULL`;
      } else {
        cond = `CAST(${c} AS VARCHAR) = ${escapeSqlLiteral(op.value)}`;
      }
      if (op.nulls === 'keep' && op.operator !== 'is_null' && op.operator !== 'not_null') cond = `(${cond}) OR ${c} IS NULL`;
      else if (op.nulls === 'drop' && op.operator !== 'is_null' && op.operator !== 'not_null') cond = `(${cond}) AND ${c} IS NOT NULL`;
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT * FROM ${srcRef(op.table)} WHERE ${cond}`,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'sort_table':
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(op.table)} AS SELECT * FROM ${srcRef(op.table)} ORDER BY ${quoteIdent(op.column)} ${op.direction === 'DESC' ? 'DESC' : 'ASC'} NULLS LAST`,
        sourceTable: op.table,
        targetTable: op.table
      };

    case 'group_by': {
      const grpCols = op.groupColumns.map(quoteIdent).join(', ');
      const aggExpr =
        op.aggFunc === 'COUNT_DISTINCT'
          ? `COUNT(DISTINCT ${quoteIdent(op.aggColumn)})`
          : op.aggFunc === 'COUNT'
            ? `COUNT(${quoteIdent(op.aggColumn)})`
            : op.aggFunc === 'MEDIAN'
              ? `ROUND(MEDIAN(TRY_CAST(${quoteIdent(op.aggColumn)} AS DOUBLE)), 2)`
              : op.aggFunc === 'STDDEV'
                ? `ROUND(STDDEV_SAMP(TRY_CAST(${quoteIdent(op.aggColumn)} AS DOUBLE)), 2)`
                : `ROUND(${op.aggFunc}(TRY_CAST(${quoteIdent(op.aggColumn)} AS DOUBLE)), 2)`;
      const dest = sanitizeTableName(op.outputTable || `${op.table}_grouped`);
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(dest)} AS SELECT ${grpCols}, ${aggExpr} AS ${quoteIdent(op.outputColumn || `${op.aggFunc.toLowerCase()}_${op.aggColumn}`)} FROM ${srcRef(op.table)} GROUP BY ${grpCols}`,
        sourceTable: op.table,
        targetTable: dest
      };
    }

    case 'pivot_table': {
      const dest = sanitizeTableName(op.outputTable || `${op.table}_pivoted`);
      const fn = op.aggFunc || 'SUM';
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(dest)} AS PIVOT ${srcRef(op.table)} ON ${quoteIdent(op.pivotColumn)} USING ${fn}(TRY_CAST(${quoteIdent(op.valueColumn)} AS DOUBLE))`,
        sourceTable: op.table,
        targetTable: dest
      };
    }

    case 'unpivot_table': {
      if (!op.valueColumns || op.valueColumns.length === 0) throw new Error('Select at least one column to unpivot.');
      const dest = sanitizeTableName(op.outputTable || `${op.table}_unpivoted`);
      const nameCol = quoteIdent(op.nameColumn || 'attribute');
      const valCol = quoteIdent(op.valueColumn || 'value');
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(dest)} AS UNPIVOT ${srcRef(op.table)} ON ${op.valueColumns.map(quoteIdent).join(', ')} INTO NAME ${nameCol} VALUE ${valCol}`,
        sourceTable: op.table,
        targetTable: dest
      };
    }

    case 'sample_table': {
      const dest = sanitizeTableName(op.outputTable || `${op.table}_sample`);
      const clause =
        op.mode === 'percent'
          ? `USING SAMPLE ${Math.max(0.1, Math.min(100, Number(op.value) || 10))} PERCENT (bernoulli)`
          : `USING SAMPLE ${Math.max(1, Math.round(Number(op.value) || 1000))} ROWS`;
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(dest)} AS SELECT * FROM ${srcRef(op.table)} ${clause}`,
        sourceTable: op.table,
        targetTable: dest
      };
    }

    case 'drop_orphan_rows': {
      const qt = targetRef(op.table);
      const st = srcRef(op.table);
      const fc = quoteIdent(op.column);
      const rc = quoteIdent(op.refColumn);
      const rt = srcRef(op.refTable);
      const matchCond = `CAST(${fc} AS VARCHAR) IN (SELECT DISTINCT CAST(${rc} AS VARCHAR) FROM ${rt} WHERE ${rc} IS NOT NULL)`;
      let quarantineSql: string | undefined;
      if (op.quarantine && !overrideTargetTable) {
        quarantineSql = `CREATE OR REPLACE TABLE main.${quoteIdent(`${op.table}_quarantine`)} AS SELECT *, 'orphan_foreign_key' AS _quarantine_reason FROM ${st} WHERE ${fc} IS NOT NULL AND NOT (${matchCond})`;
      }
      return {
        sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * EXCLUDE (_wt_ord) FROM (SELECT *, ROW_NUMBER() OVER () AS _wt_ord FROM ${st}) WHERE ${fc} IS NULL OR ${matchCond} ORDER BY _wt_ord`,
        quarantineSql,
        sourceTable: op.table,
        targetTable: op.table
      };
    }

    case 'rename_table': {
      const newName = sanitizeTableName(op.newName);
      if (overrideTargetTable) {
        return { sql: `CREATE OR REPLACE TABLE ${overrideTargetTable} AS SELECT * FROM ${srcRef(op.table)}`, sourceTable: op.table, targetTable: newName };
      }
      return {
        sql: `ALTER TABLE ${srcRef(op.table)} RENAME TO ${quoteIdent(newName)}`,
        sourceTable: op.table,
        targetTable: newName
      };
    }

    case 'duplicate_table': {
      const newName = sanitizeTableName(op.newName);
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(newName)} AS SELECT * FROM ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: newName
      };
    }

    case 'drop_table':
      return {
        sql: `DROP TABLE IF EXISTS ${srcRef(op.table)}`,
        sourceTable: op.table,
        targetTable: undefined,
        isTableDrop: true
      };

    case 'merge_tables': {
      const dest = sanitizeTableName(op.outputTable || `${op.leftTable}_${op.rightTable}_merged`);
      const leftSchema = await profileTable(workspaceId, op.leftTable);
      const rightSchema = await profileTable(workspaceId, op.rightTable);
      const leftNames = new Set(leftSchema.columns.map((c) => c.name.toLowerCase()));
      const joinType = op.joinType || 'LEFT';

      if (joinType === 'ANTI' || joinType === 'SEMI') {
        return {
          sql: `CREATE OR REPLACE TABLE ${targetRef(dest)} AS SELECT l.* FROM ${srcRef(op.leftTable)} l ${joinType} JOIN ${srcRef(op.rightTable)} r ON CAST(l.${quoteIdent(op.leftKey)} AS VARCHAR) = CAST(r.${quoteIdent(op.rightKey)} AS VARCHAR)`,
          sourceTable: op.leftTable,
          targetTable: dest
        };
      }

      // Automatic collision disambiguation for shared non-key column names
      const rightCols = rightSchema.columns
        .filter((c) => c.name !== op.rightKey)
        .map((c) => {
          const alias = leftNames.has(c.name.toLowerCase()) ? `${op.rightTable}_${c.name}` : c.name;
          return `r.${quoteIdent(c.name)} AS ${quoteIdent(alias)}`;
        });
      const selectClause = rightCols.length > 0 ? `l.*, ${rightCols.join(', ')}` : `l.*`;
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(dest)} AS SELECT ${selectClause} FROM ${srcRef(op.leftTable)} l ${joinType} JOIN ${srcRef(op.rightTable)} r ON CAST(l.${quoteIdent(op.leftKey)} AS VARCHAR) = CAST(r.${quoteIdent(op.rightKey)} AS VARCHAR)`,
        sourceTable: op.leftTable,
        targetTable: dest
      };
    }

    case 'append_tables': {
      if (!op.tables || op.tables.length < 2) throw new Error('Select at least 2 tables to append.');
      const dest = sanitizeTableName(op.outputTable || 'appended_master');
      return {
        sql: `CREATE OR REPLACE TABLE ${targetRef(dest)} AS ${op.tables.map((t) => `SELECT *, ${escapeSqlLiteral(t)} AS _source_table FROM ${srcRef(t)}`).join(' UNION ALL BY NAME ')}`,
        sourceTable: op.tables[0],
        targetTable: dest
      };
    }

    case 'custom_sql':
      if (overrideTargetTable) {
        throw new Error('Custom SQL steps cannot be dry-run safely. Apply them directly: every applied step is snapshotted and can be undone.');
      }
      if (!op.sql || !String(op.sql).trim()) throw new Error('Custom SQL is empty.');
      if (op.outputTable && isQueryOnlySql(op.sql)) {
        const out = sanitizeTableName(op.outputTable);
        return {
          sql: `CREATE OR REPLACE TABLE main.${quoteIdent(out)} AS ${String(op.sql).trim().replace(/;+\s*$/, '')}`,
          sourceTable: op.table,
          targetTable: out
        };
      }
      return {
        sql: op.sql,
        sourceTable: op.table,
        targetTable: op.table
      };

    default: {
      const unknownType = (op as { type?: unknown })?.type;
      throw new Error(`Unsupported WonderPrep operation "${String(unknownType ?? '')}".`);
    }
  }
}

// ============================================================================
// 3. Dry-Run Impact Preview (Zero Side-Effects Staging Table)
// ============================================================================

export async function previewPrepTransform(
  workspaceId: string,
  op: WonderPrepOp,
  label?: string
): Promise<DryRunPreviewResult> {
  const started = performance.now();
  const sourceTable =
    'table' in op && op.table
      ? op.table
      : op.type === 'merge_tables'
        ? op.leftTable
        : op.type === 'append_tables'
          ? op.tables[0]
          : '';

  if (!sourceTable) throw new Error('A source table is required for dry-run preview.');
  if (op.type === 'drop_table') {
    const beforeSchema = await profileTable(workspaceId, sourceTable);
    return {
      ok: true,
      tableName: sourceTable,
      label: label || `Drop table ${sourceTable}`,
      sql: `DROP TABLE IF EXISTS ${quoteIdent(sourceTable)}`,
      rowsBefore: beforeSchema.rowCount,
      rowsAfter: 0,
      rowDelta: -beforeSchema.rowCount,
      columnsBefore: beforeSchema.columns.length,
      columnsAfter: 0,
      warnings: [`This will permanently delete "${sourceTable}" (${beforeSchema.rowCount.toLocaleString()} rows).`],
      sampleBefore: [],
      sampleAfter: [],
      columns: [],
      executionMs: Math.round(performance.now() - started)
    };
  }

  const beforeSchema = await profileTable(workspaceId, sourceTable);
  const beforeSampleRes = await runRawSql(workspaceId, `SELECT * FROM main.${quoteIdent(sourceTable)} LIMIT 15`);

  const tmpName = `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const tmpRef = `_wt_preview.${quoteIdent(tmpName)}`;
  const built = await buildWonderPrepSql(workspaceId, op, tmpRef);
  const liveBuilt = await buildWonderPrepSql(workspaceId, op);
  if ((await countSqlStatements(workspaceId, built.sql)) !== 1) {
    throw new Error('This transform compiles to more than one SQL statement (check expressions for ";"). Nothing was run.');
  }

  const warnings: string[] = [];
  const newNullsIntroduced: { column: string; count: number }[] = [];

  try {
    await executeStatement(workspaceId, `CREATE SCHEMA IF NOT EXISTS _wt_preview`);
    await executeStatement(workspaceId, built.sql);

    const cntRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${tmpRef}`);
    const rowsAfter = Number(cntRes.rows[0]?.cnt ?? 0);
    const afterSampleRes = await runRawSql(workspaceId, `SELECT * FROM ${tmpRef} LIMIT 15`);

    const rowDelta = rowsAfter - beforeSchema.rowCount;
    if (rowDelta < 0 && Math.abs(rowDelta) / Math.max(1, beforeSchema.rowCount) > 0.25) {
      warnings.push(`High row reduction: ${Math.abs(rowDelta).toLocaleString()} rows (${Math.round((Math.abs(rowDelta) / beforeSchema.rowCount) * 100)}%) will be removed.`);
    }
    if (op.type === 'merge_tables' && rowsAfter > beforeSchema.rowCount * 1.05) {
      warnings.push(`Join fan-out warning: row count expands from ${beforeSchema.rowCount.toLocaleString()} to ${rowsAfter.toLocaleString()} (+${rowDelta.toLocaleString()} rows). Check right-table key uniqueness.`);
    }

    // Check if any surviving columns gained new NULLs (crucial for cast_date / cast_numeric safety!)
    const afterColNames = new Set(afterSampleRes.columns.map((c) => c.name));
    const checkCols = beforeSchema.columns.filter((c) => afterColNames.has(c.name)).slice(0, 20);
    if (checkCols.length > 0 && rowsAfter === beforeSchema.rowCount) {
      const nullExprs = checkCols.map((c, i) => `SUM(CASE WHEN ${quoteIdent(c.name)} IS NULL THEN 1 ELSE 0 END) AS n_${i}`).join(', ');
      const nullRes = await runRawSql(workspaceId, `SELECT ${nullExprs} FROM ${tmpRef}`);
      const row = nullRes.rows[0] || {};
      checkCols.forEach((c, i) => {
        const afterNulls = Number(row[`n_${i}`] ?? 0);
        const diff = afterNulls - c.nullCount;
        if (diff > 0) {
          newNullsIntroduced.push({ column: c.name, count: diff });
          warnings.push(`Column "${c.name}" will gain ${diff.toLocaleString()} new NULL value(s) (unparseable or nullified entries).`);
        }
      });
    }

    // For row-removing operations (dedupe, dedupe_by_key, drop_null_rows, handle_outliers remove, etc.),
    // pull the EXACT rows that will be removed AND show matching duplicate groups in Before vs After!
    let sampleBefore = beforeSampleRes.rows;
    let sampleAfter = afterSampleRes.rows;
    let removedSample: Record<string, unknown>[] | undefined;

    if (rowDelta < 0) {
      try {
        if (op.type === 'dedupe_by_key' && op.keys.length > 0) {
          const kc = quoteIdent(op.keys[0]);
          const partBy = op.keys.map(quoteIdent).join(', ');
          // Show duplicate groups specifically in Before & After so user sees the EXACT duplicates being merged!
          const dupKeysRes = await runRawSql(
            workspaceId,
            `SELECT ${kc} AS k FROM main.${quoteIdent(sourceTable)} WHERE ${kc} IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1 LIMIT 8`
          );
          if (dupKeysRes.rows.length > 0) {
            const keyList = dupKeysRes.rows.map((r) => escapeSqlLiteral(r.k)).join(', ');
            const bDup = await runRawSql(
              workspaceId,
              `SELECT * FROM main.${quoteIdent(sourceTable)} WHERE ${kc} IN (${keyList}) ORDER BY ${kc} LIMIT 25`
            );
            const aDup = await runRawSql(
              workspaceId,
              `SELECT * FROM ${tmpRef} WHERE ${kc} IN (${keyList}) ORDER BY ${kc} LIMIT 25`
            );
            if (bDup.rows.length > 0) sampleBefore = bDup.rows;
            if (aDup.rows.length > 0) sampleAfter = aDup.rows;
          }
          // Compute exact rows that will be dropped/quarantined
          const nonNullScore = beforeSchema.columns
            .map((c) => `CASE WHEN ${quoteIdent(c.name)} IS NOT NULL THEN 1 ELSE 0 END`)
            .join(' + ');
          const ord =
            op.strategy === 'most_complete'
              ? `(${nonNullScore}) DESC`
              : op.strategy === 'keep_last'
                ? `_wt_orig_row DESC`
                : `_wt_orig_row ASC`;
          const remRes = await runRawSql(
            workspaceId,
            `WITH _n AS (SELECT *, ROW_NUMBER() OVER () AS _wt_orig_row FROM main.${quoteIdent(sourceTable)}),
                  _r AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${partBy} ORDER BY ${ord}) AS _wt_rn FROM _n)
             SELECT * EXCLUDE (_wt_orig_row, _wt_rn) FROM _r WHERE _wt_rn > 1 ORDER BY ${kc} LIMIT 25`
          );
          if (remRes.rows.length > 0) removedSample = remRes.rows;
        } else {
          // Generic row-removal preview: rows in BEFORE that are NOT in AFTER
          const remRes = await runRawSql(
            workspaceId,
            `SELECT * FROM main.${quoteIdent(sourceTable)} EXCEPT SELECT * FROM ${tmpRef} LIMIT 25`
          );
          if (remRes.rows.length > 0) {
            removedSample = remRes.rows;
            sampleBefore = remRes.rows;
          }
        }
      } catch {
        // fallback to default sample
      }
    }

    // Pull changed rows side-by-side when a specific column is modified (much more informative than arbitrary first 15 rows!)
    const targetCol = 'column' in op && typeof op.column === 'string' ? op.column : undefined;
    if (targetCol && rowsAfter === beforeSchema.rowCount && afterColNames.has(targetCol)) {
      try {
        const tc = quoteIdent(targetCol);
        const diffRes = await runRawSql(
          workspaceId,
          `WITH _b AS (SELECT *, ROW_NUMBER() OVER () AS _rn FROM main.${quoteIdent(sourceTable)}),
                _a AS (SELECT *, ROW_NUMBER() OVER () AS _rn FROM ${tmpRef})
           SELECT _b._rn AS _row_num, CAST(_b.${tc} AS VARCHAR) AS _before_val, CAST(_a.${tc} AS VARCHAR) AS _after_val
           FROM _b JOIN _a ON _b._rn = _a._rn
           WHERE COALESCE(CAST(_b.${tc} AS VARCHAR), '__WT_NULL__') <> COALESCE(CAST(_a.${tc} AS VARCHAR), '__WT_NULL__')
           LIMIT 20`
        );
        if (diffRes.rows.length > 0) {
          const rns = diffRes.rows.map((r) => Number(r._row_num)).filter(Number.isFinite);
          if (rns.length > 0) {
            const rnList = rns.join(', ');
            const bChanged = await runRawSql(
              workspaceId,
              `WITH _b AS (SELECT *, ROW_NUMBER() OVER () AS _rn FROM main.${quoteIdent(sourceTable)}) SELECT * EXCLUDE (_rn) FROM _b WHERE _rn IN (${rnList}) ORDER BY _rn`
            );
            const aChanged = await runRawSql(
              workspaceId,
              `WITH _a AS (SELECT *, ROW_NUMBER() OVER () AS _rn FROM ${tmpRef}) SELECT * EXCLUDE (_rn) FROM _a WHERE _rn IN (${rnList}) ORDER BY _rn`
            );
            if (bChanged.rows.length > 0 && aChanged.rows.length > 0) {
              sampleBefore = bChanged.rows;
              sampleAfter = aChanged.rows;
            }
          }
        }
      } catch {
        // fallback to default first-15 sample
      }
    }

    // Exact cell-level Before -> After for fixes that keep every row: the same row compared before and after,
    // over every column both versions share, so the preview shows the real values that change (not the first
    // rows of the table, which are usually untouched). Very large tables compare their first 500,000 rows.
    let cellChanges: { row: number; column: string; before: unknown; after: unknown }[] | undefined;
    let changedByColumn: { column: string; count: number }[] | undefined;
    let changedRows: number | undefined;
    let comparedRows: number | undefined;
    const addedColumns = afterSampleRes.columns.map((c) => c.name).filter((n) => !beforeSchema.columns.some((b) => b.name === n));
    if (rowsAfter === beforeSchema.rowCount) {
      try {
        const shared = beforeSchema.columns.map((c) => c.name).filter((n) => afterColNames.has(n)).slice(0, 80);
        if (shared.length > 0) {
          const window = Math.min(beforeSchema.rowCount, 500_000);
          const differs = (n: string) => `CAST(_b.${quoteIdent(n)} AS VARCHAR) IS DISTINCT FROM CAST(_a.${quoteIdent(n)} AS VARCHAR)`;
          const pair = `WITH _b AS (SELECT *, ROW_NUMBER() OVER () AS _wt_rn FROM main.${quoteIdent(sourceTable)} LIMIT ${window}),
                            _a AS (SELECT *, ROW_NUMBER() OVER () AS _wt_rn FROM ${tmpRef} LIMIT ${window})`;
          const countsRes = await runRawSql(
            workspaceId,
            `${pair} SELECT COUNT(*) FILTER (WHERE ${shared.map(differs).join(' OR ')}) AS _rows, ${shared
              .map((n, i) => `COUNT(*) FILTER (WHERE ${differs(n)}) AS n_${i}`)
              .join(', ')} FROM _b JOIN _a USING (_wt_rn)`
          );
          const cr = countsRes.rows[0] || {};
          changedRows = Number(cr._rows ?? 0);
          comparedRows = window;
          changedByColumn = shared.map((n, i) => ({ column: n, count: Number(cr[`n_${i}`] ?? 0) })).filter((x) => x.count > 0);
          const changedCols = changedByColumn.map((x) => x.column).slice(0, 12);
          if (changedCols.length > 0) {
            const diffRes = await runRawSql(
              workspaceId,
              `${pair} SELECT _wt_rn, ${changedCols
                .map((n, i) => `CAST(_b.${quoteIdent(n)} AS VARCHAR) AS b_${i}, CAST(_a.${quoteIdent(n)} AS VARCHAR) AS a_${i}`)
                .join(', ')} FROM _b JOIN _a USING (_wt_rn) WHERE ${changedCols.map(differs).join(' OR ')} ORDER BY _wt_rn LIMIT 40`
            );
            cellChanges = [];
            for (const r of diffRes.rows) {
              changedCols.forEach((n, i) => {
                const b = r[`b_${i}`] ?? null;
                const a = r[`a_${i}`] ?? null;
                if (b !== a) cellChanges!.push({ row: Number(r._wt_rn), column: n, before: b, after: a });
              });
            }
            // The side-by-side tables show those same rows, changed columns first.
            const rnList = [...new Set(cellChanges.map((c) => c.row))].slice(0, 15).join(', ');
            if (rnList) {
              const order = [...changedCols, ...afterSampleRes.columns.map((c) => c.name).filter((n) => !changedCols.includes(n))];
              const pick = (alias: string) => order.filter((n) => alias === '_a' || beforeSchema.columns.some((b) => b.name === n)).map(quoteIdent).join(', ');
              const bRows = await runRawSql(workspaceId, `WITH _b AS (SELECT *, ROW_NUMBER() OVER () AS _wt_rn FROM main.${quoteIdent(sourceTable)}) SELECT ${pick('_b')} FROM _b WHERE _wt_rn IN (${rnList}) ORDER BY _wt_rn`);
              const aRows = await runRawSql(workspaceId, `WITH _a AS (SELECT *, ROW_NUMBER() OVER () AS _wt_rn FROM ${tmpRef}) SELECT ${pick('_a')} FROM _a WHERE _wt_rn IN (${rnList}) ORDER BY _wt_rn`);
              if (bRows.rows.length && aRows.rows.length) {
                sampleBefore = bRows.rows;
                sampleAfter = aRows.rows;
              }
            }
          }
        }
      } catch {
        // keep the row-level samples
      }
    }
    // Columns for the side-by-side tables: changed and added columns first, then the rest.
    const frontCols = [...(changedByColumn || []).map((x) => x.column), ...addedColumns];
    const orderedColumns = [
      ...afterSampleRes.columns.filter((c) => frontCols.includes(c.name)).sort((x, y) => frontCols.indexOf(x.name) - frontCols.indexOf(y.name)),
      ...afterSampleRes.columns.filter((c) => !frontCols.includes(c.name))
    ];

    const whatItWillDo = describePrepOperation(op, beforeSchema.rowCount, rowsAfter);

    return {
      ok: true,
      tableName: sourceTable,
      label: label || op.type,
      whatItWillDo,
      sql: liveBuilt.sql,
      rowsBefore: beforeSchema.rowCount,
      rowsAfter,
      rowDelta,
      columnsBefore: beforeSchema.columns.length,
      columnsAfter: afterSampleRes.columns.length,
      affectedRowsEstimate: Math.abs(rowDelta) || newNullsIntroduced.reduce((a, b) => a + b.count, 0),
      newNullsIntroduced,
      warnings,
      sampleBefore,
      sampleAfter,
      removedSample,
      columns: orderedColumns,
      executionMs: Math.round(performance.now() - started),
      cellChanges,
      changedByColumn,
      changedRows,
      comparedRows,
      addedColumns
    };
  } finally {
    await executeStatement(workspaceId, `DROP TABLE IF EXISTS ${tmpRef}`).catch(() => undefined);
  }
}

// ============================================================================
// 3B. Live Affected-Rows Inspector (Shows Exact Offending Rows in the Table)
// ============================================================================

export async function inspectFindingRows(
  workspaceId: string,
  params: {
    tableName: string;
    columnName?: string;
    detector: string;
    recommendedOp?: Record<string, unknown>;
    limit?: number;
  }
): Promise<FindingInspectResult> {
  const { tableName, columnName, detector, recommendedOp } = params;
  const limit = Math.max(10, Math.min(200, Number(params.limit ?? 80)));
  const qt = `main.${quoteIdent(tableName)}`;
  const qc = columnName ? quoteIdent(columnName) : undefined;

  let whereSql = '';
  let customSelectSql = '';
  let note = '';

  switch (detector) {
    case 'exact_row_duplicates':
      {
        const allCols = (await profileTable(workspaceId, tableName)).columns.map((c) => quoteIdent(c.name)).join(', ');
        customSelectSql = `WITH _c AS (SELECT *, COUNT(*) OVER (PARTITION BY ${allCols}) AS _dup_count FROM ${qt}) SELECT * FROM _c WHERE _dup_count > 1 LIMIT ${limit}`;
      }
      note = 'Showing exact duplicate rows (with _dup_count showing how many times each identical row appears).';
      break;

    case 'key_entity_duplicates':
      if (qc) {
        customSelectSql = `WITH _k AS (SELECT ${qc} AS _k, COUNT(*) AS _cnt FROM ${qt} WHERE ${qc} IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1)
          SELECT t.*, _k._cnt AS _key_occurrences FROM ${qt} t JOIN _k ON t.${qc} = _k._k ORDER BY t.${qc} ASC LIMIT ${limit}`;
        note = `Showing rows with duplicate "${columnName}" keys grouped side-by-side so you can compare conflicting values.`;
      }
      break;

    case 'missing_text':
    case 'missing_numeric':
    case 'empty_column':
      if (qc) {
        whereSql = `${qc} IS NULL`;
        note = `Showing rows where "${columnName}" is NULL.`;
      }
      break;

    case 'ambiguous_null_tokens':
      if (qc) {
        whereSql = `${qc} IS NOT NULL AND LOWER(TRIM(CAST(${qc} AS VARCHAR))) IN (${AMBIGUOUS_NULL_SQL_LIST})`;
        note = `Showing rows where "${columnName}" holds a value that may or may not mean missing (NA, None, Unknown).`;
      }
      break;
    case 'disguised_nulls':
      if (qc) {
        whereSql = `${qc} IS NOT NULL AND LOWER(TRIM(CAST(${qc} AS VARCHAR))) IN (${STRICT_NULL_SQL_LIST})`;
        note = `Showing rows with placeholder strings ('', 'N/A', 'null', '-', 'TBD', etc.) in "${columnName}".`;
      }
      break;

    case 'numeric_sentinels':
      if (qc) {
        whereSql = `TRY_CAST(${qc} AS DOUBLE) IN (-999, -9999, -99999, 999999, 9999999)`;
        note = `Showing rows containing sentinel placeholder codes (-999 / 999999) in "${columnName}".`;
      }
      break;

    case 'negative_domain_violation':
    case 'negative_sign_convention':
      if (qc) {
        whereSql = `TRY_CAST(${qc} AS DOUBLE) < 0`;
        note = `Showing rows with negative values in "${columnName}".`;
      }
      break;

    case 'percentage_out_of_range':
      if (qc) {
        whereSql = `TRY_CAST(${qc} AS DOUBLE) > 100 OR TRY_CAST(${qc} AS DOUBLE) < -100`;
        note = `Showing rows outside [-100, 100] in "${columnName}".`;
      }
      break;

    case 'statistical_outliers_iqr_mad':
      if (qc) {
        customSelectSql = `WITH _q AS (
            SELECT QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.25) AS q1,
                   QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.50) AS med,
                   QUANTILE_CONT(TRY_CAST(${qc} AS DOUBLE), 0.75) AS q3
            FROM ${qt} WHERE ${qc} IS NOT NULL
          )
          SELECT s.* FROM ${qt} s CROSS JOIN _q
          WHERE TRY_CAST(s.${qc} AS DOUBLE) < (_q.q1 - 1.5 * (_q.q3 - _q.q1))
             OR TRY_CAST(s.${qc} AS DOUBLE) > (_q.q3 + 1.5 * (_q.q3 - _q.q1))
          ORDER BY ABS(TRY_CAST(s.${qc} AS DOUBLE) - _q.med) DESC
          LIMIT ${limit}`;
        note = `Showing statistical outlier rows in "${columnName}" sorted from most extreme to least extreme.`;
      }
      break;

    case 'dirty_currency_numeric':
    case 'mixed_numeric_text':
      if (qc) {
        whereSql = `${qc} IS NOT NULL AND (regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '[\\$€£¥₹%,]') OR NOT regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '^-?[0-9]+(\\.[0-9]+)?$'))`;
        note = `Showing rows where "${columnName}" has currency/percent symbols or non-numeric text.`;
      }
      break;

    case 'varchar_mixed_dates':
      if (qc) {
        customSelectSql = `SELECT *, CASE WHEN (${buildSmartDateExpr(qc)}) IS NULL THEN 'Unparseable' ELSE 'Parsed OK' END AS _date_parse_status
          FROM ${qt} WHERE ${qc} IS NOT NULL
          ORDER BY CASE WHEN (${buildSmartDateExpr(qc)}) IS NULL THEN 0 ELSE 1 END ASC
          LIMIT ${limit}`;
        note = `Showing text-date rows in "${columnName}" (unparseable values listed first).`;
      }
      break;

    case 'invalid_email_format':
      if (qc) {
        whereSql = `${qc} IS NOT NULL AND LOWER(TRIM(CAST(${qc} AS VARCHAR))) NOT IN (${DISGUISED_NULL_SQL_LIST}) AND NOT regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$')`;
        note = `Showing rows with malformed email addresses in "${columnName}".`;
      }
      break;

    case 'dirty_whitespace_control':
      if (qc) {
        whereSql = `${qc} IS NOT NULL AND (CAST(${qc} AS VARCHAR) <> TRIM(CAST(${qc} AS VARCHAR)) OR regexp_matches(CAST(${qc} AS VARCHAR), '  +|[\\t\\r\\n\\x00-\\x1F]') OR contains(CAST(${qc} AS VARCHAR), chr(160)))`;
        note = `Showing rows with leading/trailing spaces, double spaces, or control characters in "${columnName}".`;
      }
      break;

    case 'categorical_case_drift':
      if (qc) {
        customSelectSql = `WITH _g AS (
            SELECT LOWER(TRIM(regexp_replace(CAST(${qc} AS VARCHAR), '\\s+', ' ', 'g'))) AS _norm
            FROM ${qt} WHERE ${qc} IS NOT NULL
            GROUP BY 1 HAVING COUNT(DISTINCT CAST(${qc} AS VARCHAR)) > 1
          )
          SELECT t.* FROM ${qt} t
          JOIN _g ON LOWER(TRIM(regexp_replace(CAST(t.${qc} AS VARCHAR), '\\s+', ' ', 'g'))) = _g._norm
          ORDER BY _g._norm, t.${qc}
          LIMIT ${limit}`;
        note = `Showing rows with inconsistent capitalization or spacing variants in "${columnName}".`;
      }
      break;

    case 'fuzzy_category_typos': {
      const mappings = (recommendedOp?.mappings as Record<string, string> | undefined) || {};
      const variants = [...new Set([...Object.keys(mappings), ...Object.values(mappings)])];
      if (qc && variants.length > 0) {
        const list = variants.map(escapeSqlLiteral).join(', ');
        customSelectSql = `SELECT * FROM ${qt} WHERE TRIM(CAST(${qc} AS VARCHAR)) IN (${list}) ORDER BY ${qc} LIMIT ${limit}`;
        note = `Showing rows containing the suspected typo variants and their canonical labels in "${columnName}".`;
      }
      break;
    }

    case 'sentinel_dates':
      if (qc) {
        whereSql = `CAST(${qc} AS DATE) IN (DATE '1900-01-01', DATE '1970-01-01', DATE '9999-12-31')`;
        note = `Showing rows with sentinel placeholder dates (1900-01-01 / 1970-01-01) in "${columnName}".`;
      }
      break;

    case 'future_historical_dates':
      if (qc) {
        whereSql = `CAST(${qc} AS DATE) > CURRENT_DATE`;
        note = `Showing rows with future dates in "${columnName}".`;
      }
      break;

    case 'orphan_foreign_keys': {
      const refTable = String(recommendedOp?.refTable || '');
      const refColumn = String(recommendedOp?.refColumn || '');
      if (qc && refTable && refColumn) {
        customSelectSql = `SELECT f.* FROM ${qt} f
          LEFT JOIN (SELECT DISTINCT CAST(${quoteIdent(refColumn)} AS VARCHAR) AS _k FROM main.${quoteIdent(refTable)} WHERE ${quoteIdent(refColumn)} IS NOT NULL) d
            ON CAST(f.${qc} AS VARCHAR) = d._k
          WHERE f.${qc} IS NOT NULL AND d._k IS NULL
          LIMIT ${limit}`;
        note = `Showing orphan rows whose "${columnName}" does not exist in "${refTable}.${refColumn}".`;
      }
      break;
    }

    default:
      break;
  }

  // Per-row description of the exact problem where it is not visible on screen (spaces, tabs, line breaks).
  let issueExpr = '';
  if (qc && detector === 'dirty_whitespace_control') {
    const v = `CAST(${qc} AS VARCHAR)`;
    issueExpr = `concat_ws(', ',
      CASE WHEN regexp_matches(${v}, '^[ \\t\\r\\n]') THEN 'leading space' END,
      CASE WHEN regexp_matches(${v}, '[ \\t\\r\\n]$') THEN 'trailing space' END,
      CASE WHEN regexp_matches(${v}, '\\S  +\\S') THEN 'double space' END,
      CASE WHEN contains(${v}, chr(9)) THEN 'tab' END,
      CASE WHEN regexp_matches(${v}, '[\\r\\n]') THEN 'line break' END,
      CASE WHEN contains(${v}, chr(160)) THEN 'non-breaking space' END,
      CASE WHEN regexp_matches(${v}, '[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F]') THEN 'control character' END)`;
  }
  const issueCol = issueExpr ? '_issue' : undefined;
  // The column the finding is about comes first, so it is never scrolled out of view.
  const front = qc ? `${qc}${issueExpr ? `, ${issueExpr} AS _issue` : ''}, * EXCLUDE (${qc})` : '*';
  const inspectSql = customSelectSql
    ? qc
      ? `SELECT ${front} FROM (${customSelectSql}) _wt_s`
      : customSelectSql
    : whereSql
      ? `SELECT ${front} FROM ${qt} WHERE ${whereSql} LIMIT ${limit}`
      : `SELECT ${front} FROM ${qt} LIMIT ${limit}`;

  const res = await runRawSql(workspaceId, inspectSql, { maxRows: limit });
  // The real number of affected rows, not the size of the sample shown.
  let totalAffected = res.rowCount;
  if (whereSql) {
    try {
      const c = await runRawSql(workspaceId, `SELECT COUNT(*) AS n FROM ${qt} WHERE ${whereSql}`);
      totalAffected = Number(c.rows[0]?.n ?? res.rowCount);
    } catch {
      // keep the sample size
    }
  }
  return {
    ok: true,
    tableName,
    columnName,
    detector,
    totalAffected,
    shownRows: res.rows.length,
    rows: res.rows,
    columns: res.columns,
    highlightColumn: columnName,
    issueColumn: issueCol,
    inspectSql,
    note: note || `Showing sample rows from "${tableName}".`
  };
}

// ============================================================================
// 4. SQL Recipe Exporter (Reproducible Pipeline)
// ============================================================================

export async function exportPrepRecipeSql(workspaceId: string): Promise<{ sql: string; stepCount: number }> {
  const steps = store.data.prepSteps.filter((s) => s.workspaceId === workspaceId && s.enabled);
  const lines: string[] = [
    `-- ============================================================================`,
    `-- WonderPrep Reproducible DuckDB SQL Pipeline`,
    `-- Workspace: ${workspaceId}`,
    `-- Exported:  ${new Date().toISOString()}`,
    `-- Steps:     ${steps.length}`,
    `-- ============================================================================`,
    ``
  ];
  let idx = 1;
  for (const step of steps) {
    lines.push(`-- Step ${idx++}: ${step.label}`);
    try {
      const built = await buildWonderPrepSql(workspaceId, step.op as WonderPrepOp);
      if (built.quarantineSql) {
        lines.push(`${built.quarantineSql};`);
      }
      lines.push(`${built.sql};`);
    } catch (err) {
      lines.push(`-- [Skipped: ${err instanceof Error ? err.message : String(err)}]`);
    }
    lines.push('');
  }
  return { sql: lines.join('\n'), stepCount: steps.length };
}

/**
 * Generate a clear, plain-English explanation of what a WonderPrep operation will do or just did,
 * so the user always knows whether rows were dropped, quarantined, capped, flagged, or imputed.
 */
export function describePrepOperation(
  op: WonderPrepOp,
  rowsBefore: number,
  rowsAfter: number,
  quarantineTable?: string
): string {
  const removed = Math.max(0, rowsBefore - rowsAfter);
  const qNote = quarantineTable
    ? ` All ${removed.toLocaleString()} removed row(s) are safely archived in "${quarantineTable}" so nothing is permanently lost.`
    : '';

  switch (op.type) {
    case 'dedupe':
      return `Removed ${removed.toLocaleString()} exact full-row duplicate(s) from "${op.table}" (${rowsBefore.toLocaleString()} → ${rowsAfter.toLocaleString()} rows).${qNote}`;
    case 'flag_duplicates':
      return `Non-destructive: kept all ${rowsAfter.toLocaleString()} rows in "${op.table}" and added a boolean column "${op.outputColumn || `${op.keys[0]}_is_duplicate`}" marking every repeating "${op.keys.join(', ')}" key as TRUE.`;
    case 'dedupe_by_key': {
      const stratText =
        op.strategy === 'most_complete'
          ? 'kept the 1 most-complete row (fewest NULLs) for each duplicate key'
          : op.strategy === 'keep_first'
            ? 'kept the first occurrence of each duplicate key'
            : op.strategy === 'keep_last'
              ? 'kept the last occurrence of each duplicate key'
              : `kept the row with the ${op.strategy === 'keep_max' ? 'highest' : 'lowest'} "${op.orderColumn || 'value'}" per duplicate key`;
      return `Grouped "${op.table}" by "${op.keys.join(', ')}", ${stratText}, and removed ${removed.toLocaleString()} extra duplicate row(s) (${rowsBefore.toLocaleString()} → ${rowsAfter.toLocaleString()} rows).${qNote}`;
    }
    case 'normalize_nulls':
      if (op.onlyValues && op.onlyValues.length > 0) {
        return `Set ${op.onlyValues.length.toLocaleString()} listed value(s)${op.column ? ` in "${op.column}"` : ''} (e.g. ${op.onlyValues
          .slice(0, 3)
          .map((v) => `"${v}"`)
          .join(', ')}) to ${op.replaceWith ? `'${op.replaceWith}'` : 'empty (NULL)'}, plus placeholder text such as 'N/A'. All ${rowsAfter.toLocaleString()} rows were kept.`;
      }
      return `Converted disguised placeholder strings ('', 'N/A', 'null', '-', 'TBD') and numeric/date sentinels (-999, 1900-01-01)${op.column ? ` in "${op.column}"` : ''} into ${op.replaceWith ? `'${op.replaceWith}'` : 'true SQL NULL'}. All ${rowsAfter.toLocaleString()} rows were kept.`;
    case 'fill_null':
      return `Filled missing (NULL) cells in "${op.column}" with "${op.fillValue}" while preserving the column's native data type. All ${rowsAfter.toLocaleString()} rows were kept.`;
    case 'impute_null':
      return `Imputed missing (NULL) values in "${op.column}" using the ${op.strategy.replace('_', ' ')} strategy. All ${rowsAfter.toLocaleString()} rows were kept.`;
    case 'drop_null_rows':
      return `Removed ${removed.toLocaleString()} row(s) with missing values${op.columns?.length ? ` in "${op.columns.join(', ')}"` : ''} (${rowsBefore.toLocaleString()} → ${rowsAfter.toLocaleString()} rows).${qNote}`;
    case 'flag_outliers':
      return `Non-destructive: kept all ${rowsAfter.toLocaleString()} rows and added boolean column "${op.outputColumn || `${op.column}_is_outlier`}" flagging statistical outliers in "${op.column}" (${(op.method || 'iqr').toUpperCase()}).`;
    case 'cap_outliers':
      return `Winsorized (capped) extreme values in "${op.column}" to the ${(op.method || 'iqr') === 'percentile' ? '1st–99th percentile' : 'Tukey IQR (1.5×)'} fences without dropping any rows (${rowsAfter.toLocaleString()} rows kept).`;
    case 'handle_outliers':
      return op.action === 'remove'
        ? `Removed ${removed.toLocaleString()} statistical outlier row(s) based on "${op.column}" (${rowsBefore.toLocaleString()} → ${rowsAfter.toLocaleString()} rows).${qNote}`
        : `Replaced statistical outliers in "${op.column}" with ${op.action === 'median' ? 'the column median' : 'NULL'} while keeping all ${rowsAfter.toLocaleString()} rows.`;
    case 'fix_negatives':
      return op.mode === 'remove'
        ? `Removed ${removed.toLocaleString()} row(s) with negative "${op.column}" values (${rowsBefore.toLocaleString()} → ${rowsAfter.toLocaleString()} rows).${qNote}`
        : op.mode === 'negate'
          ? `Flipped the sign of every value in "${op.column}" (outflows recorded as negatives are now positive; refunds/credits are now negative) while keeping all ${rowsAfter.toLocaleString()} rows.`
          : `Converted negative values in "${op.column}" to ${op.mode === 'abs' ? 'positive (ABS)' : op.mode === 'zero' ? '0' : 'NULL'} while keeping all ${rowsAfter.toLocaleString()} rows.`;
    case 'clean_text':
      return `Cleaned whitespace, control characters${op.caseMode && op.caseMode !== 'none' ? `, and standardized casing (${op.caseMode})` : ''} in "${op.column}" across ${rowsAfter.toLocaleString()} rows.`;
    case 'map_values':
      return `Merged ${Object.keys(op.mappings || {}).length} variant label(s) into canonical values in "${op.column}" without dropping any rows.`;
    case 'smart_cast_date':
    case 'cast_date':
      return `Parsed text dates in "${op.column}" into native DATE type across ${rowsAfter.toLocaleString()} rows.`;
    case 'cast_numeric':
      return `Converted "${op.column}" to numbers: currency symbols, thousands separators (1,234 / 1.234 / 2,50,000), accounting negatives (300) and percent signs are handled; text that is not a number becomes empty instead of a wrong value. ${rowsAfter.toLocaleString()} rows kept.`;
    case 'standardize_variants':
      return `Replaced case/spacing variants in "${op.column}" with each value's most common spelling (e.g. "usa ", "Usa" -> "USA"). All ${rowsAfter.toLocaleString()} rows were kept.`;
    case 'cast_boolean':
      return `Standardized Yes/No/1/0/True/False strings in "${op.column}" into native BOOLEAN across ${rowsAfter.toLocaleString()} rows.`;
    case 'standardize_column_names':
      return `Renamed messy column headers in "${op.table}" to clean snake_case. All ${rowsAfter.toLocaleString()} rows were kept.`;
    case 'drop_orphan_rows':
      return `Removed ${removed.toLocaleString()} orphan row(s) whose "${op.column}" key did not exist in "${op.refTable}.${op.refColumn}" (${rowsBefore.toLocaleString()} → ${rowsAfter.toLocaleString()} rows).${qNote}`;
    default:
      return `Executed "${op.type}" (${rowsBefore.toLocaleString()} → ${rowsAfter.toLocaleString()} rows).${qNote}`;
  }
}
