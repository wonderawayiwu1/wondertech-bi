import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spreadsheetToCsvSheetsFile } from './spreadsheetReader.js';
import { DuckDBInstance, StatementType, type DuckDBConnection } from '@duckdb/node-api';
import type {
  ColumnProfile,
  TableSchema,
  TableRelationship,
  QueryResult,
  CleaningSuggestion
} from '@wondertech/shared';
import { assertValidWorkspaceId, getWorkspaceDbPath, getUploadsDir, newId } from './store.js';

// ============================================================================
// Engine management — one DuckDB instance per client workspace, and a FRESH
// connection per query (DuckDB connections must not be shared by concurrent
// requests; sharing one connection was a cause of freezes/crashes).
// ============================================================================

const instances = new Map<string, Promise<DuckDBInstance>>();
const schemaVersion = new Map<string, number>();
const schemaCache = new Map<string, { version: number; schemas: TableSchema[] }>();
const cleaningCache = new Map<string, { version: number; items: CleaningSuggestion[] }>();

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function escapeSqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return `'${String(val).replace(/'/g, "''")}'`;
}

export function sanitizeTableName(raw: string): string {
  const base = raw
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base) return 'table_data';
  return /^[0-9]/.test(base) ? `t_${base}` : base;
}

function escapeSqlPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/'/g, "''");
}

/** Mark workspace schema as changed so cached profiles are recomputed. */
export function invalidateSchema(workspaceId: string): void {
  schemaVersion.set(workspaceId, (schemaVersion.get(workspaceId) ?? 0) + 1);
}

function currentVersion(workspaceId: string): number {
  return schemaVersion.get(workspaceId) ?? 0;
}

async function getInstance(workspaceId: string): Promise<DuckDBInstance> {
  assertValidWorkspaceId(workspaceId);
  let p = instances.get(workspaceId);
  if (!p) {
    p = (async () => {
      const totalRamGb = Math.floor(os.totalmem() / (1024 ** 3));
      const autoMemGb = Math.min(32, Math.max(4, Math.floor(totalRamGb * 0.65)));
      const autoThreads = Math.min(16, Math.max(2, os.cpus().length || 4));
      const dbPath = getWorkspaceDbPath(workspaceId);
      const tempDir = path.join(path.dirname(dbPath), 'duckdb_temp');
      fs.mkdirSync(tempDir, { recursive: true });

      const inst = await DuckDBInstance.create(dbPath, {
        memory_limit: process.env.DUCKDB_MEMORY_LIMIT || `${autoMemGb}GB`,
        threads: String(Math.max(2, Number(process.env.DUCKDB_THREADS || autoThreads))),
        temp_directory: tempDir,
        // Row order is data in a prep tool: keep-first dedupe, forward fill, top/bottom rows, promote headers and
        // before/after previews all depend on it. 'false' let a single trim reorder millions of rows.
        preserve_insertion_order: process.env.DUCKDB_PRESERVE_ORDER === 'false' ? 'false' : 'true'
      });
      if (workspaceId === 'ws_demo_retail') {
        const c = await inst.connect();
        try {
          await ensureDemoDataset(c);
        } finally {
          c.closeSync();
        }
      }
      return inst;
    })();
    instances.set(workspaceId, p);
    p.catch(() => instances.delete(workspaceId));
  }
  return p;
}

export async function withConnection<T>(workspaceId: string, fn: (c: DuckDBConnection) => Promise<T>): Promise<T> {
  const inst = await getInstance(workspaceId);
  const conn = await inst.connect();
  try {
    return await fn(conn);
  } finally {
    try {
      conn.closeSync();
    } catch {
      // ignore
    }
  }
}

function normalizeValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === 'bigint') {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val.toString();
  }
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown> & { toDouble?: () => number; toString: () => string };
    if (typeof obj.toDouble === 'function') {
      const d = obj.toDouble();
      return Number.isFinite(d) ? Math.round(d * 1e6) / 1e6 : null;
    }
    if (Array.isArray(val)) return val.map(normalizeValue);
    const s = obj.toString();
    if (s !== '[object Object]') return s;
    return JSON.stringify(val, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  }
  return val;
}

const READ_ONLY_START = ['SELECT', 'WITH', 'DESCRIBE', 'SUMMARIZE', 'SHOW', 'EXPLAIN', 'VALUES', 'FROM', 'PIVOT', 'UNPIVOT', '('];
const FORBIDDEN = /\b(DROP|DELETE|TRUNCATE|ALTER|UPDATE|INSERT|CREATE|ATTACH|DETACH|COPY|EXPORT|IMPORT|PRAGMA|CALL|INSTALL|LOAD|SET|RESET|CHECKPOINT|VACUUM|MERGE|USE|BEGIN|COMMIT|ROLLBACK|PREPARE|EXECUTE|DEALLOCATE)\b/i;
// Table / scalar functions that read files, URLs or other databases, or reveal secrets/environment.
const FORBIDDEN_FUNCTIONS =
  /\b(read_\w+|parquet_\w+|sniff_csv|glob|query|query_table|sqlite_\w+|postgres_\w+|mysql_\w+|delta_scan|iceberg_\w+|duckdb_secrets|which_secret|getenv|load_extension|httpfs\w*|json_execute_serialized_sql|from_substrait\w*)\s*\(/i;

/**
 * Single-pass SQL lexer: blanks out string literals, dollar-quoted strings, quoted identifiers and comments
 * (in that precedence), so keyword scans never see their contents and comments cannot hide statements.
 * Returns `null` when a literal or comment is unterminated.
 */
export function maskSqlLiterals(sql: string): { masked: string; hasStringTableRef: boolean } | null {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2);
      if (close === -1) return null;
      i = close + 2;
      out += ' ';
    } else if (ch === "'" || ch === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= n) return null;
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      out += ch === "'" ? "''" : '"_"';
      i = j + 1;
    } else if (ch === '$') {
      const m = /^\$([A-Za-z_]\w*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const close = sql.indexOf(tag, i + tag.length);
        if (close === -1) return null;
        out += "''";
        i = close + tag.length;
      } else {
        out += ch;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  // `FROM 'file.csv'` / `JOIN 's3://…'` replacement scans read files directly.
  const hasStringTableRef = /\b(FROM|JOIN)\s*\(?\s*''/i.test(out);
  return { masked: out, hasStringTableRef };
}

/** Throws unless `sql` is exactly one read-only query that cannot reach files, the network or settings. */
export function assertReadOnlySql(sql: string): void {
  const lexed = maskSqlLiterals(sql);
  if (!lexed) throw new Error('SQL has an unterminated string, identifier or comment.');
  const clean = lexed.masked.trim().replace(/;+\s*$/, '').trim();
  const firstWord = (clean.match(/^\(|^[A-Za-z_]+/)?.[0] || '').toUpperCase();
  if (!READ_ONLY_START.includes(firstWord) || FORBIDDEN.test(clean) || clean.includes(';')) {
    throw new Error('Only a single read-only SELECT / WITH query is allowed here.');
  }
  if (FORBIDDEN_FUNCTIONS.test(clean) || lexed.hasStringTableRef) {
    throw new Error('Reading files, URLs, external databases or secrets is not allowed in read-only queries. Query workspace tables instead.');
  }
}

const READ_ONLY_STATEMENT_TYPES = new Set<number>([StatementType.SELECT, StatementType.EXPLAIN]);

/** DuckDB's own parser must agree: exactly one statement, and it must be a SELECT/EXPLAIN (PIVOT parses as MULTI). */
async function assertReadOnlyParsed(conn: DuckDBConnection, sql: string, rlsActive = false): Promise<void> {
  const extracted = await conn.extractStatements(sql);
  if (extracted.count !== 1) throw new Error('Only a single read-only SELECT / WITH query is allowed here.');
  const prepared = await extracted.prepare(0).catch((err: unknown) => {
    throw err instanceof Error ? err : new Error(String(err));
  });
  try {
    const type = prepared.statementType;
    const isPivot = type === StatementType.MULTI && /^\s*\(?\s*(PIVOT|UNPIVOT)\b/i.test(sql);
    if (!READ_ONLY_STATEMENT_TYPES.has(type) && !isPivot) {
      throw new Error('Only a single read-only SELECT / WITH query is allowed here.');
    }
  } finally {
    try {
      prepared.destroySync?.();
    } catch {
      // ignore
    }
  }
  // Walk DuckDB's own AST (SELECT statements) for file/URL reads the lexer cannot see, e.g. `FROM t, 'x.csv'`.
  let ast: unknown;
  try {
    const r = await conn.runAndReadAll(`SELECT json_serialize_sql(${escapeSqlLiteral(sql)}) AS j`);
    ast = JSON.parse(String(r.getRowObjects()[0]?.j ?? '{}'));
  } catch {
    ast = undefined;
  }
  if (!ast || (ast as { error?: boolean }).error) {
    if (rlsActive) throw new Error('Under row-level security only plain SELECT / WITH queries over workspace tables are allowed.');
    return;
  }
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const o = node as Record<string, unknown>;
    if (o.class === 'FUNCTION' && typeof o.function_name === 'string' && FORBIDDEN_FUNCTIONS.test(`${o.function_name}(`)) {
      throw new Error('Reading files, URLs, external databases or secrets is not allowed in read-only queries. Query workspace tables instead.');
    }
    if (o.type === 'BASE_TABLE' && typeof o.table_name === 'string' && /[./\\:]/.test(o.table_name)) {
      throw new Error('Reading files or URLs directly is not allowed in read-only queries. Query workspace tables instead.');
    }
    if (
      rlsActive &&
      o.type === 'BASE_TABLE' &&
      ((typeof o.catalog_name === 'string' && o.catalog_name !== '') ||
        (typeof o.schema_name === 'string' && o.schema_name !== '' && o.schema_name.toLowerCase() !== 'main'))
    ) {
      throw new Error('Under row-level security, reference workspace tables by name only (no catalog or schema prefix).');
    }
    for (const v of Object.values(o)) visit(v);
  };
  visit(ast);
}

const TRANSFORM_FORBIDDEN = /\b(ATTACH|DETACH|COPY|EXPORT|IMPORT|INSTALL|LOAD|PRAGMA|SET|RESET|CALL|CHECKPOINT|VACUUM|USE|SECRET)\b/i;
const TRANSFORM_STATEMENT_TYPES = new Set<number>([
  StatementType.CREATE,
  StatementType.ALTER,
  StatementType.DROP,
  StatementType.UPDATE,
  StatementType.DELETE,
  StatementType.INSERT,
  StatementType.SELECT
]);

/**
 * Guard for write SQL that does not come from the built-in compilers (custom SQL steps, AI-written transforms):
 * exactly one table-level DDL/DML statement that cannot touch files, URLs, extensions, settings or other databases.
 */
export async function assertSafeTransformSql(workspaceId: string, sql: string): Promise<void> {
  const lexed = maskSqlLiterals(sql);
  if (!lexed) throw new Error('Custom SQL has an unterminated string, identifier or comment.');
  const clean = lexed.masked.trim().replace(/;+\s*$/, '');
  if (clean.includes(';')) throw new Error('Custom SQL must be a single statement.');
  if (TRANSFORM_FORBIDDEN.test(clean)) {
    throw new Error('Custom SQL cannot ATTACH/COPY/EXPORT/INSTALL/LOAD or change settings. Use table-level CREATE/ALTER/UPDATE/DELETE/INSERT statements.');
  }
  if (FORBIDDEN_FUNCTIONS.test(clean) || lexed.hasStringTableRef) {
    throw new Error('Custom SQL cannot read files, URLs, external databases or secrets.');
  }
  await withConnection(workspaceId, async (conn) => {
    const extracted = await conn.extractStatements(sql);
    if (extracted.count !== 1) throw new Error('Custom SQL must be a single statement.');
    // Parse-level type check (prepare can fail for DDL that references objects created by itself; type is enough here)
    let type: number | undefined;
    try {
      const prepared = await extracted.prepare(0);
      type = prepared.statementType;
      prepared.destroySync?.();
    } catch {
      type = undefined;
    }
    if (type !== undefined && !TRANSFORM_STATEMENT_TYPES.has(type)) {
      throw new Error('Custom SQL must be a table-level CREATE / ALTER / DROP / UPDATE / DELETE / INSERT statement.');
    }
  });
}

/** Number of SQL statements DuckDB parses out of `sql` (used to stop statement smuggling in prep expressions). */
export async function countSqlStatements(workspaceId: string, sql: string): Promise<number> {
  return withConnection(workspaceId, async (conn) => (await conn.extractStatements(sql)).count);
}

/** A row-level security restriction: rows of `table` are limited to `values` of `column`. */
export interface RlsViewFilter {
  table: string;
  column: string;
  values: string[];
}

/**
 * Shadow every RLS-restricted table with a TEMP VIEW on this query's own connection. Unqualified and
 * `main.`-qualified references both resolve to the temp view, so no query shape (CTEs, subqueries, joins,
 * quoting) can reach the unfiltered rows; catalog-qualified references are rejected by the AST check.
 */
async function installRlsViews(conn: DuckDBConnection, rls: RlsViewFilter[]): Promise<void> {
  const dbRes = await conn.runAndReadAll('SELECT current_database() AS db');
  const catalog = String(dbRes.getRowObjects()[0]?.db ?? 'memory');
  const tabRes = await conn.runAndReadAll(
    `SELECT table_name FROM information_schema.tables WHERE table_catalog = ${escapeSqlLiteral(catalog)} AND table_schema = 'main'`
  );
  const existing = new Map(tabRes.getRowObjects().map((r) => [String(r.table_name).toLowerCase(), String(r.table_name)]));
  const byTable = new Map<string, Map<string, Set<string>>>();
  for (const f of rls) {
    const real = existing.get(String(f.table || '').toLowerCase());
    if (!real || !f.column) continue;
    const cols = byTable.get(real) || new Map<string, Set<string>>();
    const vals = cols.get(f.column) || new Set<string>();
    for (const v of f.values || []) vals.add(String(v));
    cols.set(f.column, vals);
    byTable.set(real, cols);
  }
  for (const [table, cols] of byTable) {
    const conds = [...cols.entries()].map(([col, vals]) =>
      vals.size === 0 ? 'FALSE' : `CAST(${quoteIdent(col)} AS VARCHAR) IN (${[...vals].map(escapeSqlLiteral).join(', ')})`
    );
    await conn.run(
      `CREATE OR REPLACE TEMP VIEW ${quoteIdent(table)} AS SELECT * FROM ${quoteIdent(catalog)}.main.${quoteIdent(table)} WHERE ${conds.join(' AND ')}`
    );
  }
}

export async function runRawSql(
  workspaceId: string,
  sql: string,
  options?: { allowWrite?: boolean; maxRows?: number; rls?: RlsViewFilter[] }
): Promise<QueryResult> {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (!trimmed) throw new Error('SQL query is empty');

  if (!options?.allowWrite) assertReadOnlySql(trimmed);

  const maxRows = options?.maxRows ?? 100_000;
  return withConnection(workspaceId, async (conn) => {
    const rlsActive = Boolean(options?.rls && options.rls.length > 0);
    if (rlsActive && options?.allowWrite) throw new Error('Row-level security queries are read-only.');
    if (!options?.allowWrite) await assertReadOnlyParsed(conn, trimmed, rlsActive);
    if (rlsActive) await installRlsViews(conn, options!.rls!);
    const started = performance.now();
    // Read-only analytical queries are interrupted after QUERY_TIMEOUT_MS (default 120s) so one runaway
    // AI-generated query cannot pin the engine. Write paths (prep / ingestion) are not time-limited here.
    const timeoutMs = Number(process.env.QUERY_TIMEOUT_MS || 120_000);
    let timedOut = false;
    const timer = !options?.allowWrite && timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      try {
        conn.interrupt();
      } catch {
        // ignore
      }
    }, timeoutMs) : undefined;
    // Stream only what we need — never materialize millions of rows in Node memory.
    let reader: Awaited<ReturnType<typeof conn.streamAndReadUntil>>;
    try {
      reader = await conn.streamAndReadUntil(trimmed, maxRows + 1);
    } catch (err) {
      if (timedOut) throw new Error(`Query timed out after ${Math.round(timeoutMs / 1000)}s and was cancelled. Add filters or aggregate further.`);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const executionMs = Math.round((performance.now() - started) * 10) / 10;

    const colNames = reader.columnNames();
    const colTypes = colNames.map((_, idx) => {
      try {
        return String(reader.columnType(idx));
      } catch {
        return 'VARCHAR';
      }
    });

    const rawRows = reader.getRowObjects();
    const truncated = rawRows.length > maxRows || !reader.done;
    const sliced = rawRows.slice(0, maxRows);
    const rows = sliced.map((r) => {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(r)) out[key] = normalizeValue(r[key]);
      return out;
    });

    return {
      sql: trimmed,
      columns: colNames.map((name, i) => ({ name, type: colTypes[i] })),
      rows,
      rowCount: rows.length,
      totalSourceRows: rows.length,
      executionMs,
      warnings: truncated ? [`Showing the first ${maxRows.toLocaleString()} rows (result is larger).`] : undefined
    };
  });
}

export async function executeStatement(workspaceId: string, sql: string): Promise<void> {
  await withConnection(workspaceId, async (conn) => {
    await conn.run(sql);
  });
  invalidateSchema(workspaceId);
}

export async function listTables(workspaceId: string): Promise<string[]> {
  const res = await runRawSql(
    workspaceId,
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'main' AND table_type IN ('BASE TABLE', 'VIEW') AND NOT suffix(table_name, '_quarantine') AND NOT prefix(table_name, '__wt_') ORDER BY table_name`
  );
  return res.rows.map((r) => String(r.table_name));
}

// ============================================================================
// Column semantics — the #1 source of "incorrect data" was summing columns
// like latitude, longitude, zip prefixes, ids and sequence numbers.
// ============================================================================

const NON_MEASURE_NAME =
  /(^id$|_id$|^id_|^s_?no$|^sn$|^sr_?no$|^serial|_no$|^no$|uuid|guid|_key$|_code$|code_|zip|postal_?code|postcode|prefix|lat$|latitude|^lat_|_lat_|lng|lon$|longitude|^long$|phone|year|month|^day|week|quarter|_num$|(^|_)number$|_number_|limit|grade|tier|band|zone|sequential|sequence|seq$|index|rank|order_item_id|item_id|version|age_group|name_lenght|name_length|description_lenght|description_length|photos_qty)/i;
const MEASURE_HINT =
  /(revenue|sales|amount|price|value|total|cost|profit|margin|qty|quantity|units|freight|payment|spend|income|budget|fee|tax|discount|weight|volume|score|rating|count)/i;
const NUMERIC_TYPE = /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|HUGEINT|BIGINT)/i;

export function isMeasureColumn(name: string, type: string): boolean {
  if (!NUMERIC_TYPE.test(type)) return false;
  if (NON_MEASURE_NAME.test(name)) return false;
  return true;
}

export function measureAggregation(name: string): 'SUM' | 'AVG' {
  return /(score|rating|rate|pct|percent|ratio|^of_|share|avg|average|installments|weight|length|height|width|age)/i.test(name) ? 'AVG' : 'SUM';
}

export function isMoneyColumn(name: string): boolean {
  return /(revenue|sales|amount|price|value|cost|profit|freight|payment|spend|income|budget|fee|tax|gmv|aov)/i.test(name) && !/(pct|percent|ratio|rate|count|qty|quantity|score)/i.test(name);
}

function classifySemanticType(colName: string, duckType: string, distinctCount: number, rowCount: number): ColumnProfile['semanticType'] {
  const upper = duckType.toUpperCase();
  const lowerName = colName.toLowerCase();
  if (upper.includes('BOOL')) return 'boolean';
  if (upper.includes('DATE') || upper.includes('TIME')) return 'date';
  if (/(^id$|_id$|uuid|guid|_key$)/.test(lowerName)) return 'id';
  if (NUMERIC_TYPE.test(upper)) {
    if (/(zip|postal|prefix|_code$|phone)/.test(lowerName)) return 'id';
    // Numeric attributes are categories, not measures: summing speed limits, years or grades is meaningless
    // ("Total Speed Limit"). Low-cardinality numbers with such names are grouped by, never added up.
    if (distinctCount <= 30 && /(limit|class|grade|tier|band|zone|(^|_)year$|(^|_)month$|weekday|(^|_)hour$|rank|(^|_)lat|(^|_)lon)/.test(lowerName)) return 'categorical';
    return 'numeric';
  }
  if (rowCount > 0 && distinctCount >= rowCount * 0.95 && rowCount > 50) return 'id';
  if (distinctCount <= Math.max(60, Math.min(120, rowCount * 0.05))) return 'categorical';
  return 'text';
}

/**
 * Fast profile: COUNT + SUMMARIZE (single pass, approximate distinct) + 300-row sample.
 * Previously each column ran 3 separate full scans, which froze the UI on 700K+ row tables.
 */
export async function profileTable(workspaceId: string, tableName: string): Promise<TableSchema> {
  const qt = quoteIdent(tableName);
  const countRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qt}`);
  const rowCount = Number(countRes.rows[0]?.cnt ?? 0);

  let summary: Record<string, unknown>[] = [];
  try {
    // For massive tables/views (> 2M rows, up to 200M+ rows), run SUMMARIZE on a fast 250K-row sample
    // so profiling completes in < 1-2s instead of scanning 200M rows!
    const summarizeSql =
      rowCount > 2_000_000
        ? `SUMMARIZE (SELECT * FROM ${qt} USING SAMPLE 250000 ROWS)`
        : `SUMMARIZE ${qt}`;
    summary = (await runRawSql(workspaceId, summarizeSql, { maxRows: 1000 })).rows;
  } catch {
    const desc = await runRawSql(workspaceId, `DESCRIBE ${qt}`, { maxRows: 1000 });
    summary = desc.rows.map((r) => ({ column_name: r.column_name, column_type: r.column_type }));
  }

  const sample = (await runRawSql(workspaceId, `SELECT * FROM ${qt} LIMIT 300`, { maxRows: 300 })).rows;

  const columns: ColumnProfile[] = summary.map((s) => {
    const name = String(s.column_name);
    const type = String(s.column_type);
    const nullPct = s.null_percentage !== undefined && s.null_percentage !== null ? Number(String(s.null_percentage).replace('%', '')) : 0;
    const approxUnique = Math.min(rowCount, Number(s.approx_unique ?? 0));
    const nullCount = Math.round((nullPct / 100) * rowCount);
    const values = sample.map((r) => r[name]).filter((v) => v !== null && v !== undefined);
    const distinctSample = Array.from(new Set(values.map((v) => String(v)))).slice(0, 5);
    const isStr = /(VARCHAR|TEXT|STRING)/i.test(type);
    const strVals = isStr ? values.map(String) : [];
    const currencyLike = strVals.filter((v) => /^\s*[-+]?[$€£¥₦R]?\s?[0-9][0-9,]*(\.[0-9]+)?\s?%?\s*$/.test(v) && /[$€£¥₦,%]/.test(v)).length;
    const meanRaw = s.avg !== undefined && s.avg !== null ? Number(s.avg) : null;

    return {
      name,
      type,
      semanticType: classifySemanticType(name, type, approxUnique, rowCount),
      nullCount,
      nullPercent: Math.round(nullPct * 10) / 10,
      distinctCount: approxUnique,
      min: (s.min as string | null) ?? null,
      max: (s.max as string | null) ?? null,
      mean: meanRaw !== null && Number.isFinite(meanRaw) ? Math.round(meanRaw * 100) / 100 : null,
      sampleValues: distinctSample,
      hasDirtyCurrency: isStr && strVals.length > 10 && currencyLike >= strVals.length * 0.6,
      hasDirtyWhitespace: isStr && strVals.some((v) => v !== v.trim()),
      isMeasure: isMeasureColumn(name, type)
    };
  });

  return { name: tableName, rowCount, columns };
}

export async function getAllTableSchemas(workspaceId: string): Promise<TableSchema[]> {
  const version = currentVersion(workspaceId);
  const cached = schemaCache.get(workspaceId);
  if (cached && cached.version === version) return cached.schemas;

  const tables = await listTables(workspaceId);
  const schemas: TableSchema[] = [];
  for (const t of tables) schemas.push(await profileTable(workspaceId, t));
  schemaCache.set(workspaceId, { version, schemas });
  return schemas;
}

export async function getTableSchema(workspaceId: string, table: string): Promise<TableSchema | undefined> {
  return (await getAllTableSchemas(workspaceId)).find((t) => t.name === table);
}

// ============================================================================
// Multi-file ingestion (CSV / Excel / Parquet / JSON) — append or separate
// ============================================================================

export interface IngestFileSpec {
  originalName: string;
  tempPath: string;
}

/** Lightweight zero-dependency XML repeating-element extractor to CSV for DuckDB ingestion */
function parseXmlRecordsToCsv(xmlText: string): string | null {
  const cleaned = xmlText.replace(/<\?xml[\s\S]*?\?>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  // Find repeating record tags that contain child tags
  const tagCounts = new Map<string, number>();
  const openTagRe = /<([a-zA-Z_][\w:.-]*)(?:\s[^>]*)?>/g;
  let m: RegExpExecArray | null;
  while ((m = openTagRe.exec(cleaned)) !== null) {
    tagCounts.set(m[1], (tagCounts.get(m[1]) || 0) + 1);
  }
  const candidates = [...tagCounts.entries()]
    .filter(([, cnt]) => cnt >= 2)
    .sort((a, b) => b[1] - a[1]);

  for (const [recTag] of candidates) {
    const recRe = new RegExp(`<${recTag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${recTag}>`, 'gi');
    const records: Record<string, string>[] = [];
    const colSet = new Set<string>();
    let rm: RegExpExecArray | null;
    while ((rm = recRe.exec(cleaned)) !== null) {
      const inner = rm[1];
      const fieldRe = /<([a-zA-Z_][\w:.-]*)(?:\s[^>]*)?>([^<]*)<\/\1>/g;
      const row: Record<string, string> = {};
      let fm: RegExpExecArray | null;
      let fieldCount = 0;
      while ((fm = fieldRe.exec(inner)) !== null) {
        const k = fm[1].replace(/[^a-zA-Z0-9_]/g, '_');
        row[k] = fm[2].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
        colSet.add(k);
        fieldCount++;
      }
      if (fieldCount >= 2) records.push(row);
      if (records.length >= 100000) break;
    }
    if (records.length >= 2 && colSet.size >= 2) {
      const cols = [...colSet];
      const esc = (s: string) => `"${(s || '').replace(/"/g, '""')}"`;
      return [cols.map(esc).join(','), ...records.map((r) => cols.map((c) => esc(r[c] || '')).join(','))].join('\n');
    }
  }
  return null;
}

/** Detect delimiter for .txt / .dat / .psv / .csv files */
function detectTextDelimiter(sampleText: string): string | null {
  const lines = sampleText.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 12);
  if (lines.length < 2) return null;
  const delims = [',', '\t', '|', ';'];
  let best: { d: string; score: number } | null = null;
  for (const d of delims) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const minC = Math.min(...counts);
    const maxC = Math.max(...counts);
    if (minC >= 1 && maxC - minC <= 2) {
      const score = minC * 10 - (maxC - minC);
      if (!best || score > best.score) best = { d, score };
    }
  }
  return best ? best.d : null;
}

export async function ingestUploadedFiles(
  workspaceId: string,
  files: IngestFileSpec[],
  mode: 'separate' | 'append',
  targetTableName?: string
): Promise<{ tablesCreated: TableSchema[]; mode: string; warnings?: string[] }> {
  const preparedPaths: { path: string; ext: string; name: string; delim?: string }[] = [];
  const tempFiles: string[] = [];
  const createdNames: string[] = [];

  const beforeTables = new Set(await listTables(workspaceId));

  for (const f of files) {
    const ext = path.extname(f.originalName).toLowerCase();
    const baseName = sanitizeTableName(path.basename(f.originalName, ext));

    if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsb' || ext === '.ods' || ext === '.fods') {
      // Patched SheetJS; numbers in full and ISO dates from stored values (see spreadsheetReader.ts).
      const { sheets, totalSheets } = await spreadsheetToCsvSheetsFile(f.tempPath);
      for (const { sheetName, csv: csvText } of sheets) {
        const outCsv = path.join(getUploadsDir(), `${newId('sheet')}.csv`);
        fs.writeFileSync(outCsv, csvText, 'utf-8');
        tempFiles.push(outCsv);
        const label = totalSheets > 1 ? `${path.basename(f.originalName, ext)}_${sheetName}` : path.basename(f.originalName, ext);
        preparedPaths.push({ path: outCsv, ext: '.csv', name: sanitizeTableName(label) });
      }
    } else if (ext === '.xml') {
      const xmlText = fs.readFileSync(f.tempPath, 'utf-8');
      const csvText = parseXmlRecordsToCsv(xmlText);
      if (!csvText) throw new Error(`Could not find repeating tabular XML records in ${f.originalName}`);
      const outCsv = path.join(getUploadsDir(), `${newId('xml')}.csv`);
      fs.writeFileSync(outCsv, csvText, 'utf-8');
      tempFiles.push(outCsv);
      preparedPaths.push({ path: outCsv, ext: '.csv', name: baseName });
    } else if (ext === '.json') {
      // Unwrap common API object wrappers like { data: [...] }, { rows: [...] }, { results: [...] }, { items: [...] }
      try {
        const raw = fs.readFileSync(f.tempPath, 'utf-8').trim();
        if (raw.startsWith('{')) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const arrKey = ['data', 'rows', 'results', 'items', 'records', 'value'].find((k) => Array.isArray(parsed[k]));
          if (arrKey && Array.isArray(parsed[arrKey])) {
            const outJson = path.join(getUploadsDir(), `${newId('unwrap')}.json`);
            fs.writeFileSync(outJson, JSON.stringify(parsed[arrKey]), 'utf-8');
            tempFiles.push(outJson);
            preparedPaths.push({ path: outJson, ext: '.json', name: baseName });
            continue;
          }
        }
      } catch {
        // fall through to native DuckDB read_json_auto
      }
      preparedPaths.push({ path: f.tempPath, ext: '.json', name: baseName });
    } else if (ext === '.sql') {
      // Execute SQL dump (CREATE TABLE / INSERT INTO) cleanly into DuckDB
      const rawSql = fs.readFileSync(f.tempPath, 'utf-8');
      const cleanedSql = rawSql
        .replace(/\/\*![\s\S]*?\*\//g, '') // MySQL conditional comments
        .replace(/^\s*(SET|USE|LOCK TABLES|UNLOCK TABLES|BEGIN|COMMIT|START TRANSACTION|PRAGMA|GO\b)[^;]*;?/gim, '')
        .replace(/`([^`]+)`/g, '"$1"') // MySQL backticks -> standard double quotes
        .replace(/\[([^\]]+)\]/g, '"$1"') // T-SQL brackets -> standard double quotes
        .replace(/\bAUTO_INCREMENT\b/gi, '')
        .replace(/\bUNSIGNED\b/gi, '')
        .replace(/\bENGINE\s*=\s*\w+[^;]*/gi, '')
        .replace(/\bDEFAULT\s+CHARSET\s*=\s*\w+[^;]*/gi, '')
        .replace(/\bCOLLATE\s*=?\s*[\w_]+/gi, '');

      const stmts = cleanedSql
        .split(/;\s*(?:\r?\n|$)/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && /^(CREATE|INSERT|WITH|ALTER|DROP)/i.test(s));

      await withConnection(workspaceId, async (conn) => {
        for (const stmt of stmts) {
          try {
            await conn.run(stmt);
          } catch {
            // Skip dialect-specific non-essential statements (e.g. KEY/INDEX hints)
          }
        }
      });
      invalidateSchema(workspaceId);
      const afterTables = await listTables(workspaceId);
      for (const t of afterTables) {
        if (!beforeTables.has(t)) createdNames.push(t);
      }
    } else if (ext === '.sqlite' || ext === '.sqlite3' || ext === '.db' || ext === '.duckdb') {
      const ep = escapeSqlPath(f.tempPath);
      const alias = sanitizeTableName(`ext_${newId('db')}`);
      await withConnection(workspaceId, async (conn) => {
        const isDuck = ext === '.duckdb';
        if (!isDuck) {
          try {
            await conn.run(`INSTALL sqlite; LOAD sqlite;`);
          } catch {
            // extension may already be installed/loaded
          }
        }
        await conn.run(`ATTACH '${ep}' AS ${quoteIdent(alias)} (${isDuck ? 'READ_ONLY' : 'TYPE SQLITE, READ_ONLY'})`);
        try {
          const tblReader = await conn.runAndReadAll(
            `SELECT table_name FROM information_schema.tables WHERE table_catalog = '${alias}' AND table_schema = 'main' AND table_type = 'BASE TABLE'`
          );
          const extTables = tblReader.getRowObjects().map((r) => String(r.table_name));
          for (const et of extTables) {
            const dest = sanitizeTableName(et);
            await conn.run(`CREATE OR REPLACE TABLE ${quoteIdent(dest)} AS SELECT * FROM ${quoteIdent(alias)}.main.${quoteIdent(et)}`);
            createdNames.push(dest);
          }
        } finally {
          await conn.run(`DETACH ${quoteIdent(alias)}`).catch(() => {});
        }
      });
    } else if (ext === '.txt' || ext === '.dat' || ext === '.psv' || ext === '.log') {
      const sample = fs.readFileSync(f.tempPath, 'utf-8').slice(0, 8192);
      const delim = detectTextDelimiter(sample);
      if (delim) {
        preparedPaths.push({ path: f.tempPath, ext: '.csv', name: baseName, delim });
      } else {
        // Unstructured plain text / log file -> import as line_number + text_line table!
        const lines = fs.readFileSync(f.tempPath, 'utf-8').split(/\r?\n/).filter((l) => l.trim().length > 0);
        const csvLines = ['line_number,content', ...lines.map((l, i) => `${i + 1},"${l.replace(/"/g, '""')}"`)];
        const outCsv = path.join(getUploadsDir(), `${newId('txt')}.csv`);
        fs.writeFileSync(outCsv, csvLines.join('\n'), 'utf-8');
        tempFiles.push(outCsv);
        preparedPaths.push({ path: outCsv, ext: '.csv', name: baseName });
      }
    } else {
      preparedPaths.push({ path: f.tempPath, ext, name: baseName });
    }
  }

  // Ensure unique table names in "separate" mode
  const seen = new Map<string, number>();
  for (const p of preparedPaths) {
    const n = seen.get(p.name) ?? 0;
    seen.set(p.name, n + 1);
    if (n > 0) p.name = `${p.name}_${n + 1}`;
  }

  /**
   * CSV/TSV reader. Accuracy rules:
   * - quote/escape are always the RFC 4180 double quote. DuckDB's sniffer only looks at the first rows; a file whose
   *   first quoted field appears later (e.g. "Kingston upon Hull, City of" on line 62,312) was otherwise read with
   *   no quote character and every such row broke.
   * - 'strict': no row may be skipped. 'full': strict, with types inferred from the whole file (a late "N/A" in a
   *   numeric column no longer fails the load). 'lenient': last resort; bad rows are skipped but recorded in
   *   reject_errors and reported to the user. Rows are never dropped silently.
   */
  type CsvMode = 'strict' | 'full' | 'lenient';
  const readerExpr = (p: { path: string; ext: string; delim?: string }, mode: CsvMode = 'strict'): string => {
    const ep = escapeSqlPath(p.path);
    if (p.ext === '.parquet' || p.ext === '.pq') return `read_parquet('${ep}', union_by_name=true)`;
    if (p.ext === '.json' || p.ext === '.ndjson' || p.ext === '.jsonl') return `read_json_auto('${ep}', ignore_errors=true)`;
    let sampleSize = '-1';
    try {
      if (mode !== 'full' && fs.existsSync(p.path) && fs.statSync(p.path).size > 25 * 1024 * 1024) sampleSize = '20480';
    } catch {
      sampleSize = '20480';
    }
    const delim = p.ext === '.tsv' || p.delim === '\t' ? `delim='\\t', ` : p.delim ? `delim='${p.delim}', ` : '';
    const tolerance = mode === 'lenient' ? 'ignore_errors=true, store_rejects=true' : 'ignore_errors=false';
    return `read_csv('${ep}', ${delim}header=true, quote='"', escape='"', sample_size=${sampleSize}, ${tolerance}, normalize_names=true)`;
  };
  const isCsvLike = (p: { ext: string }) => !['.parquet', '.pq', '.json', '.ndjson', '.jsonl'].includes(p.ext);

  const warnings: string[] = [];
  try {
    if (preparedPaths.length > 0) {
      await withConnection(workspaceId, async (conn) => {
        // Strict first, then strict with whole-file type inference, then lenient with a reported reject count.
        const loadWithFallback = async (label: string, build: (mode: CsvMode) => string, csv: boolean) => {
          const modes: CsvMode[] = csv ? ['strict', 'full', 'lenient'] : ['strict'];
          let lastErr: unknown;
          // Ingestion is a write path — add the same timeout guard used for read queries so a hung
          // SheetJS parse / read_csv load cannot pin the HTTP request forever. Large Excel files
          // need more time than read queries, so the default here is 5 minutes.
          const ingestTimeoutMs = Number(process.env.QUERY_TIMEOUT_MS || 300_000);
          const runWithTimeout = async (sql: string): Promise<void> => {
            if (ingestTimeoutMs <= 0) { await conn.run(sql); return; }
            let timedOut = false;
            const timer = setTimeout(() => {
              timedOut = true;
              try { conn.interrupt(); } catch { /* ignore */ }
            }, ingestTimeoutMs);
            try {
              await conn.run(sql);
            } finally {
              clearTimeout(timer);
            }
            if (timedOut) throw new Error(`Ingestion timed out after ${Math.round(ingestTimeoutMs / 1000)}s and was cancelled.`);
          };
          for (const m of modes) {
            try {
              await runWithTimeout(build(m));
              if (m === 'lenient') {
                let rejected = 0;
                try {
                  const r = await conn.runAndReadAll('SELECT COUNT(*) AS n FROM reject_errors');
                  rejected = Number((r.getRowObjects()[0] as { n?: unknown })?.n ?? 0);
                } catch {
                  rejected = -1;
                }
                warnings.push(
                  rejected > 0
                    ? `${label}: ${rejected.toLocaleString()} malformed row(s) could not be parsed and were skipped. Check the file (unbalanced quotes or a wrong column count) before relying on totals.`
                    : `${label}: the file needed lenient parsing; review row counts before relying on totals.`
                );
              }
              return;
            } catch (err) {
              lastErr = err;
            }
          }
          throw lastErr;
        };
        if (mode === 'append') {
          const tblName = sanitizeTableName(targetTableName || preparedPaths[0].name || 'merged_dataset');
          await loadWithFallback(
            tblName,
            (m) =>
              `CREATE OR REPLACE TABLE ${quoteIdent(tblName)} AS ${preparedPaths
                .map((p) => `SELECT *, '${p.name.replace(/'/g, "''")}' AS _source_file FROM ${readerExpr(p, m)}`)
                .join('\nUNION ALL BY NAME\n')}`,
            preparedPaths.some(isCsvLike)
          );
          createdNames.push(tblName);
        } else {
          for (const p of preparedPaths) {
            const tblName = files.length === 1 && targetTableName ? sanitizeTableName(targetTableName) : p.name;
            await loadWithFallback(tblName, (m) => `CREATE OR REPLACE TABLE ${quoteIdent(tblName)} AS SELECT * FROM ${readerExpr(p, m)}`, isCsvLike(p));
            createdNames.push(tblName);
          }
        }
      });
    }
  } finally {
    for (const t of tempFiles) {
      try {
        fs.unlinkSync(t);
      } catch {
        // ignore
      }
    }
    invalidateSchema(workspaceId);
  }

  const schemas = await getAllTableSchemas(workspaceId);
  return { tablesCreated: schemas.filter((s) => createdNames.includes(s.name)), mode, ...(warnings.length ? { warnings } : {}) };
}

/**
 * Zero-Copy 200M+ Row Local / Partitioned File Attach (Parquet, CSV, TSV, JSON/NDJSON, or globs like D:\data\*.parquet).
 * In "view" mode, DuckDB queries the file(s) directly on disk with 0 extra disk space and 0 load time,
 * using parallel streaming, column pruning, predicate pushdown, and out-of-core disk spilling.
 */
const ATTACHABLE_EXTENSIONS = new Set(['.parquet', '.pq', '.csv', '.tsv', '.txt', '.json', '.ndjson', '.jsonl']);

/** Directories zero-copy attach may read from (`ATTACH_ALLOWED_DIRS`, separated by the OS path delimiter). */
export function getAttachAllowedDirs(): string[] {
  return (process.env.ATTACH_ALLOWED_DIRS || '')
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d));
}

function isInsideDir(child: string, dir: string): boolean {
  const rel = path.relative(dir, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Zero-copy attach reads files straight off the server's disk, so it must never reach app secrets
 * (metadata.json with password hashes and AI keys, .env) or arbitrary OS files.
 * - Only data-file extensions (or globs of them) are accepted; URLs are rejected.
 * - The app's own data directory is always off limits.
 * - With ATTACH_ALLOWED_DIRS set, the path must sit inside one of those directories.
 * - In production (NODE_ENV=production) the feature is disabled unless ATTACH_ALLOWED_DIRS is set.
 */
export function assertAttachPathAllowed(rawPath: string, opts: { anyExtension?: boolean } = {}): void {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawPath)) {
    throw new Error('Only local file paths can be attached here. Use Cloud Connectors for URLs.');
  }
  if (rawPath.includes('\0')) throw new Error('Invalid file path.');
  const globIdx = rawPath.search(/[*?[\]]/);
  if (globIdx !== -1 && /(^|[\\/])\.\.([\\/]|$)/.test(rawPath.slice(globIdx))) {
    throw new Error('Glob patterns cannot contain ".." after a wildcard.');
  }
  const fixedPart = globIdx === -1 ? rawPath : rawPath.slice(0, globIdx);
  const resolved = path.resolve(globIdx === -1 ? rawPath : path.dirname(fixedPart + 'x'));
  const lastSegment = path.basename(rawPath).toLowerCase();
  const ext = path.extname(lastSegment.replace(/[*?[\]]/g, ''));
  if (!opts.anyExtension && !ATTACHABLE_EXTENSIONS.has(ext) && !lastSegment.includes('.parquet')) {
    throw new Error(`Only data files can be attached (${[...ATTACHABLE_EXTENSIONS].join(', ')}).`);
  }
  if (/(^|[\\/])\.env(\.|$)/i.test(rawPath)) throw new Error('This file cannot be attached.');

  const real = (() => {
    try {
      return fs.realpathSync(resolved);
    } catch {
      return resolved;
    }
  })();
  const dataDir = path.resolve(path.dirname(getUploadsDir()));
  if (isInsideDir(real, dataDir) || isInsideDir(resolved, dataDir)) {
    throw new Error('Files inside the WonderTech data directory cannot be attached.');
  }
  const allowed = getAttachAllowedDirs();
  if (allowed.length > 0) {
    if (!allowed.some((d) => isInsideDir(real, d) && isInsideDir(resolved, d))) {
      throw new Error(`This path is outside the directories the administrator allows for attach (ATTACH_ALLOWED_DIRS).`);
    }
  } else if (process.env.NODE_ENV === 'production') {
    throw new Error('Zero-copy local file attach is disabled on this server. An administrator must set ATTACH_ALLOWED_DIRS to enable it.');
  }
}

export async function attachLocalBigDataFile(
  workspaceId: string,
  rawFilePath: string,
  targetTableName?: string,
  mode: 'view' | 'materialize' = 'view'
): Promise<{ table: TableSchema; mode: 'view' | 'materialize'; elapsedMs: number }> {
  const started = performance.now();
  const cleanPath = rawFilePath.trim().replace(/^["']|["']$/g, '');
  if (!cleanPath) throw new Error('File path is required.');

  assertAttachPathAllowed(cleanPath);
  const isGlob = /[*?[\]]/.test(cleanPath);
  if (!isGlob && !fs.existsSync(cleanPath)) {
    throw new Error(`File not found at path: ${cleanPath}`);
  }
  if (isGlob) {
    const baseDir = path.dirname(cleanPath.split(/[*?[\]]/)[0]);
    if (!baseDir || !fs.existsSync(baseDir)) {
      throw new Error(`Directory not found for glob pattern: ${cleanPath}`);
    }
  }

  const ext = path.extname(cleanPath).toLowerCase();
  const ep = escapeSqlPath(cleanPath);
  let readerSql = '';
  if (ext === '.parquet' || ext === '.pq' || cleanPath.toLowerCase().includes('.parquet')) {
    readerSql = `read_parquet('${ep}', union_by_name=true)`;
  } else if (ext === '.json' || ext === '.ndjson' || ext === '.jsonl') {
    readerSql = `read_json_auto('${ep}', ignore_errors=true)`;
  } else if (ext === '.tsv') {
    readerSql = `read_csv('${ep}', delim='\t', header=true, quote='"', escape='"', sample_size=20480, ignore_errors=true, normalize_names=true)`;
  } else {
    // Standard quoting always: the sniffer samples only the first rows, so a quoted field later in the file broke rows.
    readerSql = `read_csv('${ep}', header=true, quote='"', escape='"', sample_size=20480, ignore_errors=true, normalize_names=true)`;
  }

  const defaultBase = path.basename(cleanPath, ext).replace(/[*?[\]]+/g, '') || 'big_dataset';
  const tblName = sanitizeTableName(targetTableName || defaultBase);
  const qt = quoteIdent(tblName);

  await withConnection(workspaceId, async (conn) => {
    if (mode === 'view') {
      await conn.run(`DROP TABLE IF EXISTS ${qt}`).catch(() => undefined);
      await conn.run(`CREATE OR REPLACE VIEW ${qt} AS SELECT * FROM ${readerSql}`);
    } else {
      await conn.run(`DROP VIEW IF EXISTS ${qt}`).catch(() => undefined);
      await conn.run(`CREATE OR REPLACE TABLE ${qt} AS SELECT * FROM ${readerSql}`);
    }
  });

  invalidateSchema(workspaceId);
  const table = await profileTable(workspaceId, tblName);
  return { table, mode, elapsedMs: Math.round(performance.now() - started) };
}

// ============================================================================
// Data quality audit (cached)
// ============================================================================

export async function generateCleaningSuggestions(workspaceId: string): Promise<CleaningSuggestion[]> {
  const version = currentVersion(workspaceId);
  const cached = cleaningCache.get(workspaceId);
  if (cached && cached.version === version) return cached.items;

  const schemas = await getAllTableSchemas(workspaceId);
  const suggestions: CleaningSuggestion[] = [];

  for (const table of schemas) {
    const qt = quoteIdent(table.name);
    if (table.rowCount > 0 && table.rowCount <= 5_000_000) {
      try {
        const dupRes = await runRawSql(
          workspaceId,
          `SELECT ${table.rowCount} - (SELECT COUNT(*) FROM (SELECT DISTINCT * FROM ${qt})) AS dup_cnt`
        );
        const dupCnt = Number(dupRes.rows[0]?.dup_cnt ?? 0);
        if (dupCnt > 0) {
          suggestions.push({
            id: newId('clean'),
            tableName: table.name,
            issue: `${dupCnt.toLocaleString()} exact duplicate rows (${Math.round((dupCnt / table.rowCount) * 1000) / 10}% of table)`,
            severity: dupCnt / table.rowCount > 0.05 ? 'high' : 'medium',
            actionDescription: `Remove exact duplicate rows from ${table.name}`,
            sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT DISTINCT * FROM ${qt}`,
            approved: true
          });
        }
      } catch {
        // ignore
      }
    }

    for (const col of table.columns) {
      const qc = quoteIdent(col.name);
      if (col.hasDirtyCurrency) {
        suggestions.push({
          id: newId('clean'),
          tableName: table.name,
          columnName: col.name,
          issue: `"${col.name}" stores numbers as text with currency/percent symbols`,
          severity: 'high',
          actionDescription: `Strip symbols and convert "${col.name}" to a number`,
          sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (TRY_CAST(regexp_replace(CAST(${qc} AS VARCHAR), '[^0-9.\\-]', '', 'g') AS DOUBLE) AS ${qc}) FROM ${qt}`,
          approved: true
        });
      }
      if (col.hasDirtyWhitespace) {
        suggestions.push({
          id: newId('clean'),
          tableName: table.name,
          columnName: col.name,
          issue: `Leading/trailing spaces in "${col.name}" (breaks grouping & joins)`,
          severity: 'medium',
          actionDescription: `Trim spaces in "${col.name}"`,
          sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (TRIM(CAST(${qc} AS VARCHAR)) AS ${qc}) FROM ${qt}`,
          approved: true
        });
      }
      if (col.nullPercent === 100 && table.rowCount > 0) {
        suggestions.push({
          id: newId('clean'),
          tableName: table.name,
          columnName: col.name,
          issue: `Column "${col.name}" is 100% empty (all NULL)`,
          severity: 'medium',
          actionDescription: `Drop completely empty column "${col.name}"`,
          sql: `ALTER TABLE ${qt} DROP COLUMN ${qc}`,
          approved: false
        });
        continue;
      }

      // Detect messy column names (spaces, punctuation, uppercase) -> suggest clean snake_case rename
      const cleanName = col.name
        .trim()
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .toLowerCase();
      if (cleanName && cleanName !== col.name && !table.columns.some((other) => other.name === cleanName)) {
        suggestions.push({
          id: newId('clean'),
          tableName: table.name,
          columnName: col.name,
          issue: `Column "${col.name}" has spaces/symbols/uppercase`,
          severity: 'low',
          actionDescription: `Rename "${col.name}" to clean snake_case "${cleanName}"`,
          sql: `ALTER TABLE ${qt} RENAME COLUMN ${qc} TO ${quoteIdent(cleanName)}`,
          approved: false
        });
      }

      // Detect date strings stored as VARCHAR
      if (/VARCHAR/i.test(col.type) && col.sampleValues.length > 0) {
        const dateLike = col.sampleValues.filter((v) =>
          typeof v === 'string' && /^(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(v.trim())
        );
        if (dateLike.length >= Math.max(1, Math.ceil(col.sampleValues.length * 0.6))) {
          suggestions.push({
            id: newId('clean'),
            tableName: table.name,
            columnName: col.name,
            issue: `"${col.name}" stores dates as text (VARCHAR)`,
            severity: 'medium',
            actionDescription: `Convert "${col.name}" to proper DATE type`,
            sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (TRY_CAST(${qc} AS DATE) AS ${qc}) FROM ${qt}`,
            approved: true
          });
        }
      }

      // Detect placeholder missing strings ('', 'N/A', 'NA', 'null', '-', 'None') in VARCHAR columns
      if (/VARCHAR/i.test(col.type) && table.rowCount > 0 && table.rowCount <= 1_000_000) {
        try {
          const phRes = await runRawSql(
            workspaceId,
            `SELECT COUNT(*) AS cnt FROM ${qt} WHERE LOWER(TRIM(COALESCE(CAST(${qc} AS VARCHAR), ''))) IN ('', 'n/a', 'na', 'null', 'none', '-', '--') AND ${qc} IS NOT NULL`
          );
          const phCnt = Number(phRes.rows[0]?.cnt ?? 0);
          if (phCnt > 0) {
            suggestions.push({
              id: newId('clean'),
              tableName: table.name,
              columnName: col.name,
              issue: `${phCnt.toLocaleString()} placeholder/blank strings ('', 'N/A', 'null', '-') in "${col.name}"`,
              severity: phCnt / table.rowCount > 0.05 ? 'high' : 'medium',
              actionDescription: `Standardize blank/placeholder values in "${col.name}" to 'Unknown'`,
              sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (CASE WHEN LOWER(TRIM(COALESCE(CAST(${qc} AS VARCHAR), ''))) IN ('', 'n/a', 'na', 'null', 'none', '-', '--') THEN 'Unknown' ELSE ${qc} END AS ${qc}) FROM ${qt}`,
              approved: true
            });
          }
        } catch {
          // ignore
        }
      }

      // Detect any NULL values (> 0% and < 100%)
      if (col.nullPercent > 0 && col.nullPercent < 100) {
        if (/VARCHAR/i.test(col.type)) {
          suggestions.push({
            id: newId('clean'),
            tableName: table.name,
            columnName: col.name,
            issue: `${col.nullPercent}% missing (NULL) values in "${col.name}"`,
            severity: col.nullPercent > 15 ? 'high' : 'low',
            actionDescription: `Fill NULL values in "${col.name}" with 'Unknown'`,
            sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (COALESCE(${qc}, 'Unknown') AS ${qc}) FROM ${qt}`,
            approved: false
          });
        } else if (col.isMeasure) {
          suggestions.push({
            id: newId('clean'),
            tableName: table.name,
            columnName: col.name,
            issue: `${col.nullPercent}% missing (NULL) numeric values in "${col.name}"`,
            severity: col.nullPercent > 15 ? 'medium' : 'low',
            actionDescription: `Fill NULL numeric values in "${col.name}" with 0`,
            sql: `CREATE OR REPLACE TABLE ${qt} AS SELECT * REPLACE (COALESCE(${qc}, 0) AS ${qc}) FROM ${qt}`,
            approved: false
          });
        }
      }
    }
  }

  cleaningCache.set(workspaceId, { version, items: suggestions });
  return suggestions;
}

// ============================================================================
// Relationship detection & validation
//  Rules (same as Power BI's model):
//   - The "to" (dimension) side MUST be a unique key, otherwise the join
//     duplicates rows and inflates totals (e.g. order_items -> payments).
//   - Both sides unique => one-to-one, oriented towards the table whose name
//     matches the key (orders.customer_id -> customers.customer_id).
//   - Each foreign key column links to ONE best target table.
// ============================================================================

interface KeyStats {
  rows: number;
  nonNull: number;
  distinct: number;
}

async function keyStats(workspaceId: string, table: string, column: string, cache: Map<string, KeyStats>): Promise<KeyStats> {
  const k = `${table}.${column}`;
  const hit = cache.get(k);
  if (hit) return hit;
  const r = await runRawSql(
    workspaceId,
    `SELECT COUNT(*) AS n, COUNT(${quoteIdent(column)}) AS nn, COUNT(DISTINCT ${quoteIdent(column)}) AS d FROM ${quoteIdent(table)}`
  );
  const stats = { rows: Number(r.rows[0]?.n ?? 0), nonNull: Number(r.rows[0]?.nn ?? 0), distinct: Number(r.rows[0]?.d ?? 0) };
  cache.set(k, stats);
  return stats;
}

const isUnique = (s: KeyStats) => s.nonNull > 0 && s.distinct === s.nonNull;

function keyStem(col: string): string {
  return col.toLowerCase().replace(/(_id|_key|_code|id)$/, '').replace(/_+$/, '');
}

function tableMatchesStem(table: string, stem: string): boolean {
  if (!stem) return false;
  const t = table.toLowerCase();
  const tokens = t.split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.some((tok) => tok === stem || tok === `${stem}s` || tok === `${stem}es` || tok === stem.replace(/y$/, 'ies'));
}

async function overlapPercent(workspaceId: string, fromT: string, fromC: string, toT: string, toC: string): Promise<number> {
  const r = await runRawSql(
    workspaceId,
    `WITH f AS (SELECT DISTINCT CAST(${quoteIdent(fromC)} AS VARCHAR) AS k FROM ${quoteIdent(fromT)} WHERE ${quoteIdent(fromC)} IS NOT NULL),
          d AS (SELECT DISTINCT CAST(${quoteIdent(toC)} AS VARCHAR) AS k FROM ${quoteIdent(toT)} WHERE ${quoteIdent(toC)} IS NOT NULL)
     SELECT (SELECT COUNT(*) FROM f) AS total, (SELECT COUNT(*) FROM f JOIN d USING (k)) AS matched`
  );
  const total = Number(r.rows[0]?.total ?? 0);
  const matched = Number(r.rows[0]?.matched ?? 0);
  return total > 0 ? Math.round((matched / total) * 1000) / 10 : 0;
}

export async function validateRelationship(
  workspaceId: string,
  rel: TableRelationship,
  cache = new Map<string, KeyStats>()
): Promise<TableRelationship> {
  try {
    const toS = await keyStats(workspaceId, rel.toTable, rel.toColumn, cache);
    const fromS = await keyStats(workspaceId, rel.fromTable, rel.fromColumn, cache);
    if (!isUnique(toS)) {
      const dupFactor = toS.distinct > 0 ? Math.round((toS.nonNull / toS.distinct) * 100) / 100 : 0;
      return {
        ...rel,
        valid: false,
        cardinality: 'many-to-many',
        warning: `${rel.toTable}.${rel.toColumn} is not unique (${toS.nonNull.toLocaleString()} rows, ${toS.distinct.toLocaleString()} distinct). Joining will duplicate rows ~${dupFactor}x and inflate totals.`
      };
    }
    return { ...rel, valid: true, warning: undefined, cardinality: isUnique(fromS) ? 'one-to-one' : 'many-to-one' };
  } catch (err) {
    return { ...rel, valid: false, warning: `Column not found: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Re-validate a list of relationships against live DuckDB data and drop redundant
 * duplicates (same pair of columns in either direction). Invalid (fan-out) joins are
 * kept for display but flagged `valid: false` so the query engine never uses them.
 */
export async function validateRelationships(workspaceId: string, rels: TableRelationship[]): Promise<TableRelationship[]> {
  const cache = new Map<string, KeyStats>();
  const tables = new Set(await listTables(workspaceId));
  const out: TableRelationship[] = [];
  const seenPairs = new Set<string>();
  for (const rel of rels) {
    if (!tables.has(rel.fromTable) || !tables.has(rel.toTable)) continue; // table was dropped
    const a = `${rel.fromTable}.${rel.fromColumn}`;
    const b = `${rel.toTable}.${rel.toColumn}`;
    const pair = [a, b].sort().join('|');
    if (seenPairs.has(pair)) continue;
    let v = await validateRelationship(workspaceId, rel, cache);
    if (!v.valid) {
      // Try the reverse direction: legacy metadata sometimes pointed fact -> dim backwards.
      const reversed: TableRelationship = {
        ...rel,
        fromTable: rel.toTable,
        fromColumn: rel.toColumn,
        toTable: rel.fromTable,
        toColumn: rel.fromColumn
      };
      const rv = await validateRelationship(workspaceId, reversed, cache);
      if (rv.valid) v = rv;
    }
    seenPairs.add(pair);
    out.push(v);
  }
  return out;
}

/** Usable for joins: active and not flagged as a fan-out (many-to-many) relationship. */
export function isUsableRelationship(r: TableRelationship): boolean {
  return r.active && r.valid !== false && r.cardinality !== 'many-to-many';
}

/**
 * Score a table as the primary transactional fact table: real business measures,
 * dates and foreign keys matter — raw row count alone does NOT (a 1M-row geolocation
 * lookup table must never be mistaken for the sales fact table).
 */
export function scoreFactTable(t: TableSchema): number {
  const measures = t.columns.filter((c) => c.isMeasure ?? isMeasureColumn(c.name, c.type));
  const moneyMeasures = measures.filter((c) => isMoneyColumn(c.name));
  const dates = t.columns.filter((c) => c.semanticType === 'date');
  const fks = t.columns.filter((c) => /(_id|_key)$/i.test(c.name));
  return moneyMeasures.length * 5 + measures.length * 2 + Math.min(dates.length, 2) + Math.min(fks.length, 4) * 1.5 + Math.log10(Math.max(1, t.rowCount)) * 0.25;
}

export function pickFactTable(schemas: TableSchema[]): TableSchema | undefined {
  return [...schemas].sort((a, b) => scoreFactTable(b) - scoreFactTable(a))[0];
}

export async function autoDetectRelationships(workspaceId: string): Promise<TableRelationship[]> {
  const schemas = await getAllTableSchemas(workspaceId);
  const cache = new Map<string, KeyStats>();
  // Row numbers / surrogate keys (row_key 1..n added to every table) are unique in every table and
  // overlap by accident; joining on them pairs unrelated rows and breaks totals and filters.
  const isRowIndex = (n: string) => /^(row_?(key|id|num|number|no|index)|rownum|row|idx|index|surrogate_key|sk|_?wt_.*)$/i.test(n);
  const isKeyName = (n: string) => /(_id|_key|_code|_no|_number|id)$/i.test(n) && !/(zip|prefix)/i.test(n) && !isRowIndex(n);

  // Natural keys: a text column with the same name in several tables (e.g. parliament_constituency,
  // country_code, sku) also links tables when one side is unique and values overlap almost fully.
  const nameCount = new Map<string, number>();
  for (const t of schemas) for (const c of t.columns) nameCount.set(c.name.toLowerCase(), (nameCount.get(c.name.toLowerCase()) || 0) + 1);
  const isNaturalKey = (c: TableSchema['columns'][number]) =>
    (nameCount.get(c.name.toLowerCase()) || 0) >= 2 &&
    !(c.isMeasure ?? isMeasureColumn(c.name, c.type)) &&
    (c.semanticType === 'text' || c.semanticType === 'categorical' || c.semanticType === 'id') &&
    c.distinctCount >= 10 &&
    !isRowIndex(c.name) &&
    !/^(name|title|description|status|type|category|notes?|comment|label|value)$/i.test(c.name);
  const naturalNames = new Set<string>();

  // Group key-like columns by exact (lower-cased) name across tables
  const byName = new Map<string, { table: string; column: string; rows: number }[]>();
  for (const t of schemas) {
    for (const c of t.columns) {
      if (c.semanticType === 'date') continue;
      if (!isKeyName(c.name)) {
        if (!isNaturalKey(c)) continue;
        naturalNames.add(c.name.toLowerCase());
      }
      const k = c.name.toLowerCase();
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k)!.push({ table: t.name, column: c.name, rows: t.rowCount });
    }
  }
  // Also support "id" in a table named after the stem (customers.id <- orders.customer_id)
  for (const t of schemas) {
    const idCol = t.columns.find((c) => c.name.toLowerCase() === 'id');
    if (!idCol) continue;
    for (const [name, list] of byName) {
      if (tableMatchesStem(t.name, keyStem(name)) && !list.some((x) => x.table === t.name)) {
        list.push({ table: t.name, column: idCol.name, rows: t.rowCount });
      }
    }
  }

  const detected: TableRelationship[] = [];
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    const stem = keyStem(name);

    // Candidate dimension tables: unique key on that column
    const uniques: typeof list = [];
    for (const item of list) {
      if (isUnique(await keyStats(workspaceId, item.table, item.column, cache))) uniques.push(item);
    }
    if (uniques.length === 0) continue; // many-to-many only -> never auto-join

    // Pick ONE dimension: the table named after the key (orders for order_id), else the smallest unique table
    const named = uniques.filter((u) => tableMatchesStem(u.table, stem));
    const dim = (named.length ? named : uniques).sort((a, b) => a.rows - b.rows)[0];

    for (const item of list) {
      if (item.table === dim.table) continue;
      const fromStats = await keyStats(workspaceId, item.table, item.column, cache);
      // If both unique and the other table is ALSO named after the key, skip ambiguous pair
      const overlap = await overlapPercent(workspaceId, item.table, item.column, dim.table, dim.column);
      if (overlap < (naturalNames.has(name) ? 90 : 50)) continue;
      detected.push({
        id: newId('rel'),
        workspaceId,
        fromTable: item.table,
        fromColumn: item.column,
        toTable: dim.table,
        toColumn: dim.column,
        cardinality: isUnique(fromStats) ? 'one-to-one' : 'many-to-one',
        joinType: 'LEFT',
        overlapPercent: overlap,
        isAutoDetected: true,
        active: true,
        valid: true
      });
    }
  }
  return detected;
}

// ============================================================================
// Demo dataset
// ============================================================================

async function ensureDemoDataset(conn: DuckDBConnection): Promise<void> {
  const check = await conn.runAndReadAll(
    `SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = 'main' AND table_name = 'orders'`
  );
  if (Number(check.getRowObjects()[0]?.cnt ?? 0) > 0) return;

  await conn.run(`
    CREATE TABLE customers AS
    SELECT
      'CUST-' || LPAD(CAST(i AS VARCHAR), 4, '0') AS customer_id,
      'Account ' || i || ' ' || CASE i % 5 WHEN 0 THEN 'Corp' WHEN 1 THEN 'Holdings' WHEN 2 THEN 'Retail' WHEN 3 THEN 'Logistics' ELSE 'Systems' END AS customer_name,
      CASE i % 4 WHEN 0 THEN 'North America' WHEN 1 THEN 'Europe' WHEN 2 THEN 'Asia Pacific' ELSE 'Latin America' END AS region,
      CASE i % 3 WHEN 0 THEN 'Enterprise' WHEN 1 THEN 'Mid-Market' ELSE 'Consumer' END AS segment,
      DATE '2022-01-01' + CAST((i * 3) % 700 AS INTEGER) AS signup_date
    FROM generate_series(1, 300) AS t(i)
  `);

  await conn.run(`
    CREATE TABLE products AS
    SELECT * FROM (VALUES
      ('PROD-01', 'Cloud Analytics Suite', 'Technology', 'Software', 420.0, 120.0),
      ('PROD-02', 'Enterprise Firewall X9', 'Technology', 'Hardware', 890.0, 480.0),
      ('PROD-03', 'UltraWide 4K Monitor', 'Technology', 'Hardware', 640.0, 390.0),
      ('PROD-04', 'AI Edge Workstation', 'Technology', 'Hardware', 1450.0, 880.0),
      ('PROD-05', 'Smart Conferencing Hub', 'Technology', 'Accessories', 310.0, 160.0),
      ('PROD-06', 'Data Security Shield', 'Technology', 'Software', 560.0, 145.0),
      ('PROD-07', 'Ergonomic Exec Chair', 'Furniture', 'Seating', 520.0, 340.0),
      ('PROD-08', 'Standing Motorized Desk', 'Furniture', 'Desks', 780.0, 520.0),
      ('PROD-09', 'Acoustic Pod Booth', 'Furniture', 'Workspaces', 2200.0, 1540.0),
      ('PROD-10', 'Modular Storage Unit', 'Furniture', 'Storage', 390.0, 260.0),
      ('PROD-11', 'Executive Oak Table', 'Furniture', 'Desks', 1150.0, 790.0),
      ('PROD-12', 'Managed Onboarding Pack', 'Services', 'Consulting', 950.0, 310.0),
      ('PROD-13', '24/7 Priority Support', 'Services', 'Support', 680.0, 190.0),
      ('PROD-14', 'Cloud Migration Sprint', 'Services', 'Consulting', 1800.0, 620.0),
      ('PROD-15', 'Data Governance Audit', 'Services', 'Consulting', 1300.0, 420.0),
      ('PROD-16', 'Executive Training Lab', 'Services', 'Training', 740.0, 220.0),
      ('PROD-17', 'Laser Printer Pro', 'Office Supplies', 'Equipment', 340.0, 210.0),
      ('PROD-18', 'Premium Paper Bulk', 'Office Supplies', 'Consumables', 85.0, 48.0),
      ('PROD-19', 'Smart Whiteboard Kit', 'Office Supplies', 'Equipment', 490.0, 295.0),
      ('PROD-20', 'Executive Stationery Box', 'Office Supplies', 'Consumables', 110.0, 55.0)
    ) AS p(product_id, product_name, category, sub_category, unit_price, unit_cost)
  `);

  await conn.run(`
    CREATE TABLE orders AS
    WITH raw AS (
      SELECT
        'ORD-' || LPAD(CAST(i AS VARCHAR), 6, '0') AS order_id,
        DATE '2024-01-01' + CAST((i * 17 + (i % 29) * 3) % 730 AS INTEGER) AS order_date,
        'CUST-' || LPAD(CAST(1 + (i * 13 + (i % 7)) % 300 AS VARCHAR), 4, '0') AS customer_id,
        'PROD-' || LPAD(CAST(1 + (i * 7 + (i % 5)) % 20 AS VARCHAR), 2, '0') AS product_id,
        CASE i % 4 WHEN 0 THEN 'Direct Web' WHEN 1 THEN 'Enterprise Sales' WHEN 2 THEN 'Partner Channel' ELSE 'Marketplace' END AS channel,
        1 + (i % 6) AS quantity,
        CASE WHEN (i % 20) IN (6, 7, 8, 9, 10) AND (i % 3 = 0) THEN 0.22 WHEN i % 7 = 0 THEN 0.15 WHEN i % 5 = 0 THEN 0.08 ELSE 0.03 END AS discount_rate
      FROM generate_series(1, 5000) AS t(i)
    ), priced AS (
      SELECT r.*, p.unit_price, p.unit_cost,
        r.quantity * p.unit_price * (1.0 - r.discount_rate) *
        (CASE WHEN EXTRACT(YEAR FROM r.order_date) = 2025 THEN 1.18 ELSE 1.0 END) *
        (CASE WHEN EXTRACT(MONTH FROM r.order_date) IN (11, 12) THEN 1.38 WHEN EXTRACT(MONTH FROM r.order_date) = 8 THEN 0.86 ELSE 1.0 END) AS gross
      FROM raw r JOIN products p ON r.product_id = p.product_id
    )
    SELECT order_id, order_date, customer_id, product_id, channel, quantity, discount_rate,
      ROUND(gross, 2) AS revenue,
      ROUND(quantity * unit_cost, 2) AS cost,
      ROUND(gross - quantity * unit_cost, 2) AS profit
    FROM priced
  `);

  await conn.run(`
    CREATE TABLE monthly_targets AS
    SELECT strftime(o.order_date, '%Y-%m') || '|' || c.region AS target_key, strftime(o.order_date, '%Y-%m') AS month, c.region, ROUND(SUM(o.revenue) * 0.96, 2) AS target_revenue
    FROM orders o JOIN customers c ON o.customer_id = c.customer_id
    GROUP BY 2, 3 ORDER BY 2, 3
  `);
}
