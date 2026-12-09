/**
 * Executive Intelligence Brief / One-Click Summary verification.
 *
 * Runs in an isolated DATA_DIR on the retail benchmark fixture. Checks that the decision engine:
 * - computes cross-metric diagnostics and segment comparisons that match independent DuckDB SQL,
 * - covers all four analytical pillars and produces structured, prioritised actions (owner, scope, evidence, impact, KPI),
 * - never quotes a figure that is not in the verified inputs, never emits markdown, never gives UI instructions,
 * - accepts a grounded LLM draft, rejects one with invented figures (after one corrective retry), and recovers on retry,
 * - stores a structured brief on the dashboard and still answers legacy flat-row summary requests.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-brief-'));
process.env.DATA_DIR = path.join(TMP, 'data');
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;

const { ingestUploadedFiles, runRawSql } = await import(dist('duckdb.js'));
const { store, newId } = await import(dist('store.js'));
const { findUnsupportedNumbers } = await import(dist('semanticEngine.js'));
const ie = await import(dist('insightEngine.js'));
const ai = await import(dist('aiAnalyst.js'));

let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const MARKDOWN_RE = /\*\*|__|`|(^|\s)#{1,6}\s|\s\|\s/;
const allText = (b) => ie.briefText(b);

const ws = `ws_brief_${Date.now()}`;
store.data.workspaces.push({ id: ws, name: ws, clientName: 'Akwaaba Test', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
const fixtureDir = path.join(ROOT, 'scripts/fixtures/retail-benchmark');
const files = fs.readdirSync(fixtureDir).filter((f) => f.endsWith('.csv')).map((f) => {
  const t = path.join(TMP, f);
  fs.copyFileSync(path.join(fixtureDir, f), t);
  return { originalName: f, tempPath: t };
});
await ingestUploadedFiles(ws, files, 'separate');
store.data.aiSettings = { provider: 'deterministic', baseUrl: '', model: '', apiKey: '', temperature: 0, fallbackProvider: 'none', profiles: {} };

const NET = "o.quantity * o.unit_price_ghs * (1 - o.discount_pct)";
const VISUALS = [
  { title: 'Net Sales by Category', chartType: 'bar', sql: `SELECT p.category, ROUND(SUM(${NET}), 2) AS net_sales FROM orders o JOIN products p ON o.product_id = p.product_id WHERE o.order_status = 'Completed' GROUP BY 1 ORDER BY 2 DESC` },
  { title: 'Net Sales by Region', chartType: 'bar', sql: `SELECT s.region, ROUND(SUM(${NET}), 2) AS net_sales FROM orders o JOIN stores s ON o.store_id = s.store_id WHERE o.order_status = 'Completed' GROUP BY 1 ORDER BY 2 DESC` },
  { title: 'Monthly Net Sales', chartType: 'line', sql: `SELECT strftime(TRY_CAST(o.order_date AS DATE), '%Y-%m') AS month, ROUND(SUM(${NET}), 2) AS net_sales FROM orders o WHERE o.order_status = 'Completed' GROUP BY 1 ORDER BY 1` }
];

try {
  console.log('\n=== 1. Certified metrics + diagnostics ===\n');
  const certified = await ai.certifiedFiguresForWorkspace(ws);
  const cv = (id) => certified.find((f) => f.id === id)?.value;
  check('Certified metrics are available for the retail workspace', certified.length >= 8 && cv('net_sales') != null, certified.map((f) => f.id).join(','));
  const diag = ie.computeDiagnostics(certified);
  const expectDisc = Math.round((cv('discount_amount') / cv('gross_sales')) * 10000) / 100;
  const expectRefund = Math.round((cv('refunds_total') / cv('net_sales')) * 10000) / 100;
  check('Discount-to-gross-sales % is computed from certified figures', Math.abs(diag.discountRatePct - expectDisc) < 0.01, `${diag.discountRatePct} vs ${expectDisc}`);
  check('Refund-to-net-sales % is computed from certified figures', Math.abs(diag.refundRatePct - expectRefund) < 0.01, `${diag.refundRatePct} vs ${expectRefund}`);

  console.log('\n=== 2. Segment diagnostics match independent SQL ===\n');
  const visuals = [];
  for (const v of VISUALS) {
    const res = await runRawSql(ws, v.sql, { maxRows: 60 });
    visuals.push({ title: v.title, chartType: v.chartType, rows: res.rows, columns: res.columns });
  }
  const cat = ie.analyzeVisual(visuals[0]).segment;
  const truth = (await runRawSql(ws, `WITH t AS (${VISUALS[0].sql}) SELECT category, net_sales, net_sales / SUM(net_sales) OVER () * 100 AS share FROM t ORDER BY net_sales DESC LIMIT 1`)).rows[0];
  check('Leader category and its share match DuckDB', cat && cat.leader.label === truth.category && Math.abs(cat.leaderSharePct - truth.share) < 0.06, `${cat?.leader.label} ${cat?.leaderSharePct}% vs ${truth.category} ${Number(truth.share).toFixed(2)}%`);
  const trend = ie.analyzeVisual(visuals[2]).trend;
  check('Monthly visual is recognised as a trend with first/last/peak/trough', trend && trend.points >= 6 && trend.peak.value >= trend.trough.value && trend.first.label < trend.last.label, trend ? `${trend.first.label}→${trend.last.label}, ${trend.changePct}%` : 'none');

  console.log('\n=== 3. Deterministic decision brief ===\n');
  const det = ie.buildDeterministicBrief({ title: 'Akwaaba Retail', certified, visuals });
  const pillars = new Set(det.findings.map((f) => f.pillar));
  check('Findings cover all four pillars (scale, profitability, drivers, risk)', ['scale', 'profitability', 'drivers', 'risk'].every((p) => pillars.has(p)), [...pillars].join(','));
  check('Drivers finding names the true leader category with its exact value',
    det.findings.some((f) => f.pillar === 'drivers' && f.text.includes(truth.category) && f.text.includes(ie.fmtNum(Number(truth.net_sales)))));
  check('3-4 actions, each with owner, scope, evidence, expected impact and KPI',
    det.actions.length >= 3 && det.actions.length <= 4 && det.actions.every((a) => a.owner && a.scope && a.rationale && a.expectedImpact && a.kpi && a.steps?.length),
    det.actions.map((a) => `${a.priority}:${a.title}`).join(' | '));
  check('Actions are ordered by priority (Critical before High before Strategic)',
    det.actions.every((a, i, arr) => i === 0 || ['Critical', 'High', 'Medium', 'Strategic', 'Monitor'].indexOf(arr[i - 1].priority) <= ['Critical', 'High', 'Medium', 'Strategic', 'Monitor'].indexOf(a.priority)));
  const refundAction = det.actions.find((a) => /refund/i.test(a.title));
  check(`Refund leakage at ${diag.refundRatePct}% of net sales is escalated (Critical when >= 5%)`,
    refundAction && refundAction.priority === (diag.refundRatePct >= 5 ? 'Critical' : diag.refundRatePct >= 2 ? 'High' : 'Monitor'), refundAction?.priority);
  check('Every figure in the deterministic brief is backed by the verified inputs', findUnsupportedNumbers(allText(det), det.allowedNumbers).length === 0, findUnsupportedNumbers(allText(det), det.allowedNumbers).join(', '));
  check('No markdown and no UI instructions anywhere in the brief', !MARKDOWN_RE.test(allText(det)) && ![...det.findings.map((f) => f.text), ...det.actions.map((a) => a.action)].some(ie.isGenericUiAdvice));
  check('KPI strip comes from certified metrics (net sales shown exactly as certified)', det.kpis.some((k) => k.value === certified.find((f) => f.id === 'net_sales').formatted));

  console.log('\n=== 4. Normalising model output ===\n');
  const norm = ie.normalizeActions([
    { title: '**Cut refunds**', priority: 'critical', owner: '# Operations', scope: 'Kumasi | Accra', action: 'Run a **root-cause** review of returns in `Kumasi`.', evidence: 'Refunds are high.', steps: ['- step one'] },
    { title: 'Explore the dashboard', priority: 'High', action: 'Click any bar to cross-filter the report pages.', evidence: 'n/a' }
  ]);
  check('Markdown, pipes and lowercase priorities are normalised; UI advice is dropped',
    norm.length === 1 && norm[0].title === 'Cut refunds' && norm[0].priority === 'Critical' && norm[0].owner === 'Operations' && norm[0].scope === 'Kumasi; Accra' && !/[*`#]/.test(norm[0].action) && norm[0].steps[0] === 'step one',
    JSON.stringify(norm));
  check('stripMarkdown removes headings, emphasis, quotes and code', ie.stripMarkdown('## Title\n> **Bold** and *it* and `code` | x') === 'Title Bold and it and code; x');

  console.log('\n=== 5. LLM path (mock provider) ===\n');
  const good = {
    headline: `Net sales reached ${certified.find((f) => f.id === 'net_sales').formatted}`,
    verdict: `Net sales reached ${certified.find((f) => f.id === 'net_sales').formatted}. ${cat.leader.label} leads with ${ie.fmtPct(cat.leaderSharePct)} of net sales.`,
    findings: [
      { pillar: 'scale', title: 'Scale', text: `Net sales reached ${certified.find((f) => f.id === 'net_sales').formatted} across the completed orders, concentrated in ${cat.leader.label}.` },
      { pillar: 'drivers', title: 'Leader', text: `${cat.leader.label} leads with ${ie.fmtNum(cat.leader.value)}, which is ${ie.fmtPct(cat.leaderSharePct)} of the total.` },
      { pillar: 'risk', title: 'Refunds', text: `Refunds reverse ${ie.fmtPct(diag.refundRatePct)} of net sales, the largest leakage in the business.` }
    ],
    actions: [
      { title: 'Cut refund leakage', priority: 'Critical', owner: 'Operations', scope: cat.leader.label, action: 'Run a root-cause review of returns in the leading category.', steps: ['Rank products by returns'], evidence: `Refunds reverse ${ie.fmtPct(diag.refundRatePct)} of net sales.`, expectedImpact: 'Recover net revenue.', kpi: 'Refund rate' },
      { title: 'Protect the leader', priority: 'High', owner: 'Category Management', scope: cat.leader.label, action: 'Secure stock and marketing for the leading category.', steps: ['Secure stock'], evidence: `${cat.leader.label} holds ${ie.fmtPct(cat.leaderSharePct)} of net sales.`, expectedImpact: 'Protect revenue.', kpi: 'Category share' }
    ]
  };
  const invented = { ...good, verdict: 'Net sales reached 99,999,999.99 and grew 87.3% year on year.' };
  let script = [];
  let calls = 0;
  const mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls++;
      const content = script.shift() ?? good;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  store.data.aiSettings = { provider: 'custom', baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, model: 'mock-model', apiKey: '', temperature: 0, fallbackProvider: 'none', profiles: {} };
  const input = { workspaceId: ws, title: 'Akwaaba Retail', certified, visuals };

  script = [good];
  let out = await ai.synthesizeExecutiveBrief(input);
  check('A grounded LLM draft is accepted as-is (provider reported, verified)', out.providerUsed.includes('mock-model') && out.verified && out.findings.length === 3 && out.actions[0].priority === 'Critical', out.providerUsed);

  script = [invented, invented];
  calls = 0;
  out = await ai.synthesizeExecutiveBrief(input);
  check('A draft with invented figures is retried once, then replaced by the deterministic brief',
    calls === 2 && out.providerUsed === 'WonderBot Decision Engine' && out.notes.some((n) => /not found in the verified results/.test(n)) && !allText(out).includes('99,999,999.99'),
    `calls=${calls} notes=${out.notes.join(' / ')}`);

  script = [invented, good];
  calls = 0;
  out = await ai.synthesizeExecutiveBrief(input);
  check('A corrected retry is accepted', calls === 2 && out.providerUsed.includes('mock-model') && !allText(out).includes('99,999,999.99'));

  script = [{ sql: 'SELECT 1' }];
  out = await ai.synthesizeExecutiveBrief(input);
  check('An unusable LLM response falls back to the deterministic brief', out.providerUsed === 'WonderBot Decision Engine' && out.findings.length >= 4);
  mock.close();
  store.data.aiSettings = { provider: 'deterministic', baseUrl: '', model: '', apiKey: '', temperature: 0, fallbackProvider: 'none', profiles: {} };

  console.log('\n=== 6. Dashboard brief end to end + legacy summary requests ===\n');
  const now = new Date().toISOString();
  const qIds = [];
  for (const v of VISUALS) {
    const id = newId('q');
    qIds.push(id);
    store.data.questions.push({ id, workspaceId: ws, collectionName: 'Test', name: v.title, mode: 'sql', sql: v.sql, chartConfig: { chartType: v.chartType }, createdAt: now, updatedAt: now });
  }
  const dashId = newId('dash');
  store.data.dashboards.push({
    id: dashId, workspaceId: ws, collectionName: 'Test', name: 'Akwaaba Executive Report', palette: 'powerbi',
    executiveSummary: '**Automated** analysis. Headline figures: Net Sales: 1 | Orders: 2.',
    recommendations: ['Start with the headline KPI cards, then use the breakdown tables.'],
    pages: [{ id: 'p1', name: 'Overview', slicers: [], whatIfParams: [], cards: qIds.map((q, i) => ({ id: `c${i}`, questionId: q, x: 0, y: i * 4, w: 6, h: 4 })) }],
    createdAt: now, updatedAt: now
  });
  const brief = await ai.generateDashboardExecutiveBrief(dashId);
  const stored = store.data.dashboards.find((d) => d.id === dashId).executiveBrief;
  check('Regenerated brief is stored on the dashboard with visual count and source', stored && stored.source === 'regenerated' && stored.visualCount === 3 && stored.verified === true);
  check('Stored brief has a verdict, 4+ findings and 3-4 prioritised actions', brief.verdict.length > 40 && brief.findings.length >= 4 && brief.actions.length >= 3);
  check('Stored brief never repeats the legacy generic UI tip', !allText(brief).toLowerCase().includes('headline kpi cards'));

  const flatRows = visuals.flatMap((v) => v.rows.slice(0, 5).map((r) => ({ visual: v.title, ...r })));
  const legacy = await ai.summarizeDataWithAI(ws, 'Legacy client', flatRows, Object.keys(flatRows[0]).map((name) => ({ name, type: '' })));
  check('Legacy flat-row requests are split per visual and still return structured findings + bullets',
    legacy.findings.length >= 2 && legacy.bullets.length === legacy.findings.length && legacy.findings.some((f) => f.text.includes(truth.category)), legacy.findings.map((f) => f.pillar).join(','));
  const empty = await ai.summarizeDataWithAI(ws, 'Empty', [], [], undefined, { visuals: [{ title: 'x', rows: [], columns: [] }] });
  check('Empty selection gives a clear message instead of invented insight', empty.bullets[0].startsWith('No rows returned') && empty.actions.length === 0);

  console.log('\n=== 7. Exports embed the same React brief component as the app ===\n');
  const bundlePath = path.join(ROOT, 'apps/web/dist-standalone/wt-brief.js');
  const bundle = fs.existsSync(bundlePath) ? fs.readFileSync(bundlePath, 'utf8') : '';
  check('Standalone brief bundle is built (React component + shared CSS + fonts)', bundle.length > 100000 && /WTBrief/.test(bundle) && (bundle.match(/data:font\/woff2/g) || []).length >= 7);
  check('Bundle contains the app brief styles (mesh hero, figure chips, lift, dark variant)', ['wt-mesh', 'wt-figure', 'wt-lift', 'bg-slate-950', ':where(.dark'].every((c) => bundle.includes(c)));
  check('Bundle makes no network requests (no remote script/style/font URLs)', !/(src|href)\s*=\s*["']https?:|url\(\s*["']?https?:|fonts\.googleapis|cdn\.|unpkg|jsdelivr/i.test(bundle));
  const { exportThemedOfflineHtml, exportOfflineHtmlZipPackage } = await import(dist('visualExportEngine.js'));
  const { generateOfflineInteractiveHtml } = await import(dist('exporters.js'));
  const inlineScriptsIntact = (html) => {
    // The bundle's <script> must close exactly at its own end: no premature </script> inside it.
    const start = html.indexOf('<script data-wt-brief-bundle="1">');
    if (start < 0) return false;
    const end = html.indexOf('</script>', start);
    return end - start - '<script data-wt-brief-bundle="1">'.length === bundle.replace(/<\/script/gi, '<\\/script').length;
  };
  const themed = (await exportThemedOfflineHtml(dashId, { printMode: false })).html;
  check("Themed offline HTML inlines the bundle and mounts the brief with this dashboard's data",
    inlineScriptsIntact(themed) && themed.includes('id="wt-brief-mount"') && /WTBrief\.mount\(/.test(themed) && themed.includes(brief.verdict.slice(0, 30)));
  check('Themed export keeps a static fallback inside the mount point (scripts blocked)', /id="wt-brief-mount"[^>]*>\s*<section class="eb-panel"/.test(themed));
  const printed = (await exportThemedOfflineHtml(dashId, { printMode: true, orientation: 'portrait' })).html;
  check('Print / PDF export uses the same component', inlineScriptsIntact(printed) && /WTBrief\.mount\(/.test(printed));
  const zip = await exportOfflineHtmlZipPackage(dashId);
  check('Offline ZIP index.html carries the same component', zip.buffer.toString('utf8').includes('data-wt-brief-bundle="1"'));
  const offline = (await generateOfflineInteractiveHtml(ws, dashId)).html;
  // The interactive offline HTML renders the app's whole DashboardPage (read-only) from embedded data.
  const dashBundlePath = path.join(ROOT, 'apps/web/dist-standalone-dashboard/wt-dashboard.js');
  const dashBundle = fs.existsSync(dashBundlePath) ? fs.readFileSync(dashBundlePath, 'utf8') : '';
  check('Standalone dashboard bundle is built with the offline data adapter (no live API / auth code)',
    dashBundle.length > 500000 && /WTDashboard/.test(dashBundle) && dashBundle.includes('not available in the offline report') && !dashBundle.includes('Bearer '));
  const dStart = offline.indexOf('<script data-wt-dashboard-bundle="1">');
  const dEnd = offline.indexOf('</script>', dStart);
  check('Interactive offline HTML inlines the dashboard bundle intact',
    dStart > 0 && dEnd - dStart - '<script data-wt-dashboard-bundle="1">'.length === dashBundle.replace(/<\/script/gi, '<\\/script').length);
  check('Interactive offline HTML mounts the app dashboard at boot, keeping the legacy renderer only as fallback',
    /if \(window\.WTDashboard\) \{[\s\S]{0,300}window\.WTDashboard\.mount\(root, bundle\)/.test(offline) && offline.includes('id="wt-dashboard-root"'));
  const echartsMinPath = [path.join(ROOT, 'node_modules/echarts/dist/echarts.min.js'), path.join(ROOT, 'apps/web/node_modules/echarts/dist/echarts.min.js')].find((p) => fs.existsSync(p));
  const echartsSignature = echartsMinPath ? fs.readFileSync(echartsMinPath, 'utf8').slice(200, 400) : '';
  check('No duplicate charting library when the dashboard bundle is present (ECharts ships inside the bundle)',
    echartsSignature.length > 100 && !offline.includes(echartsSignature));
  const payloadMatch = offline.match(/"questions":\[/);
  check('Embedded data carries the saved questions (subtitles, lineage) for the app cards', Boolean(payloadMatch) && offline.includes('"geoManifest"'));
  check('No export references Google Fonts or a CDN', ![themed, printed, offline].some((h) => /fonts\.googleapis|fonts\.gstatic|unpkg\.com|jsdelivr/i.test(h)));
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n=== Executive Brief Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
