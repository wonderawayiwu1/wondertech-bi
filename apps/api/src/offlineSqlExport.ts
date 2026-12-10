/**
 * Embeds what an offline HTML export needs to filter EXACTLY like the live app: the dashboard's tables as Parquet
 * (plus related tables a slicer may filter through), their schemas and relationships, and the DuckDB-WASM engine.
 * The browser side is apps/web/src/offline/offlineSql.ts.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import type { Dashboard, TableRelationship } from '@wondertech/shared';
import { executeStatement, getAllTableSchemas, isUsableRelationship, quoteIdent } from './duckdb.js';
import { store } from './store.js';

/** Largest embedded data (Parquet bytes, before base64) — beyond this the export keeps pre-computed slices. */
const MAX_EMBEDDED_BYTES = 80 * 1024 * 1024;

export interface OfflineSqlDataPayload {
  tables: { name: string; parquet: string; rowCount: number }[];
  schemas: { name: string; columns: { name: string }[] }[];
  relationships: { fromTable: string; fromColumn: string; toTable: string; toColumn: string }[];
}

let engineCache: { wasm: string; worker: string } | null | undefined;

/** gzip+base64 of the DuckDB-WASM engine (exception-handling build) and its worker, cached after the first export. */
export function offlineSqlEngineAssets(): { wasm: string; worker: string } | null {
  if (engineCache !== undefined) return engineCache;
  try {
    const require = createRequire(import.meta.url);
    // package.json is not in the package's "exports"; the wasm file is.
    const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'));
    const pack = (file: string) => zlib.gzipSync(fs.readFileSync(path.join(dist, file)), { level: 9 }).toString('base64');
    engineCache = { wasm: pack('duckdb-eh.wasm'), worker: pack('duckdb-browser-eh.worker.js') };
  } catch {
    engineCache = null;
  }
  return engineCache;
}

/** <script> blocks carrying the engine (not sensitive, so they stay outside an encrypted payload). */
export function offlineSqlEngineTags(): string {
  const a = offlineSqlEngineAssets();
  if (!a) return '';
  return `<script type="application/octet-stream" id="wt-sql-wasm">${a.wasm}</script>\n<script type="application/octet-stream" id="wt-sql-worker">${a.worker}</script>`;
}

/** Tables a dashboard reads (card SQL + slicers) and every table up to 3 relationships away (slicers filter through them). */
function tablesForDashboard(dashboard: Dashboard, sqls: string[], tableNames: string[], rels: TableRelationship[]): string[] {
  const used = new Set<string>();
  const text = sqls.join('\n').toLowerCase();
  for (const t of tableNames) {
    const re = new RegExp(`(^|[^a-z0-9_])"?${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?([^a-z0-9_]|$)`);
    if (re.test(text)) used.add(t);
  }
  for (const p of dashboard.pages) for (const sl of p.slicers || []) if (tableNames.includes(sl.table)) used.add(sl.table);
  let frontier = [...used];
  for (let hop = 0; hop < 3 && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (const t of frontier)
      for (const r of rels) {
        const other = r.fromTable === t ? r.toTable : r.toTable === t ? r.fromTable : '';
        if (other && tableNames.includes(other) && !used.has(other)) {
          used.add(other);
          next.push(other);
        }
      }
    frontier = next;
  }
  return [...used];
}

/** Tables + schema for exact offline filtering, or undefined when there is no engine or the data is too large. */
export async function buildOfflineSqlData(workspaceId: string, dashboard: Dashboard, cardSqls: string[]): Promise<OfflineSqlDataPayload | undefined> {
  if (!offlineSqlEngineAssets()) return undefined;
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const names = tablesForDashboard(dashboard, cardSqls, schemas.map((s) => s.name), rels);
  if (names.length === 0) return undefined;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-offline-'));
  try {
    const tables: OfflineSqlDataPayload['tables'] = [];
    let total = 0;
    for (const name of names) {
      const file = path.join(dir, `t${tables.length}.parquet`).replace(/\\/g, '/');
      await executeStatement(workspaceId, `COPY (SELECT * FROM ${quoteIdent(name)}) TO '${file.replace(/'/g, "''")}' (FORMAT PARQUET, COMPRESSION ZSTD)`);
      const bytes = fs.readFileSync(file);
      total += bytes.length;
      if (total > MAX_EMBEDDED_BYTES) return undefined;
      tables.push({ name, parquet: bytes.toString('base64'), rowCount: schemas.find((s) => s.name === name)?.rowCount ?? 0 });
    }
    return {
      tables,
      schemas: schemas.filter((s) => names.includes(s.name)).map((s) => ({ name: s.name, columns: s.columns.map((c) => ({ name: c.name })) })),
      relationships: rels
        .filter((r) => names.includes(r.fromTable) && names.includes(r.toTable))
        .map((r) => ({ fromTable: r.fromTable, fromColumn: r.fromColumn, toTable: r.toTable, toColumn: r.toColumn }))
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
