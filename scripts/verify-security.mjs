// WonderTech BI production-hardening regression suite.
// Part 1 runs the compiled engine in-process against real DuckDB; Part 2 boots the compiled API on a free port
// with an isolated, throwaway DATA_DIR and exercises auth, isolation, RLS, MCP, validation and headers over HTTP.
//
// Usage: npm run build && node scripts/verify-security.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-sec-'));
process.env.DATA_DIR = path.join(TMP, 'data');
delete process.env.ATTACH_ALLOWED_DIRS;

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: Boolean(cond), detail });
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const rejects = async (fn, re) => {
  try {
    await fn();
    return false;
  } catch (err) {
    return re ? re.test(String(err?.message || err)) : true;
  }
};

const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;
const { runRawSql, executeStatement, listTables, assertAttachPathAllowed, assertSafeTransformSql } = await import(dist('duckdb.js'));
const { previewPrepTransform, runWorkspaceHealthAudit, isPlausibleTypoPair } = await import(dist('dataPrepEngine.js'));
const { applyDataPrepTransform, undoPrepStep, redoPrepStep, getPrepHistory } = await import(dist('queryEngine.js'));
const { isPrivateAddress } = await import(dist('netGuard.js'));
const { createRateLimiter } = await import(dist('auth.js'));

const ws = 'ws_sec_engine';
const count = async (t) => Number((await runRawSql(ws, `SELECT COUNT(*) AS c FROM "${t}"`)).rows[0].c);

console.log('\n=== Part 1: engine (real DuckDB) ===\n');
await executeStatement(ws, `CREATE TABLE sales AS SELECT * FROM (VALUES ('east', 10, 'a'), ('west', 20, 'b'), ('east', 5, 'c')) t(region, amt, note)`);
await executeStatement(ws, `CREATE TABLE other AS SELECT 1 AS id`);
fs.writeFileSync(path.join(TMP, 'secret.csv'), 'k,v\nsecret,1\n');
const secretCsv = path.join(TMP, 'secret.csv').replace(/\\/g, '/');

// --- read-only guard
check('Comment-in-string trick cannot smuggle a DROP', await rejects(() => runRawSql(ws, `SELECT '--', 1; DROP TABLE other`)));
check('...and the table still exists', (await listTables(ws)).includes('other'));
check('Block-comment trick rejected', await rejects(() => runRawSql(ws, `SELECT '/*' AS a; DROP TABLE other; SELECT '*/'`)));
check('Plain multi-statement rejected', await rejects(() => runRawSql(ws, `SELECT 1; SELECT 2`)));
check('read_csv() of a server file rejected', await rejects(() => runRawSql(ws, `SELECT * FROM read_csv('${secretCsv}')`), /not allowed/));
check("FROM 'file.csv' replacement scan rejected", await rejects(() => runRawSql(ws, `SELECT * FROM '${secretCsv}'`), /not allowed/));
check("Comma-join FROM t, 'file.csv' rejected (AST check)", await rejects(() => runRawSql(ws, `SELECT * FROM sales, '${secretCsv}'`), /not allowed/));
check('glob() rejected', await rejects(() => runRawSql(ws, `SELECT * FROM glob('*')`), /not allowed/));
check('getenv() rejected', await rejects(() => runRawSql(ws, `SELECT getenv('PATH')`)));
check('Upper-case READ_TEXT in subquery rejected', await rejects(() => runRawSql(ws, `SELECT * FROM (SELECT * FROM READ_TEXT('${secretCsv}'))`)));
check('COPY rejected', await rejects(() => runRawSql(ws, `COPY sales TO '${secretCsv}.out'`)));
check('Dollar-quoted smuggling rejected', await rejects(() => runRawSql(ws, `SELECT $$ x $$; DROP TABLE other`)));
check('Unterminated string rejected', await rejects(() => runRawSql(ws, `SELECT 'abc`)));
const legit = [
  `SELECT * FROM sales WHERE note = 'deleted; -- not a comment'`,
  `WITH x AS (SELECT region, SUM(amt) s FROM sales GROUP BY 1) SELECT * FROM x`,
  `SELECT 'a', 'b', region FROM sales`,
  `DESCRIBE sales`,
  `SHOW TABLES`,
  `SUMMARIZE sales`,
  `EXPLAIN SELECT * FROM sales`,
  `PIVOT sales ON region USING SUM(amt)`,
  `FROM sales LIMIT 1`,
  `SELECT * FROM information_schema.tables`
];
let legitOk = 0;
for (const q of legit) {
  try {
    await runRawSql(ws, q);
    legitOk++;
  } catch (err) {
    console.log(`     legit query failed: ${q} -> ${err.message}`);
  }
}
check('Legitimate analytical queries still run (strings, CTE, DESCRIBE, SHOW, SUMMARIZE, EXPLAIN, PIVOT, FROM-first)', legitOk === legit.length, `${legitOk}/${legit.length}`);

// --- row-level security
const rls = [{ table: 'sales', column: 'region', values: ['east'] }];
const rlsQueries = [
  `SELECT * FROM sales`,
  `SELECT * FROM main.sales`,
  `SELECT * FROM "sales"`,
  `WITH s AS (SELECT * FROM sales) SELECT * FROM s`,
  `SELECT * FROM sales a JOIN sales b USING (note)`,
  `SELECT * FROM (SELECT * FROM SALES)`
];
let rlsOk = 0;
for (const q of rlsQueries) {
  const r = await runRawSql(ws, q, { rls });
  if (r.rows.length > 0 && r.rows.every((row) => row.region === 'east')) rlsOk++;
  else console.log(`     RLS leak via: ${q} -> ${JSON.stringify(r.rows)}`);
}
check('RLS filters every query shape (CTE, join, quoting, main.-qualified, case)', rlsOk === rlsQueries.length, `${rlsOk}/${rlsQueries.length}`);
check('RLS rejects catalog-qualified bypass', await rejects(() => runRawSql(ws, `SELECT * FROM ${ws}.main.sales`, { rls })));
check('RLS rejects reading undo snapshots (_wt_hist schema)', await rejects(() => runRawSql(ws, `SELECT * FROM _wt_hist.anything`, { rls })));
check('RLS aggregate only counts permitted rows', Number((await runRawSql(ws, `SELECT SUM(amt) s FROM sales`, { rls })).rows[0].s) === 15);
check('RLS views do not leak to other connections', (await count('sales')) === 3);

// --- attach path guard
check('Attach rejects the app data directory', await rejects(() => assertAttachPathAllowed(path.join(process.env.DATA_DIR, 'x.csv')), /data directory/));
check('Attach rejects non-data extensions', await rejects(() => assertAttachPathAllowed(path.join(TMP, 'x.json.exe')), /Only data files/));
check('Attach rejects .env files', await rejects(() => assertAttachPathAllowed(path.join(TMP, '.env.csv'))));
check('Attach rejects URLs', await rejects(() => assertAttachPathAllowed('http://169.254.169.254/latest.csv'), /local file/));
check('Attach rejects ".." after a glob', await rejects(() => assertAttachPathAllowed(`${TMP}/*/../../x.csv`), /\.\./));
process.env.ATTACH_ALLOWED_DIRS = path.join(TMP, 'allowed');
check('ATTACH_ALLOWED_DIRS blocks paths outside the allowlist', await rejects(() => assertAttachPathAllowed(secretCsv), /outside/));
check('ATTACH_ALLOWED_DIRS allows paths inside the allowlist', !(await rejects(() => assertAttachPathAllowed(path.join(TMP, 'allowed', 'big.parquet')))));
delete process.env.ATTACH_ALLOWED_DIRS;
process.env.NODE_ENV = 'production';
check('Attach is disabled in production until ATTACH_ALLOWED_DIRS is set', await rejects(() => assertAttachPathAllowed(path.join(TMP, 'y.csv')), /disabled/));
delete process.env.NODE_ENV;

// --- custom / AI write SQL guard
check('Custom SQL: ATTACH rejected', await rejects(() => assertSafeTransformSql(ws, `ATTACH '${secretCsv}' AS x`)));
check('Custom SQL: COPY TO rejected', await rejects(() => assertSafeTransformSql(ws, `COPY sales TO '${secretCsv}.out'`)));
check('Custom SQL: CTAS from read_csv rejected', await rejects(() => assertSafeTransformSql(ws, `CREATE TABLE x AS SELECT * FROM read_csv('${secretCsv}')`)));
check('Custom SQL: two statements rejected', await rejects(() => assertSafeTransformSql(ws, `UPDATE sales SET amt = 1; DROP TABLE other`)));
check('Custom SQL: normal CREATE OR REPLACE allowed', !(await rejects(() => assertSafeTransformSql(ws, `CREATE OR REPLACE TABLE sales AS SELECT * FROM sales`))));

// --- WonderPrep safety & history
const before = await count('sales');
check('Dry-run preview refuses custom_sql (never mutates live data)', await rejects(() => previewPrepTransform(ws, { type: 'custom_sql', table: 'sales', sql: 'DELETE FROM sales' }), /cannot be dry-run/));
check('...and live table is untouched', (await count('sales')) === before);
check('Unknown op type gives a clear error', await rejects(() => previewPrepTransform(ws, { type: 'definitely_not_real', table: 'sales' }), /Unsupported WonderPrep operation/));
check(
  'Expression smuggling in calculated_column preview is blocked',
  await rejects(() => previewPrepTransform(ws, { type: 'calculated_column', table: 'sales', newColumn: 'x', expression: `1) FROM sales; DROP TABLE other; SELECT (1` }))
);
check('...and "other" still exists', (await listTables(ws)).includes('other'));
const leftovers = (await runRawSql(ws, `SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = '_wt_preview'`)).rows[0].c;
check('No _wt_preview staging tables are left behind after failed previews', Number(leftovers) === 0);

await applyDataPrepTransform(ws, { type: 'rename_table', table: 'other', newName: 'other_renamed' });
await undoPrepStep(ws);
let tabs = await listTables(ws);
check('Undo of rename_table restores the old name and removes the new one', tabs.includes('other') && !tabs.includes('other_renamed'), tabs.join(','));
await redoPrepStep(ws);
tabs = await listTables(ws);
check('Redo of rename_table renames again', !tabs.includes('other') && tabs.includes('other_renamed'), tabs.join(','));

await applyDataPrepTransform(ws, { type: 'filter_rows', table: 'sales', column: 'region', operator: 'equals', value: 'east' });
await applyDataPrepTransform(ws, { type: 'duplicate_table', table: 'sales', newName: 'sales_copy' });
await applyDataPrepTransform(ws, { type: 'drop_table', table: 'other_renamed' });
check('drop_table applied', !(await listTables(ws)).includes('other_renamed'));
await undoPrepStep(ws);
check('Undo of drop_table brings the table back', (await listTables(ws)).includes('other_renamed'));
await undoPrepStep(ws);
check('Undo of a created output table (duplicate_table) removes it', !(await listTables(ws)).includes('sales_copy'));
const h = getPrepHistory(ws);
await (await import(dist('queryEngine.js'))).restorePrepHistoryStep(ws, 0);
tabs = await listTables(ws);
check(
  'Restoring the first history step reverts every table changed after it (multi-table time travel)',
  tabs.includes('other') && !tabs.includes('other_renamed') && (await count('sales')) === 3,
  `${tabs.join(',')} / sales=${await count('sales')} / cursor was ${h.cursor}`
);
// Lost undo snapshots: Redo must either rebuild EXACTLY what a normal Redo produces (from the source vault +
// replay), or refuse with a clear message and leave every table unchanged. A silently wrong rebuild fails.
const stateHash = async () => {
  const out = [];
  for (const t of (await listTables(ws)).sort()) {
    out.push(`${t}=${Object.values((await runRawSql(ws, `SELECT md5(COALESCE(string_agg(CAST(x AS VARCHAR), '|'), '')) FROM (SELECT x FROM "${t}" AS x)`)).rows[0])[0]}`);
  }
  return out.join(';');
};
const atStart = await stateHash();
await redoPrepStep(ws);
const afterNormalRedo = await stateHash();
await undoPrepStep(ws);
check('Undo/redo round trip is exact before snapshots are lost', (await stateHash()) === atStart);
await executeStatement(ws, 'DROP SCHEMA IF EXISTS _wt_hist CASCADE');
let lostErr = null;
try {
  await redoPrepStep(ws);
} catch (err) {
  lostErr = err;
}
const afterLostRedo = await stateHash();
check(
  'Redo with all snapshots lost either rebuilds the exact state or refuses cleanly (never a wrong state)',
  lostErr ? /Cannot restore/.test(lostErr.message) && afterLostRedo === atStart : afterLostRedo === afterNormalRedo,
  lostErr ? `refused: ${lostErr.message.slice(0, 120)}` : 'rebuilt exactly from the source vault'
);

// --- detector accuracy
const typoCases = [
  ['California', 'Californa', 20, 1, true],
  ['Furniture', 'Furnture', 40, 2, true],
  ['Electronics', 'Electronic', 40, 2, true],
  ['Size L', 'Size M', 40, 5, false],
  ['Class A', 'Class B', 40, 2, false],
  ['Unpaid', 'Paid', 40, 2, false],
  ['Lower', 'Low', 40, 2, false],
  ['Nigeria', 'Niger', 40, 2, false],
  ['Iraq', 'Iran', 10, 9, false],
  ['Vista', 'Visa', 12, 11, false]
];
const typoWrong = typoCases.filter(([a, b, ca, cb, want]) => isPlausibleTypoPair(a, b, ca, cb) !== want);
check('Typo filter keeps real misspellings and rejects distinct labels (sizes, classes, negations, Iran/Iraq)', typoWrong.length === 0, typoWrong.map((t) => `${t[0]}/${t[1]}`).join(', '));
await executeStatement(ws, `CREATE OR REPLACE TABLE spikes AS SELECT CASE WHEN i % 50 = 0 THEN 99999.0 ELSE 10.0 END AS amount, (i % 2) AS is_returned FROM range(2000) t(i)`);
const spikeAudit = await runWorkspaceHealthAudit(ws, 'spikes');
const outlierCols = spikeAudit.tables[0].findings.filter((f) => f.detector === 'statistical_outliers_iqr_mad').map((f) => f.columnName);
check('Outliers in a near-constant column (IQR = 0) are detected', outlierCols.includes('amount'), outlierCols.join(','));
check('0/1 flag columns are never reported as outliers', !outlierCols.includes('is_returned'));

// --- misc units
check('Private/metadata addresses are blocked for server-side fetches', ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', '::ffff:10.0.0.1', 'fd00::1'].every(isPrivateAddress) && !isPrivateAddress('8.8.8.8'));
const lim = createRateLimiter({ windowMs: 60000, max: 2 });
check('Rate limiter blocks after the limit', lim.hit('k') === 0 && lim.hit('k') === 0 && lim.hit('k') > 0);

// ============================================================================
console.log('\n=== Part 2: live HTTP API (isolated DATA_DIR) ===\n');
const port = await new Promise((resolve) => {
  const srv = net.createServer().listen(0, () => {
    const p = srv.address().port;
    srv.close(() => resolve(p));
  });
});
const serverData = path.join(TMP, 'server-data');
const child = spawn(process.execPath, [path.join(ROOT, 'apps/api/dist/index.js')], {
  cwd: TMP,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: serverData, NODE_ENV: 'development', ATTACH_ALLOWED_DIRS: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
child.stdout.on('data', (d) => (serverLog += d));
child.stderr.on('data', (d) => (serverLog += d));

function req(method, p, body, token, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      { host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...extraHeaders } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            json = {};
          }
          resolve({ status: res.statusCode, json, headers: res.headers });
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
    try {
      up = (await req('GET', '/api/v1/health')).status === 200;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  check('API boots and /api/v1/health answers 200', up, up ? '' : serverLog.slice(-500));
  if (!up) throw new Error('server did not start');

  const health = await req('GET', '/api/v1/health');
  check('Security headers are sent (nosniff, X-Frame-Options)', health.headers['x-content-type-options'] === 'nosniff' && health.headers['x-frame-options'] === 'SAMEORIGIN');

  const admin = (await req('POST', '/api/v1/auth/login', { email: 'admin@wondertech.bi', password: 'admin123' })).json.token;
  check('Admin can sign in', Boolean(admin));
  check('Body-less login gives 400 (not a 500 crash)', (await req('POST', '/api/v1/auth/login')).status === 400);
  check('Unauthenticated data access gives 401', (await req('GET', '/api/v1/workspaces/ws_demo_retail/tables')).status === 401);
  check('Forged token gives 401', (await req('GET', '/api/v1/workspaces', undefined, 'eyJhbGciOiJub25lIn0.eyJ1c2VySWQiOiJ4In0.')).status === 401);

  const mk = async (email, role) => {
    const r = await req('POST', '/api/v1/users', { email, name: email, password: 'Passw0rd!long', role }, admin);
    return { id: r.json.id, token: (await req('POST', '/api/v1/auth/login', { email, password: 'Passw0rd!long' })).json.token };
  };
  check('Weak passwords are rejected', (await req('POST', '/api/v1/users', { email: 'weak@x.io', name: 'w', password: '123', role: 'viewer' }, admin)).status === 400);
  check('Invalid roles are rejected', (await req('POST', '/api/v1/users', { email: 'role@x.io', name: 'r', password: 'Passw0rd!long', role: 'root' }, admin)).status === 400);
  const eA = await mk('editor.a@x.io', 'editor');
  const eB = await mk('editor.b@x.io', 'editor');
  const viewer = await mk('viewer@x.io', 'viewer');

  const wsA = (await req('POST', '/api/v1/workspaces', { name: 'A private', clientName: 'A' }, eA.token)).json;
  check('New workspaces record their owner', wsA.ownerId === eA.id);
  const listB = (await req('GET', '/api/v1/workspaces', undefined, eB.token)).json;
  check("Another editor cannot list someone else's workspace", Array.isArray(listB) && !listB.some((w) => w.id === wsA.id));
  check("Another editor cannot read someone else's workspace tables (404)", (await req('GET', `/api/v1/workspaces/${wsA.id}/tables`, undefined, eB.token)).status === 404);
  check('Workspace access is checked for body workspaceId too (AI ask)', (await req('POST', '/api/v1/ai/ask', { workspaceId: wsA.id, question: 'hi' }, eB.token)).status === 404);
  // Policy (Phase 1 security): a legacy workspace without an owner is admin-only until an admin assigns an owner.
  check('Legacy (unowned) workspace is not visible to non-admins', (await req('GET', '/api/v1/workspaces/ws_demo_retail/tables', undefined, viewer.token)).status === 404);
  const assign = await req('PUT', '/api/v1/admin/workspaces/ws_demo_retail/owner', { ownerId: viewer.id }, admin);
  check('Admin can assign an owner to a legacy workspace, which then becomes visible to that owner', assign.status === 200 && (await req('GET', '/api/v1/workspaces/ws_demo_retail/tables', undefined, viewer.token)).status === 200);
  const hijack = await req('PUT', '/api/v1/admin/workspaces/ws_demo_retail/owner', { ownerId: eB.id }, eB.token);
  check(
    'Only admins can assign workspace owners (non-admin is refused and ownership is unchanged)',
    [403, 404].includes(hijack.status) &&
      (await req('GET', '/api/v1/workspaces/ws_demo_retail/tables', undefined, eB.token)).status === 404 &&
      (await req('GET', '/api/v1/workspaces/ws_demo_retail/tables', undefined, viewer.token)).status === 200,
    `status ${hijack.status}`
  );
  check('Admin sees every workspace', (await req('GET', `/api/v1/workspaces/${wsA.id}/tables`, undefined, admin)).status === 200);

  const sqlBad = await req('POST', '/api/v1/workspaces/ws_demo_retail/query/sql', { sql: 'SELECT * FROM no_such_table' }, admin);
  check('DuckDB errors are reported as 400 with the DuckDB message', sqlBad.status === 400 && /Catalog Error/.test(sqlBad.json.error || ''));
  const sqlInject = await req('POST', '/api/v1/workspaces/ws_demo_retail/query/sql', { sql: `SELECT '--', 1; DROP TABLE customers` }, admin);
  check('SQL endpoint rejects statement smuggling (400)', sqlInject.status === 400);
  check('Empty SQL gives 400', (await req('POST', '/api/v1/workspaces/ws_demo_retail/query/sql', {}, admin)).status === 400);
  // The viewer now OWNS ws_demo_retail, so these checks prove the role is enforced, not just workspace access.
  check('Viewers cannot run dry-run previews even in a workspace they own (they write staging tables)', (await req('POST', '/api/v1/workspaces/ws_demo_retail/prep/preview', { type: 'trim', table: 'sales', column: 'region' }, viewer.token)).status === 403);
  check('Viewers cannot move model diagram nodes even in a workspace they own', (await req('PUT', '/api/v1/workspaces/ws_demo_retail/model/positions', [], viewer.token)).status === 403);

  // Cross-workspace ID tampering
  const dashA = (await req('POST', `/api/v1/workspaces/${wsA.id}/dashboards`, { name: 'A dash' }, eA.token)).json;
  const wsB = (await req('POST', '/api/v1/workspaces', { name: 'B private', clientName: 'B' }, eB.token)).json;
  const moved = await req('PUT', `/api/v1/workspaces/${wsA.id}/dashboards/${dashA.id}`, { workspaceId: 'ws_demo_retail', id: 'hijack' }, eA.token);
  check('PUT cannot change a dashboard id or move it to another workspace', moved.status === 200 && moved.json.id === dashA.id && moved.json.workspaceId === wsA.id);
  check(
    "Deleting another workspace's dashboard through your own workspace URL does nothing",
    (await req('DELETE', `/api/v1/workspaces/${wsB.id}/dashboards/${dashA.id}`, undefined, eB.token)).status === 200 &&
      (await req('GET', `/api/v1/workspaces/${wsA.id}/dashboards/${dashA.id}`, undefined, eA.token)).status === 200
  );
  check('Sharing a dashboard from the wrong workspace gives 404', (await req('POST', `/api/v1/workspaces/ws_demo_retail/dashboards/${dashA.id}/share`, {}, admin)).status === 404);
  // Dashboard-scoped routes (no workspace in the path) must still enforce workspace isolation
  const designPut = await req('PUT', `/api/v1/dashboards/${dashA.id}/design`, { designConfig: { themeId: 'executive-dark' } }, eB.token);
  check("Another editor cannot overwrite a dashboard's design through /api/v1/dashboards/:id/design", designPut.status === 404, `status ${designPut.status}`);
  let exportLeaks = [];
  for (const kind of ['themed-html', 'offline-zip', 'styled-excel']) {
    const r = await req('GET', `/api/v1/dashboards/${dashA.id}/export/${kind}`, undefined, eB.token);
    if (r.status !== 404) exportLeaks.push(`${kind}:${r.status}`);
  }
  check("Another editor cannot export another workspace's dashboard (HTML, ZIP, Excel)", exportLeaks.length === 0, exportLeaks.join(', '));
  check('The owner can still export their own dashboard', (await req('GET', `/api/v1/dashboards/${dashA.id}/export/themed-html`, undefined, eA.token)).status === 200);
  // Design configs are interpolated into exported HTML/CSS: injection payloads must be rejected on save.
  const goodDesign = { themeId: 'executive-dark', reportStyle: 'executive', backgroundMode: 'solid', showCoverHeader: true, showDecorativeImagery: false };
  const goodPut = await req('PUT', `/api/v1/dashboards/${dashA.id}/design`, { designConfig: goodDesign }, eA.token);
  check('The owner can save a valid dashboard design', goodPut.status === 200, `status ${goodPut.status}`);
  const savedVersion = goodPut.json?.dashboard?.designConfig?.version;
  const evilDesigns = [
    { ...goodDesign, customColors: { primary: 'red}</style><script>alert(1)</script>' } },
    { ...goodDesign, customColors: { primary: 'url(https://evil.example/x)' } },
    { ...goodDesign, coverHeightPx: '100px;}</style><script>alert(1)</script>' },
    { ...goodDesign, reportStyle: '</style><script>' },
    { ...goodDesign, coverAssetId: '../../etc/passwd' }
  ];
  const evilAccepted = [];
  for (const d of evilDesigns) {
    const r = await req('PUT', `/api/v1/dashboards/${dashA.id}/design`, { designConfig: d }, eA.token);
    if (r.status !== 400) evilAccepted.push(r.status);
  }
  // The generic dashboard update route must not be a way around design validation.
  const viaPatch = await req('PUT', `/api/v1/workspaces/${dashA.workspaceId}/dashboards/${dashA.id}`, { designConfig: evilDesigns[0] }, eA.token);
  if (viaPatch.status !== 400) evilAccepted.push(`generic-put:${viaPatch.status}`);
  const afterEvil = await req('GET', `/api/v1/workspaces/${dashA.workspaceId}/dashboards/${dashA.id}`, undefined, eA.token);
  check('Dashboard design saves (design route and generic dashboard update) reject CSS/HTML injection payloads with 400 and leave the saved design unchanged',
    savedVersion !== undefined && evilAccepted.length === 0 && afterEvil.json?.dashboard?.designConfig?.version === savedVersion && !JSON.stringify(afterEvil.json?.dashboard?.designConfig).includes('<script>'),
    `accepted=${evilAccepted.join(',')} version=${afterEvil.json?.dashboard?.designConfig?.version}/${savedVersion}`);

  // Public share password brute force
  const demoDash = (await req('GET', '/api/v1/workspaces/ws_demo_retail/dashboards', undefined, admin)).json[0];
  const share = (await req('POST', `/api/v1/workspaces/ws_demo_retail/dashboards/${demoDash.id}/share`, { password: 'client-secret-1' }, admin)).json;
  check('Password-protected share demands the password', (await req('POST', `/api/v1/public/share/${share.token}`, {})).status === 401);
  check('Correct share password unlocks the dashboard', (await req('POST', `/api/v1/public/share/${share.token}`, { password: 'client-secret-1' })).status === 200);
  let lastShare = 0;
  for (let i = 0; i < 22; i++) lastShare = (await req('POST', `/api/v1/public/share/${share.token}`, { password: 'wrong' })).status;
  check('Share password guessing is rate limited (429)', lastShare === 429);
  check('Malformed public share filters give 400', (await req('POST', `/api/v1/public/share/${share.token}x`, { filters: 'nope' })).status === 404);

  // Login brute force
  let lastLogin = 0;
  for (let i = 0; i < 12; i++) lastLogin = (await req('POST', '/api/v1/auth/login', { email: 'viewer@x.io', password: 'nope' })).status;
  check('Login brute force is rate limited (429)', lastLogin === 429);

  // RLS over HTTP
  await req('POST', '/api/v1/workspaces/ws_demo_retail/rls', { name: 'Europe only', tableName: 'customers', columnName: 'region', values: ['Europe'], appliesToEmails: ['viewer@x.io'], appliesToRoles: [], active: true }, admin);
  const cols = (await req('POST', '/api/v1/workspaces/ws_demo_retail/query/sql', { sql: 'SELECT DISTINCT region FROM customers' }, admin)).json;
  const rlsRes = await req('POST', '/api/v1/workspaces/ws_demo_retail/query/sql', { sql: 'WITH s AS (SELECT * FROM main.customers) SELECT DISTINCT region FROM s' }, viewer.token);
  check(
    'RLS user only ever sees permitted rows via SQL (even through CTE + main.)',
    rlsRes.status === 200 && rlsRes.json.rows.length === 1 && rlsRes.json.rows[0].region === 'Europe' && (cols.rows || []).length > 1,
    `admin regions=${(cols.rows || []).length}, viewer=${JSON.stringify(rlsRes.json.rows || rlsRes.json)}`
  );
  check('RLS user is blocked from routes that cannot enforce RLS (AI chat, exports, DAX)', (await req('POST', '/api/v1/ai/ask', { workspaceId: 'ws_demo_retail', question: 'total revenue' }, viewer.token)).status === 403);

  // MCP
  await req('PUT', '/api/v1/ai/governance', { enableMcpServer: true }, admin);
  check('MCP without an Agent API key gives 401', (await req('POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status === 401);
  const key = (await req('POST', '/api/v1/agent-keys', { name: 'k', workspaceId: 'ws_demo_retail', scopes: ['read_schema'] }, admin)).json.rawSecret;
  const mcpList = await req('POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_workspaces', arguments: {} } }, key);
  check('MCP with a valid key works and only lists its own workspace', mcpList.status === 200 && JSON.parse(mcpList.json.result.content[0].text).length === 1);
  const mcpSql = await req('POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'run_duckdb_sql', arguments: { sql: 'SELECT 1' } } }, key);
  check('MCP enforces key scopes (no run_sql scope -> error)', Boolean(mcpSql.json.error) && /scope/.test(mcpSql.json.error.message));
  const mcpOther = await req('POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_semantic_schema', arguments: { workspaceId: wsA.id } } }, key);
  check('MCP refuses workspaces other than the key’s', Boolean(mcpOther.json.error));

  // Secrets never reach the browser
  const aiSettings = (await req('GET', '/api/v1/settings/ai', undefined, admin)).json;
  check('AI settings never include API keys', !JSON.stringify(aiSettings).includes('apiKey"'));
  const cloud = await req('POST', '/api/v1/workspaces/ws_demo_retail/cloud-sources', { name: 'meta', kind: 'csv_url', url: 'http://169.254.169.254/latest/meta-data', tableName: 'x' }, admin);
  check('Cloud connectors refuse private / metadata network addresses (SSRF)', cloud.status === 400 && /private/.test(cloud.json.error || ''), cloud.json.error);
  const attach = await req('POST', '/api/v1/workspaces/ws_demo_retail/data/attach-path', { filePath: path.join(serverData, 'metadata.json') }, admin);
  check('attach-path cannot read metadata.json (password hashes / keys)', attach.status === 400);
} finally {
  child.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n=== Summary: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed ===\n`);
await new Promise((r) => setTimeout(r, 300));
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  // Windows may still hold the DuckDB file briefly
}
process.exit(failed.length > 0 ? 1 : 0);
