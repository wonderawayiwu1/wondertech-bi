// Loads CSV fixtures into a throwaway workspace through the real upload pipeline
// (ingest → relationship detection → validation), exactly as a user upload would.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingestUploadedFiles, autoDetectRelationships, validateRelationships, runRawSql } from '../../src/duckdb.js';
import { store } from '../../src/store.js';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
export const FIXTURES = path.join(REPO_ROOT, 'scripts', 'fixtures');

function tmpRoot(): string {
  const dir = process.env.WT_TEST_TMP;
  if (!dir) throw new Error('WT_TEST_TMP is not set: test/helpers/isolatedDataDir.ts did not run.');
  return dir;
}

/** Loads every CSV in `dir` (or the given name → content map) into workspace `ws`. */
export async function loadCsvWorkspace(ws: string, source: string | Record<string, string>): Promise<void> {
  let dir = typeof source === 'string' ? source : path.join(tmpRoot(), `src_${ws}`);
  if (typeof source !== 'string') {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(source)) fs.writeFileSync(path.join(dir, name), body);
  }
  const now = new Date().toISOString();
  store.data.workspaces.push({ id: ws, name: ws, clientName: 'Test', createdAt: now, updatedAt: now } as (typeof store.data.workspaces)[number]);
  // The upload pipeline consumes (moves) its temp files, so hand it copies.
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).map((f) => {
    const tempPath = path.join(tmpRoot(), `${ws}_${f}`);
    fs.copyFileSync(path.join(dir, f), tempPath);
    return { originalName: f, tempPath };
  });
  await ingestUploadedFiles(ws, files, 'separate');
  const rels = await validateRelationships(ws, await autoDetectRelationships(ws));
  store.data.relationships.push(...rels);
}

/** First column of the first row of a read-only query. */
export async function scalar(ws: string, sql: string): Promise<unknown> {
  return Object.values((await runRawSql(ws, sql, { maxRows: 1 })).rows[0] || {})[0];
}

export async function firstRow(ws: string, sql: string): Promise<Record<string, unknown>> {
  return (await runRawSql(ws, sql, { maxRows: 1 })).rows[0] as Record<string, unknown>;
}

/** Numeric closeness, treating null/undefined as a mismatch. */
export function close(a: unknown, b: unknown, tol = 0.006): boolean {
  return a != null && b != null && Math.abs(Number(a) - Number(b)) <= tol;
}
