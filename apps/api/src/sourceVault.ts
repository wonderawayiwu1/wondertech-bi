/**
 * Source Vault — immutable originals for every prepared table.
 * ============================================================================
 * Undo snapshots (_wt_hist) are capped (50 entries, 2M rows) and live inside the same DuckDB file as the data
 * they protect. The vault is the independent safety net: before a table is first transformed (and when data is
 * uploaded) its untouched original is written to a compressed Parquet file next to the workspace database.
 * Zero-copy views (attached big files) are not duplicated: their original IS the file, so the view definition is
 * recorded instead. "Restore original" therefore works for any table size, after any number of steps.
 */
import fs from 'node:fs';
import path from 'node:path';
import { executeStatement, runRawSql, quoteIdent, escapeSqlLiteral, withConnection, invalidateSchema } from './duckdb.js';
import { store, getWorkspaceDbPath } from './store.js';

export interface VaultEntry {
  kind: 'parquet' | 'view';
  file?: string;
  viewSql?: string;
  rowCount: number;
  columns: string[];
  bytes?: number;
  preservedAt: string;
  origin: string;
}

function vaultDir(workspaceId: string): string {
  const dbPath = getWorkspaceDbPath(workspaceId);
  const dir = path.join(path.dirname(dbPath), `${path.basename(dbPath, '.duckdb')}_sources`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function wsVault(workspaceId: string): Record<string, VaultEntry> {
  if (!store.data.sourceVault) store.data.sourceVault = {};
  if (!store.data.sourceVault[workspaceId]) store.data.sourceVault[workspaceId] = {};
  return store.data.sourceVault[workspaceId];
}

export function getVaultEntry(workspaceId: string, table: string): VaultEntry | undefined {
  const e = store.data.sourceVault?.[workspaceId]?.[table];
  if (!e) return undefined;
  if (e.kind === 'parquet' && (!e.file || !fs.existsSync(e.file))) return undefined;
  return e;
}

export function listVault(workspaceId: string): Record<string, VaultEntry> {
  return { ...(store.data.sourceVault?.[workspaceId] || {}) };
}

const safeFileName = (t: string) => t.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80) || 'table';

/**
 * Keep the untouched original of `table`. Idempotent: an existing original is never overwritten unless `force`
 * (used when new data is uploaded into the same table, which defines a new original).
 */
export async function preserveOriginal(workspaceId: string, table: string, origin: string, opts: { force?: boolean } = {}): Promise<VaultEntry | undefined> {
  if (!opts.force && getVaultEntry(workspaceId, table)) return getVaultEntry(workspaceId, table);
  const info = await runRawSql(
    workspaceId,
    `SELECT table_type FROM information_schema.tables WHERE table_schema = 'main' AND table_name = ${escapeSqlLiteral(table)}`,
    { maxRows: 1 }
  );
  if (info.rows.length === 0) return undefined;
  const cols = await runRawSql(
    workspaceId,
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'main' AND table_name = ${escapeSqlLiteral(table)} ORDER BY ordinal_position`,
    { maxRows: 10000 }
  );
  const columns = cols.rows.map((r) => String(r.column_name));
  const isView = String(info.rows[0].table_type).toUpperCase() === 'VIEW';
  let entry: VaultEntry;
  if (isView) {
    const def = await runRawSql(workspaceId, `SELECT sql FROM duckdb_views() WHERE view_name = ${escapeSqlLiteral(table)} AND schema_name = 'main'`, { maxRows: 1 });
    const cnt = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM main.${quoteIdent(table)}`, { maxRows: 1 });
    entry = { kind: 'view', viewSql: String(def.rows[0]?.sql || ''), rowCount: Number(cnt.rows[0]?.c ?? 0), columns, preservedAt: new Date().toISOString(), origin };
  } else {
    const file = path.join(vaultDir(workspaceId), `${safeFileName(table)}__${Date.now()}.parquet`);
    await executeStatement(
      workspaceId,
      `COPY (SELECT * FROM main.${quoteIdent(table)}) TO ${escapeSqlLiteral(file.replace(/\\/g, '/'))} (FORMAT PARQUET, COMPRESSION ZSTD)`
    );
    const cnt = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM main.${quoteIdent(table)}`, { maxRows: 1 });
    const previous = wsVault(workspaceId)[table];
    entry = { kind: 'parquet', file, rowCount: Number(cnt.rows[0]?.c ?? 0), columns, bytes: fs.statSync(file).size, preservedAt: new Date().toISOString(), origin };
    if (previous?.file && previous.file !== file && opts.force) {
      try {
        fs.unlinkSync(previous.file);
      } catch {
        // keep going: an orphaned old original is harmless
      }
    }
  }
  wsVault(workspaceId)[table] = entry;
  store.save();
  return entry;
}

/**
 * After a rename the original stays reachable under BOTH names (same file, no copy): the new name for future
 * restores, the old name so undoing the rename can still rebuild the earlier state.
 */
export function renameVaultEntry(workspaceId: string, from: string, to: string): void {
  const v = wsVault(workspaceId);
  if (v[from] && !v[to]) {
    v[to] = { ...v[from] };
    store.save();
  }
}

/** SQL that reads the preserved original (for replays and restores). */
export function originalSourceSql(entry: VaultEntry): string {
  if (entry.kind === 'parquet') return `SELECT * FROM read_parquet(${escapeSqlLiteral(entry.file!.replace(/\\/g, '/'))})`;
  const m = entry.viewSql?.match(/\bAS\s+([\s\S]+?);?\s*$/i);
  if (!m) throw new Error('The original view definition could not be read.');
  return m[1];
}

/** Replace the live table with its preserved original (any size). Views are recreated from their source files. */
export async function restoreOriginal(workspaceId: string, table: string): Promise<{ restored: boolean; rowCount: number; kind: VaultEntry['kind'] }> {
  const entry = getVaultEntry(workspaceId, table);
  if (!entry) throw new Error(`No preserved original exists for "${table}". Originals are kept from the first transform (or upload) onwards.`);
  const current = await runRawSql(
    workspaceId,
    `SELECT table_type FROM information_schema.tables WHERE table_schema = 'main' AND table_name = ${escapeSqlLiteral(table)}`,
    { maxRows: 1 }
  );
  const currentType = String(current.rows[0]?.table_type || '').toUpperCase();
  await withConnection(workspaceId, async (conn) => {
    await conn.run('BEGIN TRANSACTION');
    try {
      // Drop by the object's real type: a failed DROP inside a transaction would abort the whole restore.
      if (currentType === 'VIEW') await conn.run(`DROP VIEW main.${quoteIdent(table)}`);
      else if (currentType && entry.kind === 'view') await conn.run(`DROP TABLE main.${quoteIdent(table)}`);
      if (entry.kind === 'view') {
        await conn.run(`CREATE VIEW main.${quoteIdent(table)} AS ${originalSourceSql(entry)}`);
      } else {
        await conn.run(`CREATE OR REPLACE TABLE main.${quoteIdent(table)} AS ${originalSourceSql(entry)}`);
      }
      await conn.run('COMMIT');
    } catch (err) {
      await conn.run('ROLLBACK').catch(() => undefined);
      throw err;
    }
  });
  invalidateSchema(workspaceId);
  return { restored: true, rowCount: entry.rowCount, kind: entry.kind };
}

/** Remove vault files for tables that were deleted from the workspace (keeps disk usage bounded). */
export function forgetVaultEntry(workspaceId: string, table: string): void {
  const v = wsVault(workspaceId);
  const e = v[table];
  if (!e) return;
  const shared = Object.entries(v).some(([name, other]) => name !== table && other.file && other.file === e.file);
  if (e.file && !shared) {
    try {
      fs.unlinkSync(e.file);
    } catch {
      // ignore
    }
  }
  delete v[table];
  store.save();
}
