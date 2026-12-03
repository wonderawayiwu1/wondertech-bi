// WonderTech BI production QA: compares dashboard KPIs with independent raw DuckDB ground truth,
// exercises dashboard filtering (incl. CTE / MTD / MoM KPIs and month slicers), smart slicers,
// suggested briefs and deliverable exports — all through the live HTTP API.
//
// Usage: node scripts/qa-verify.mjs [baseUrl]   (API must be running; default http://localhost:4000)
import http from 'node:http';

const BASE = process.argv[2] || 'http://localhost:4000';
const results = [];
const pass = (name, detail = '') => results.push({ ok: true, name, detail });
const fail = (name, detail = '') => results.push({ ok: false, name, detail });
const check = (name, cond, detail) => (cond ? pass(name, detail) : fail(name, detail));
const near = (a, b, tol = 0.011) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b) > 100 ? 0 : 1) + (Math.abs(b) > 100 ? Math.abs(b) * 1e-6 : 0);

function request(method, path, body, token, raw = false) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      BASE + path,
      {
        method,
        headers: {
          ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {})
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (raw) return resolve({ status: res.statusCode, headers: res.headers, buf });
          let json;
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch {
            json = { raw: buf.toString('utf8').slice(0, 300) };
          }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.setTimeout(0);
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const login = await request('POST', '/api/v1/auth/login', { email: 'admin@wondertech.bi', password: 'admin123' });
const T = login.json.token;
if (!T) throw new Error('login failed');
const sql = async (ws, q, filters) => {
  const r = await request('POST', `/api/v1/workspaces/${ws}/query/sql`, { sql: q, ...(filters ? { filters } : {}) }, T);
  if (r.status >= 400) throw new Error(`${r.status} ${JSON.stringify(r.json).slice(0, 200)}`);
  return r.json;
};
const scalar = (res) => Number(Object.values(res.rows[0] || {})[0]);

const workspaces = (await request('GET', '/api/v1/workspaces', null, T)).json;
const bank = workspaces.find((w) => /bank|loan/i.test(w.name));

// ---------------------------------------------------------------------------
// 1. Bank Loan KPI accuracy: dashboard queries vs independent ground truth
// ---------------------------------------------------------------------------
if (bank) {
  const W = bank.id;
  const tbl = 'financial_loan';
  const GT = {};
  const g = async (k, q) => (GT[k] = scalar(await sql(W, q)));
  const last = `(SELECT date_trunc('month', MAX(issue_date)) FROM ${tbl})`;
  const prev = `(SELECT date_trunc('month', MAX(issue_date)) - INTERVAL 1 MONTH FROM ${tbl})`;
  const inMonth = (m) => `date_trunc('month', issue_date) = ${m}`;
  const pct = (a, b) => Math.round(((100 * (a - b)) / b) * 100) / 100;
  await g('apps', `SELECT COUNT(*) FROM ${tbl}`);
  await g('apps_mtd', `SELECT COUNT(*) FROM ${tbl} WHERE ${inMonth(last)}`);
  await g('apps_pm', `SELECT COUNT(*) FROM ${tbl} WHERE ${inMonth(prev)}`);
  await g('funded', `SELECT SUM(loan_amount) FROM ${tbl}`);
  await g('funded_mtd', `SELECT SUM(loan_amount) FROM ${tbl} WHERE ${inMonth(last)}`);
  await g('funded_pm', `SELECT SUM(loan_amount) FROM ${tbl} WHERE ${inMonth(prev)}`);
  await g('recv', `SELECT SUM(total_payment) FROM ${tbl}`);
  await g('recv_mtd', `SELECT SUM(total_payment) FROM ${tbl} WHERE ${inMonth(last)}`);
  await g('recv_pm', `SELECT SUM(total_payment) FROM ${tbl} WHERE ${inMonth(prev)}`);
  await g('rate', `SELECT AVG(int_rate) FROM ${tbl}`);
  await g('rate_mtd', `SELECT AVG(int_rate) FROM ${tbl} WHERE ${inMonth(last)}`);
  await g('rate_pm', `SELECT AVG(int_rate) FROM ${tbl} WHERE ${inMonth(prev)}`);
  await g('dti', `SELECT AVG(dti) FROM ${tbl}`);
  await g('dti_mtd', `SELECT AVG(dti) FROM ${tbl} WHERE ${inMonth(last)}`);
  await g('dti_pm', `SELECT AVG(dti) FROM ${tbl} WHERE ${inMonth(prev)}`);
  await g('good', `SELECT COUNT(*) FROM ${tbl} WHERE loan_status IN ('Fully Paid','Current')`);
  await g('bad', `SELECT COUNT(*) FROM ${tbl} WHERE loan_status = 'Charged Off'`);
  await g('good_funded', `SELECT SUM(loan_amount) FROM ${tbl} WHERE loan_status IN ('Fully Paid','Current')`);
  await g('bad_funded', `SELECT SUM(loan_amount) FROM ${tbl} WHERE loan_status = 'Charged Off'`);
  await g('good_recv', `SELECT SUM(total_payment) FROM ${tbl} WHERE loan_status IN ('Fully Paid','Current')`);
  await g('bad_recv', `SELECT SUM(total_payment) FROM ${tbl} WHERE loan_status = 'Charged Off'`);

  // Rates stored as 0..1 must be shown as % (12.05), not double-scaled
  const ratePct = GT.rate <= 1 ? GT.rate * 100 : GT.rate;
  const dtiPct = GT.dti <= 1 ? GT.dti * 100 : GT.dti;
  const expected = {
    'Total Loan Applications': GT.apps,
    'MTD Loan Applications': GT.apps_mtd,
    'MoM Loan Applications Change': pct(GT.apps_mtd, GT.apps_pm),
    'Total Funded Amount': GT.funded,
    'MTD Total Funded Amount': GT.funded_mtd,
    'MoM Total Funded Amount Change': pct(GT.funded_mtd, GT.funded_pm),
    'Total Amount Received': GT.recv,
    'MTD Total Amount Received': GT.recv_mtd,
    'MoM Total Amount Received Change': pct(GT.recv_mtd, GT.recv_pm),
    'Average Interest Rate': Math.round(ratePct * 100) / 100,
    'MTD Average Interest Rate': Math.round((GT.rate_mtd <= 1 ? GT.rate_mtd * 100 : GT.rate_mtd) * 100) / 100,
    'MoM Average Interest Rate Change': pct(GT.rate_mtd, GT.rate_pm),
    'Average Debt-to-Income Ratio': Math.round(dtiPct * 100) / 100,
    'MTD Average DTI': Math.round((GT.dti_mtd <= 1 ? GT.dti_mtd * 100 : GT.dti_mtd) * 100) / 100,
    'MoM Average DTI Change': pct(GT.dti_mtd, GT.dti_pm),
    'Good Loan Application Percentage': Math.round(((100 * GT.good) / GT.apps) * 100) / 100,
    'Good Loan Applications': GT.good,
    'Good Loan Funded Amount': GT.good_funded,
    'Good Loan Total Received Amount': GT.good_recv,
    'Bad Loan Application Percentage': Math.round(((100 * GT.bad) / GT.apps) * 100) / 100,
    'Bad Loan Applications': GT.bad,
    'Bad Loan Funded Amount': GT.bad_funded,
    'Bad Loan Total Received Amount': GT.bad_recv
  };

  const dashes = (await request('GET', `/api/v1/workspaces/${W}/dashboards`, null, T)).json;
  const dash = dashes[0];
  const detail = (await request('GET', `/api/v1/workspaces/${W}/dashboards/${dash.id}`, null, T)).json;
  const qById = new Map(detail.questions.map((q) => [q.id, q]));
  const summary = detail.dashboard.pages.find((p) => /summary/i.test(p.name)) || detail.dashboard.pages[1];
  const kpiCards = summary.cards.map((c) => qById.get(c.questionId)).filter((q) => q && expected[q.name] !== undefined);
  for (const q of kpiCards) {
    const got = scalar(await sql(W, q.sql));
    const exp = expected[q.name];
    const isPctKpi = /percent|%|rate|dti|ratio|mom/i.test(q.name);
    const okVal = isPctKpi ? Math.abs(got - exp) <= 0.011 : Math.abs(got - exp) <= Math.max(0.5, Math.abs(exp) * 1e-9);
    check(`KPI ${q.name}`, okVal, `dashboard=${got} groundTruth=${exp}`);
    if (/^MoM/i.test(q.name)) check(`KPI ${q.name} formatted as %`, q.chartConfig.numberFormat === 'percent', `numberFormat=${q.chartConfig.numberFormat}`);
    if (/rate|dti|percentage/i.test(q.name)) check(`KPI ${q.name} formatted as %`, q.chartConfig.numberFormat === 'percent', `numberFormat=${q.chartConfig.numberFormat}`);
  }
  check('Bank Loan: all 23 summary KPIs found', kpiCards.length === 23, `found ${kpiCards.length}`);

  // Loan status grid totals must reconcile with the KPI totals
  const grid = summary.cards.map((c) => qById.get(c.questionId)).find((q) => q && /status/i.test(q.name) && q.chartConfig.chartType === 'table');
  if (grid) {
    const rows = (await sql(W, grid.sql)).rows.filter((r) => !/total/i.test(String(Object.values(r)[0])));
    const cntCol = Object.keys(rows[0] || {}).find((k) => /count|applications/i.test(k));
    const sumCnt = rows.reduce((a, r) => a + Number(r[cntCol] || 0), 0);
    check('Loan Status grid: application counts sum to total', cntCol && sumCnt === GT.apps, `${cntCol}: ${sumCnt} vs ${GT.apps}`);
  } else fail('Loan Status grid present on Summary');

  // ---------------------------------------------------------------------------
  // 2. Filtering: slicers on plain KPIs and CTE-based MTD / MoM KPIs
  // ---------------------------------------------------------------------------
  const byName = (n) => kpiCards.find((q) => q.name === n);
  const run = async (n, filters) => scalar(await sql(W, byName(n).sql, filters));
  const states = (await sql(W, `SELECT address_state, COUNT(*) c FROM ${tbl} GROUP BY 1 ORDER BY 2 DESC LIMIT 1`)).rows[0];
  const st = states.address_state;
  const stF = [{ column: 'address_state', values: [st], table: tbl }];
  const gtSt = scalar(await sql(W, `SELECT COUNT(*) FROM ${tbl} WHERE address_state='${st}'`));
  check(`Filter address_state=${st}: Total Applications`, (await run('Total Loan Applications', stF)) === gtSt, `expect ${gtSt}`);
  const gtStMtd = scalar(await sql(W, `SELECT COUNT(*) FROM ${tbl} WHERE address_state='${st}' AND ${inMonth(last)}`));
  check(`Filter address_state=${st}: MTD Applications (CTE/subquery KPI)`, (await run('MTD Loan Applications', stF)) === gtStMtd, `got ${await run('MTD Loan Applications', stF)} expect ${gtStMtd}`);
  const gtStPm = scalar(await sql(W, `SELECT COUNT(*) FROM ${tbl} WHERE address_state='${st}' AND ${inMonth(prev)}`));
  const expStMom = pct(gtStMtd, gtStPm);
  const gotStMom = await run('MoM Loan Applications Change', stF);
  check(`Filter address_state=${st}: MoM Applications %`, Math.abs(gotStMom - expStMom) <= 0.011, `got ${gotStMom} expect ${expStMom}`);

  // Combined slicers
  const combo = [
    { column: 'grade', values: ['B'], table: tbl },
    { column: 'purpose', values: ['Debt consolidation'], table: tbl },
    { column: 'loan_status', values: ['Fully Paid'], table: tbl }
  ];
  const gtCombo = scalar(await sql(W, `SELECT SUM(loan_amount) FROM ${tbl} WHERE grade='B' AND purpose='Debt consolidation' AND loan_status='Fully Paid'`));
  const gotCombo = await run('Total Funded Amount', combo);
  check('Combined slicers grade+purpose+loan_status: Total Funded', Math.abs(gotCombo - gtCombo) < 1, `got ${gotCombo} expect ${gtCombo}`);
  const gtRateCombo = scalar(await sql(W, `SELECT ROUND(AVG(int_rate)*100,2) FROM ${tbl} WHERE grade='B' AND purpose='Debt consolidation' AND loan_status='Fully Paid'`));
  check('Combined slicers: Avg Interest Rate %', Math.abs((await run('Average Interest Rate', combo)) - gtRateCombo) <= 0.011, `expect ${gtRateCombo}`);

  // Month slicer: MTD as of Oct 2021, MoM = Oct vs Sep
  const monthCol = `__month__:issue_date`;
  const oct = [{ column: monthCol, values: ['2021-10'], table: tbl }];
  const gtOct = scalar(await sql(W, `SELECT COUNT(*) FROM ${tbl} WHERE strftime(issue_date,'%Y-%m')='2021-10'`));
  const gtSep = scalar(await sql(W, `SELECT COUNT(*) FROM ${tbl} WHERE strftime(issue_date,'%Y-%m')='2021-09'`));
  const gotOctMtd = await run('MTD Loan Applications', oct);
  check('Month slicer Oct 2021: MTD Applications', gotOctMtd === gtOct, `got ${gotOctMtd} expect ${gtOct}`);
  const gotOctMom = await run('MoM Loan Applications Change', oct);
  check('Month slicer Oct 2021: MoM = Oct vs Sep %', Math.abs(gotOctMom - pct(gtOct, gtSep)) <= 0.011, `got ${gotOctMom} expect ${pct(gtOct, gtSep)}`);
  const gotOctTotal = await run('Total Loan Applications', oct);
  check('Month slicer Oct 2021: Total Applications = Oct rows', gotOctTotal === gtOct, `got ${gotOctTotal} expect ${gtOct}`);
  const octState = [...oct, ...stF];
  const gtOctSt = scalar(await sql(W, `SELECT COUNT(*) FROM ${tbl} WHERE strftime(issue_date,'%Y-%m')='2021-10' AND address_state='${st}'`));
  check('Month + state slicers: MTD Applications', (await run('MTD Loan Applications', octState)) === gtOctSt, `expect ${gtOctSt}`);

  console.log(`\nBank Loan ground truth: apps=${GT.apps} mtd=${GT.apps_mtd} funded=${GT.funded} received=${GT.recv} rate=${(GT.rate * 100).toFixed(2)}% dti=${(GT.dti * 100).toFixed(2)}% good=${GT.good} bad=${GT.bad}`);
}

// ---------------------------------------------------------------------------
// 3. Smart slicers & suggested briefs on every workspace
// ---------------------------------------------------------------------------
for (const ws of workspaces) {
  const dashes = (await request('GET', `/api/v1/workspaces/${ws.id}/dashboards`, null, T)).json || [];
  for (const d of dashes.slice(0, 3)) {
    const detail = (await request('GET', `/api/v1/workspaces/${ws.id}/dashboards/${d.id}`, null, T)).json;
    for (const p of detail.dashboard.pages.filter((p) => p.kind !== 'landing' && p.cards.length > 0)) {
      const n = (p.slicers || []).length;
      check(`Slicers ${ws.name} / ${d.name} / ${p.name}: 5-10`, n >= 5 && n <= 10, `${n} slicers: ${(p.slicers || []).map((s) => s.column).join(', ')}`);
    }
  }
  const sb = await request('GET', `/api/v1/workspaces/${ws.id}/agent/suggested-briefs`, null, T);
  const briefs = Array.isArray(sb.json) ? sb.json : sb.json.suggestions || sb.json.briefs || [];
  const tables = ws.tableCount;
  check(`Suggested briefs ${ws.name}: returned`, sb.status === 200 && (tables === 0 || briefs.length > 0), `status ${sb.status}, ${briefs.length} briefs`);
  // Every brief must be grounded in this workspace's own tables/columns (no static boilerplate)
  if (tables > 0 && briefs.length > 0) {
    const model = (await request('GET', `/api/v1/workspaces/${ws.id}/model`, null, T)).json;
    const vocab = (model.tables || [])
      .flatMap((t) => [t.name, ...t.columns.map((c) => c.name)])
      .flatMap((n) => [n.toLowerCase(), n.toLowerCase().replace(/_/g, ' ')])
      .filter((n) => n.length >= 4);
    const grounded = briefs.filter((b) => {
      const text = JSON.stringify(b).toLowerCase();
      return vocab.some((v) => text.includes(v));
    });
    check(`Suggested briefs ${ws.name}: grounded in workspace columns`, grounded.length === briefs.length, `${grounded.length}/${briefs.length} mention real tables/columns`);
  }
}

// ---------------------------------------------------------------------------
// 4. Deliverables
// ---------------------------------------------------------------------------
if (bank) {
  const dash = (await request('GET', `/api/v1/workspaces/${bank.id}/dashboards`, null, T)).json[0];
  const html = await request('POST', `/api/v1/workspaces/${bank.id}/dashboards/${dash.id}/export/html`, {}, T, true);
  const htmlText = html.buf.toString('utf8');
  check('Offline HTML export: 200 and non-empty', html.status === 200 && html.buf.length > 50_000, `${html.status}, ${html.buf.length} bytes`);
  check('Offline HTML export: embeds US GeoJSON', /FeatureCollection/.test(htmlText) && /(California|Texas)/.test(htmlText), '');
  check('Offline HTML export: has month slicer', /__month__/.test(htmlText), '');
  check('Offline HTML export: no native dialogs', !/[^.\w](alert|confirm|prompt)\(/.test(htmlText.replace(/Swal\.[a-z]+\(/gi, '')), '');
  const pptxRoute = ['export/pptx', 'export/ppt'];
  let pptxOk = false;
  for (const r of pptxRoute) {
    const p = await request('POST', `/api/v1/workspaces/${bank.id}/dashboards/${dash.id}/${r}`, {}, T, true);
    if (p.status === 200 && p.buf.slice(0, 2).toString() === 'PK') {
      pptxOk = true;
      check('PPTX export: valid zip, non-empty', p.buf.length > 20_000, `${p.buf.length} bytes`);
      break;
    }
  }
  if (!pptxOk) fail('PPTX export reachable', 'no 200 zip from export/pptx');
  const xlsx = await request('GET', `/api/v1/workspaces/${bank.id}/dashboards/${dash.id}/export/xlsx`, null, T, true);
  check('XLSX export: valid zip', xlsx.status === 200 && xlsx.buf.slice(0, 2).toString() === 'PK', `${xlsx.status}, ${xlsx.buf.length} bytes`);
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  — ${r.detail}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
