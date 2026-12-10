/**
 * Exact offline filtering for exported dashboards: the export embeds the dashboard's tables (Parquet) and the
 * DuckDB-WASM engine, and every filtered card runs its real SQL through the same filter rewrite as the live app
 * (@wondertech/shared applyDashboardFiltersToSql). Numbers offline are therefore identical to the app, for any
 * slicer, any combination of slicers, and every KPI / chart / table.
 */
import * as duckdb from '@duckdb/duckdb-wasm';
import { applyDashboardFiltersToSql, quoteSqlIdent, type FilterRelationship, type FilterSchema, type SqlDashboardFilter } from '@wondertech/shared';

export interface OfflineSqlData {
  tables: { name: string; parquet: string; rowCount: number }[];
  schemas: FilterSchema[];
  relationships: FilterRelationship[];
}

type Row = Record<string, unknown>;

const b64ToBytes = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Engine blocks are embedded once per file as gzip+base64 <script type="application/octet-stream"> tags. */
function embeddedBlock(id: string): string | null {
  return document.getElementById(id)?.textContent?.trim() || null;
}

export function offlineSqlAvailable(data?: OfflineSqlData): boolean {
  return Boolean(!engineFailed && data && data.tables.length > 0 && embeddedBlock('wt-sql-wasm') && embeddedBlock('wt-sql-worker') && typeof DecompressionStream !== 'undefined' && typeof WebAssembly !== 'undefined');
}

let dbPromise: Promise<duckdb.AsyncDuckDBConnection> | null = null;
let engineFailed = false;

/**
 * Runs inside the DuckDB worker before its own code. A report opened from disk (file://) has an opaque origin, where
 * the worker cannot fetch() a blob: URL (Chrome blocks "blob:null/..."), so the engine never started and no filter
 * applied. Instead the page posts the WebAssembly bytes to the worker first, and the worker's fetch() for the engine
 * URL is answered from memory: nothing is fetched, on any origin.
 */
const EMBEDDED_WASM_URL = 'https://wondertech.invalid/duckdb-eh.wasm';
const WORKER_PRELUDE = `(function () {
  var bytes = null, waiting = [];
  self.addEventListener('message', function (ev) {
    if (ev.data && ev.data.__wtWasm) {
      bytes = ev.data.__wtWasm;
      waiting.splice(0).forEach(function (f) { f(); });
      ev.stopImmediatePropagation();
    }
  });
  var realFetch = self.fetch.bind(self);
  self.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url === ${JSON.stringify(EMBEDDED_WASM_URL)}) {
      return new Promise(function (resolve) {
        var go = function () {
          resolve(new Response(bytes, { headers: { 'content-type': 'application/wasm', 'content-length': String(bytes.byteLength) } }));
        };
        bytes ? go() : waiting.push(go);
      });
    }
    return realFetch(input, init);
  };
})();
`;

/** The engine must start within this time, otherwise filters fall back instead of waiting forever. */
const ENGINE_START_TIMEOUT_MS = 20000;

async function openDb(data: OfflineSqlData): Promise<duckdb.AsyncDuckDBConnection> {
  const [wasm, workerJs] = await Promise.all([gunzip(b64ToBytes(embeddedBlock('wt-sql-wasm')!)), gunzip(b64ToBytes(embeddedBlock('wt-sql-worker')!))]);
  const workerUrl = URL.createObjectURL(new Blob([WORKER_PRELUDE, workerJs as BlobPart], { type: 'text/javascript' }));
  const worker = new Worker(workerUrl);
  // First message: the engine bytes (transferred, not copied), consumed by the prelude above.
  worker.postMessage({ __wtWasm: wasm.buffer }, [wasm.buffer]);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(EMBEDDED_WASM_URL);
  const conn = await db.connect();
  for (const t of data.tables) {
    const file = `t_${data.tables.indexOf(t)}.parquet`;
    await db.registerFileBuffer(file, b64ToBytes(t.parquet));
    await conn.query(`CREATE TABLE ${quoteSqlIdent(t.name)} AS SELECT * FROM read_parquet('${file}')`);
  }
  return conn;
}

/** Starts loading the engine in the background (the first filter click then responds immediately). */
export function warmOfflineSql(data?: OfflineSqlData): void {
  if (!data || !offlineSqlAvailable(data) || dbPromise) return;
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('The offline query engine did not start in time.')), ENGINE_START_TIMEOUT_MS));
  dbPromise = Promise.race([openDb(data), timeout]);
  dbPromise.catch((err) => {
    // Never retry a failed start (each try decodes ~45 MB); filters use the pre-computed fallback instead.
    engineFailed = true;
    dbPromise = null;
    console.warn('[offline report] query engine unavailable:', err);
  });
}

/**
 * Values are cast the way the live API serialises them (apps/api/src/duckdb.ts normalizeValue): dates and other
 * non-numeric types as DuckDB's text form, integers and decimals as numbers (decimals rounded to 6 places).
 */
function castExpr(col: string, type: string): string {
  const q = quoteSqlIdent(col);
  const t = type.toUpperCase();
  if (t === 'BOOLEAN') return q;
  if (/^(TINYINT|SMALLINT|INTEGER|BIGINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|HUGEINT|UHUGEINT|FLOAT|DOUBLE)$/.test(t)) return `${q}::DOUBLE AS ${q}`;
  if (t.startsWith('DECIMAL')) return `ROUND(${q}::DOUBLE, 6) AS ${q}`;
  if (t === 'VARCHAR') return q;
  return `CAST(${q} AS VARCHAR) AS ${q}`;
}

export async function runOfflineSql(
  data: OfflineSqlData,
  sql: string,
  filters: SqlDashboardFilter[],
  outputColumns: string[]
): Promise<{ rows: Row[]; columns: { name: string; type: string }[] }> {
  if (!dbPromise) warmOfflineSql(data);
  if (!dbPromise) throw new Error('The offline query engine is not available in this browser.');
  const conn = await dbPromise;
  const finalSql = applyDashboardFiltersToSql(sql, filters, outputColumns, data.schemas, data.relationships);
  const described = await conn.query(`DESCRIBE ${finalSql}`);
  const cols = described.toArray().map((r) => {
    const o = r.toJSON() as { column_name: string; column_type: string };
    return { name: String(o.column_name), type: String(o.column_type) };
  });
  const res = await conn.query(`SELECT ${cols.map((c) => castExpr(c.name, c.type)).join(', ')} FROM (${finalSql}) AS _wt_offline LIMIT 5000`);
  const rows = res.toArray().map((r) => {
    const o = r.toJSON() as Row;
    const out: Row = {};
    for (const c of cols) {
      const v = o[c.name];
      out[c.name] = typeof v === 'bigint' ? Number(v) : typeof v === 'number' && !Number.isFinite(v) ? null : v ?? null;
    }
    return out;
  });
  return { rows, columns: cols };
}
