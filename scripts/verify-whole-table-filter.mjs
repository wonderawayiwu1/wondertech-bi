/**
 * Power Query Studio: column Sort & Filter over the WHOLE table (not the visible page).
 *
 * Runs the real API in an isolated DATA_DIR and checks over HTTP that:
 * - the value list comes from every row (with counts), including values that never appear on page 1,
 * - search runs in DuckDB across the whole table,
 * - values use the exact text form the filter compares (dates/timestamps filter correctly),
 * - exclusion filters keep NULL rows when asked (and drop them when asked); legacy steps replay unchanged,
 * - huge-cardinality columns report "truncated" so the UI never assumes it saw every value,
 * - preview paging is stable (pages never repeat or skip rows),
 * - the column must exist (no probing other tables / injection through the column name).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-filter-'));
let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};

const port = await new Promise((resolve) => {
  const srv = net.createServer().listen(0, () => {
    const p = srv.address().port;
    srv.close(() => resolve(p));
  });
});
const child = spawn(process.execPath, [path.join(ROOT, 'apps/api/dist/index.js')], {
  cwd: TMP,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: path.join(TMP, 'data'), NODE_ENV: 'development' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
child.stdout.on('data', (d) => (serverLog += d));
child.stderr.on('data', (d) => (serverLog += d));

function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      { host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = {}; }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

try {
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    try { up = (await req('GET', '/api/v1/health')).status === 200; } catch { /* not listening yet */ }
    if (!up) await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) throw new Error(`server did not start: ${serverLog.slice(-400)}`);
  const token = (await req('POST', '/api/v1/auth/login', { email: 'admin@wondertech.bi', password: 'admin123' })).json.token;
  const ws = (await req('POST', '/api/v1/workspaces', { name: 'Filter test', clientName: 'Test' }, token)).json.id;
  const api = (m, p, b) => req(m, `/api/v1/workspaces/${ws}${p}`, b, token);
  const sql = async (q) => (await api('POST', '/query/sql', { sql: q })).json;
  const count = async (t, where = '') => Number((await sql(`SELECT COUNT(*) AS n FROM "${t}"${where ? ` WHERE ${where}` : ''}`)).rows?.[0]?.n);

  // 300,000 rows. "Darkness - lighting unknown" lives only in the LAST 1,000 rows (never on page 1),
  // light_conditions has NULLs, and accident_date is a real DATE.
  const build = await api('POST', '/prep', {
    type: 'custom_sql',
    sql: `CREATE TABLE road AS SELECT i AS id,
      CASE WHEN i >= 299000 THEN 'Darkness - lighting unknown' WHEN i % 10 = 0 THEN NULL WHEN i % 3 = 0 THEN 'Darkness - lights lit' ELSE 'Daylight' END AS light_conditions,
      DATE '2024-01-01' + CAST(i % 5 AS INTEGER) AS accident_date,
      'V' || CAST(i AS VARCHAR) AS vehicle_ref
      FROM range(300000) t(i)`
  });
  check('300,000-row test table created through the API', build.status === 200 && (await count('road')) === 300000, `status ${build.status} ${JSON.stringify(build.json).slice(0, 160)}`);

  console.log('\n=== 1. Value list comes from the whole table ===\n');
  const page1 = (await api('GET', '/tables/road/preview?limit=50&offset=0')).json;
  const page1Vals = new Set(page1.rows.map((r) => r.light_conditions));
  const vals = (await api('GET', '/tables/road/columns/light_conditions/values')).json;
  const byVal = Object.fromEntries(vals.values.map((v) => [v.value, v.count]));
  check('A value that never appears on page 1 is listed (from the last 1,000 rows)', !page1Vals.has('Darkness - lighting unknown') && byVal['Darkness - lighting unknown'] === 1000, JSON.stringify(byVal));
  const exact = await sql(`SELECT light_conditions AS v, COUNT(*) AS n FROM road WHERE light_conditions IS NOT NULL GROUP BY 1`);
  check('Every distinct value and count matches DuckDB exactly', exact.rows.every((r) => byVal[r.v] === Number(r.n)) && exact.rows.length === vals.values.length);
  check('NULL rows are reported separately, with total rows', vals.nullCount === (await count('road', 'light_conditions IS NULL')) && vals.totalRows === 300000 && vals.truncated === false, `nulls=${vals.nullCount}`);
  const searched = (await api('GET', '/tables/road/columns/light_conditions/values?search=unknown')).json;
  check('Search runs over the whole table in DuckDB', searched.values.length === 1 && searched.values[0].value === 'Darkness - lighting unknown');

  console.log('\n=== 2. Huge cardinality and safety ===\n');
  const many = (await api('GET', '/tables/road/columns/vehicle_ref/values?limit=100')).json;
  check('300,000 distinct values: returns the top 100 and reports truncated', many.values.length === 100 && many.truncated === true && many.approxDistinct > 250000, `approx=${many.approxDistinct}`);
  const one = (await api('GET', '/tables/road/columns/vehicle_ref/values?search=V299999')).json;
  check('A single rare value is still reachable through search', one.values.length === 1 && one.values[0].count === 1);
  const bad = await api('GET', `/tables/road/columns/${encodeURIComponent('id" FROM road; DROP TABLE road; --')}/values`);
  check('Unknown / malicious column names are refused (404) and nothing is dropped', bad.status === 404 && (await count('road')) === 300000);

  console.log('\n=== 3. Filters apply to every row, NULLs explicit ===\n');
  const dates = (await api('GET', '/tables/road/columns/accident_date/values')).json;
  const firstDate = dates.values.find((v) => v.value === '2024-01-01');
  check('DATE values are listed in the exact form the filter compares (2024-01-01)', Boolean(firstDate) && firstDate.count === 60000, JSON.stringify(dates.values.slice(0, 2)));

  await api('POST', '/prep', { type: 'custom_sql', sql: 'CREATE TABLE road_a AS SELECT * FROM road' });
  await api('POST', '/prep', { type: 'filter_rows', table: 'road_a', column: 'light_conditions', operator: 'not_in', value: ['Daylight'], nulls: 'keep', _label: 'exclude Daylight keep blanks' });
  const expectKeep = 300000 - byVal['Daylight'];
  check('Excluding one value keeps NULL rows when nulls=keep (whole table)', (await count('road_a')) === expectKeep && (await count('road_a', 'light_conditions IS NULL')) === vals.nullCount, `${await count('road_a')} vs ${expectKeep}`);

  await api('POST', '/prep', { type: 'custom_sql', sql: 'CREATE TABLE road_b AS SELECT * FROM road' });
  await api('POST', '/prep', { type: 'filter_rows', table: 'road_b', column: 'light_conditions', operator: 'in', value: ['Darkness - lighting unknown'], nulls: 'drop' });
  check('Keeping a value never seen on page 1 keeps all 1,000 of its rows', (await count('road_b')) === 1000);

  await api('POST', '/prep', { type: 'custom_sql', sql: 'CREATE TABLE road_c AS SELECT * FROM road' });
  await api('POST', '/prep', { type: 'filter_rows', table: 'road_c', column: 'accident_date', operator: 'in', value: ['2024-01-01'], nulls: 'drop' });
  check('Filtering a DATE column by a listed value keeps exactly its rows', (await count('road_c')) === 60000);

  await api('POST', '/prep', { type: 'custom_sql', sql: 'CREATE TABLE road_d AS SELECT * FROM road' });
  await api('POST', '/prep', { type: 'filter_rows', table: 'road_d', column: 'light_conditions', operator: 'not_in', value: ['Daylight'] });
  check('Legacy steps without "nulls" replay exactly as before (SQL NOT IN drops NULLs)', (await count('road_d')) === expectKeep - vals.nullCount);

  console.log('\n=== 4. Stable paging ===\n');
  const seen = new Set();
  let dupes = 0;
  for (let off = 0; off < 3000; off += 500) {
    const pg = (await api('GET', `/tables/road/preview?limit=500&offset=${off}`)).json;
    for (const r of pg.rows) {
      if (seen.has(r.id)) dupes++;
      seen.add(r.id);
    }
  }
  check('Six 500-row pages return 3,000 distinct rows in table order (no repeats, no gaps)', dupes === 0 && seen.size === 3000 && [...seen].every((id, i) => Number(id) === i), `dupes=${dupes} size=${seen.size}`);
} catch (err) {
  check('Suite ran to completion', false, err instanceof Error ? err.message : String(err));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n=== Whole-Table Filter Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
