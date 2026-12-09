// WonderTech BI — analytical accuracy suite (semantic metric engine + Autopilot).
//
//  A. Retail benchmark: the supplied retail dataset (scripts/fixtures/retail-benchmark) loaded through the real
//     upload pipeline; every certified metric is compared with the expected benchmark AND with independent SQL.
//  B. Grain & join traps: a tiny hand-built dataset (multi-line orders, several returns per order, a refund on a
//     cancelled order, several marketing rows per store, historical inventory snapshots) with hand-computed answers.
//  C. Filters: store / category / segment / month / combined filters keep the mandatory status filter.
//  D. Autopilot end-to-end: the real Stage 1-5 pipeline, with a local mock LLM that replays the ORIGINAL buggy plan
//     (no status filter, CROSS JOIN marketing, wrong AOV and return-rate denominators) and a narrative with wrong numbers.
//  E. Explain Spike/Drop on a certified metric.  F. Adversarial model SQL.  G. Regression checks for the original bug.
//
// Usage: npm run build && node scripts/verify-semantic.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-semantic-'));
process.env.DATA_DIR = path.join(TMP, 'data');
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;

const { ingestUploadedFiles, autoDetectRelationships, runRawSql, executeStatement, validateRelationships } = await import(dist('duckdb.js'));
const { store } = await import(dist('store.js'));
const sem = await import(dist('semanticEngine.js'));
const { runDashboardFilteredSql, explainSpikeOrDrop } = await import(dist('queryEngine.js'));
const ai = await import(dist('aiAnalyst.js'));

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: Boolean(cond) });
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const close = (a, b, tol = 0.006) => a != null && b != null && Math.abs(Number(a) - Number(b)) <= tol;
const one = async (ws, sql) => Object.values((await runRawSql(ws, sql, { maxRows: 1 })).rows[0] || {})[0];

async function loadFixture(ws, dir) {
  store.data.workspaces.push({ id: ws, name: ws, clientName: 'Test', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).map((f) => {
    const t = path.join(TMP, `${ws}_${f}`);
    fs.copyFileSync(path.join(dir, f), t);
    return { originalName: f, tempPath: t };
  });
  await ingestUploadedFiles(ws, files, 'separate');
  const rels = await validateRelationships(ws, await autoDetectRelationships(ws));
  store.data.relationships.push(...rels);
}

// ============================================================================
console.log('\n=== A. Retail benchmark (supplied dataset) ===\n');
const BENCH = 'ws_retail_bench';
await loadFixture(BENCH, path.join(ROOT, 'scripts/fixtures/retail-benchmark'));
const model = await sem.getSemanticModel(BENCH);
check('Status rule inferred from data: order_status IN (Completed)', model.statusRule?.column === 'order_status' && model.statusRule.validValues.join() === 'Completed', JSON.stringify(model.statusRule));
check('Fact roles inferred (orders / returns / marketing / inventory snapshot)', ['order_fact', 'returns_fact', 'marketing_fact', 'inventory_snapshot'].every((r) => model.tables.some((t) => t.role === r)));
const comp = await sem.computeMetrics(BENCH, undefined, { model });
const v = comp.values;
const EXPECTED = [
  ['total_order_rows', 'Total order rows', 7200],
  ['valid_orders', 'Completed orders', 6547],
  ['orders_status_cancelled', 'Cancelled orders', 422],
  ['orders_status_pending', 'Pending orders', 231],
  ['units_sold', 'Completed units sold', 9727],
  ['gross_sales', 'Gross sales', 11363266.0],
  ['discount_amount', 'Discounts', 861272.7],
  ['net_sales', 'Net sales before refunds', 10501993.3],
  ['refunds_total', 'Total refunds', 672242.95],
  ['net_sales_after_refunds', 'Net sales after refunds', 9829750.35],
  ['avg_order_value', 'Average order value', 1604.09],
  ['orders_with_returns', 'Orders with returns', 491],
  ['return_rate', 'Order return rate %', 7.5],
  ['marketing_spend', 'Total marketing spend', 319357.98],
  ['marketing_efficiency', 'Marketing efficiency', 32.88],
  ['marketing_efficiency_after_refunds', 'Marketing ratio after refunds', 30.78]
];
const benchTable = [];
for (const [id, label, expected] of EXPECTED) {
  const r = comp.results.find((x) => x.id === id);
  const ok = r && close(r.value, expected, 0.0051);
  benchTable.push({ metric: label, expected, actual: r?.value ?? null, status: r?.status });
  check(`Benchmark: ${label}`, ok, `expected ${expected}, got ${r?.value} (${r?.status})`);
}
check('All engine validation rules pass on the benchmark', comp.validations.every((x) => x.ok), comp.validations.filter((x) => !x.ok).map((x) => x.id).join(','));

// Independent ground truth (plain SQL written for this test, not produced by the engine)
const truth = (await runRawSql(BENCH, `WITH o AS (SELECT * FROM orders WHERE order_status = 'Completed')
  SELECT (SELECT COUNT(DISTINCT order_id) FROM o) co, (SELECT SUM(quantity * unit_price_ghs * (1 - discount_pct)) FROM o) n,
         (SELECT SUM(refund_amount_ghs) FROM returns) r, (SELECT SUM(spend_ghs) FROM marketing_spend) sp,
         (SELECT COUNT(DISTINCT order_id) FROM returns WHERE order_id IN (SELECT order_id FROM o)) rco`, { maxRows: 1 })).rows[0];
check('Engine agrees with independent SQL (orders, net sales, refunds, spend, returned completed orders)',
  close(v.valid_orders, truth.co) && close(v.net_sales, truth.n, 0.01) && close(v.refunds_total, truth.r, 0.01) && close(v.marketing_spend, truth.sp, 0.01) && close(v.returned_valid_orders, truth.rco));
check('Inventory risk uses only the latest snapshot', close(v.items_below_reorder, await one(BENCH, `SELECT COUNT(*) FROM inventory_snapshots WHERE snapshot_date = (SELECT MAX(snapshot_date) FROM inventory_snapshots) AND stock_on_hand < reorder_level`)),
  `latest-only=${v.items_below_reorder}, all snapshots would give ${await one(BENCH, 'SELECT COUNT(*) FROM inventory_snapshots WHERE stock_on_hand < reorder_level')}`);
for (const id of ['net_sales', 'avg_order_value', 'return_rate', 'marketing_efficiency']) {
  const viaSql = Object.values((await runRawSql(BENCH, sem.metricSql(model, id), { maxRows: 1 })).rows[0])[0];
  check(`Saved card SQL for ${id} returns exactly the engine value`, close(viaSql, comp.results.find((r) => r.id === id)?.value ?? v[id], 0.006), `${viaSql}`);
}

// ============================================================================
console.log('\n=== B. Grain & join traps (hand-computed) ===\n');
const TRAP = 'ws_grain_traps';
const trapDir = path.join(TMP, 'traps');
fs.mkdirSync(trapDir);
fs.writeFileSync(path.join(trapDir, 'sales_lines.csv'), [
  'line_id,order_no,order_date,customer_id,product_id,store_id,qty,unit_price,discount_rate,status',
  'L1,A1,2025-01-05,C1,P1,S1,2,100,0.1,Delivered', // order A1 has 3 lines
  'L2,A1,2025-01-05,C1,P2,S1,1,50,0,Delivered',
  'L3,A1,2025-01-05,C1,P1,S1,1,100,0,Delivered',
  'L4,A2,2025-01-07,C1,P2,S2,4,50,0,Cancelled', // cancelled, 2 lines
  'L5,A2,2025-01-07,C1,P1,S2,1,100,0,Cancelled',
  'L6,A3,2025-02-02,C2,P1,S1,3,100,0.2,Processing', // pending-like status
  'L7,A4,2025-02-10,C2,P2,S2,2,50,0,Delivered', // customer C2 has two orders
  'L8,A4,2025-02-10,C2,P1,S2,1,100,0.5,Delivered'
].join('\n'));
fs.writeFileSync(path.join(trapDir, 'customers.csv'), 'customer_id,segment\nC1,Retail\nC2,Corporate\n');
fs.writeFileSync(path.join(trapDir, 'products.csv'), 'product_id,category,unit_cost\nP1,Gadgets,60\nP2,Home,20\n');
fs.writeFileSync(path.join(trapDir, 'refunds.csv'), [
  'refund_id,order_no,refund_amount', // A1 refunded twice, cancelled A2 refunded once
  'R1,A1,30',
  'R2,A1,20',
  'R3,A2,100'
].join('\n'));
fs.writeFileSync(path.join(trapDir, 'marketing_campaigns.csv'), 'campaign_row,month,store_id,channel,spend\nM1,2025-01,S1,Search,100\nM2,2025-01,S1,Social,100\nM3,2025-02,S1,Search,100\nM4,2025-01,S2,Search,200\n');
fs.writeFileSync(path.join(trapDir, 'stock_snapshots.csv'), 'snapshot_date,store_id,product_id,stock_on_hand,reorder_level\n2025-01-31,S1,P1,1,10\n2025-01-31,S1,P2,2,10\n2025-02-28,S1,P1,50,10\n2025-02-28,S1,P2,5,10\n');
await loadFixture(TRAP, trapDir);
const tm = await sem.getSemanticModel(TRAP);
const tv = (await sem.computeMetrics(TRAP, undefined, { model: tm })).values;
// Hand computation: valid = Delivered orders A1, A4
//  A1 gross 2*100 + 50 + 100 = 350, discount 20 -> net 330; A4 gross 100 + 100 = 200, discount 50 -> net 150
check('Status rule recognised "Delivered" and excluded Cancelled/Processing', tm.statusRule?.validValues.join() === 'Delivered' && tm.statusRule.excludedValues.length === 2);
check('Multi-line orders counted once: 2 delivered orders (not 5 lines)', tv.valid_orders === 2, `${tv.valid_orders}`);
check('Order rows vs distinct orders: 8 rows, 4 orders', tv.total_order_rows === 8 && tv.total_orders === 4);
check('Gross sales 550, discounts 70, net 480 (delivered only)', close(tv.gross_sales, 550) && close(tv.discount_amount, 70) && close(tv.net_sales, 480), `${tv.gross_sales}/${tv.discount_amount}/${tv.net_sales}`);
check('AOV = net / distinct delivered orders = 240', close(tv.avg_order_value, 240), `${tv.avg_order_value}`);
check('Refunds summed on their own table = 150 (never multiplied through order lines)', close(tv.refunds_total, 150), `${tv.refunds_total}`);
check('Orders with returns = 2 (A1 twice counts once; A2 counts)', tv.orders_with_returns === 2);
check('Return rate only counts returned DELIVERED orders: 1/2 = 50%', close(tv.return_rate, 50) && tv.returned_valid_orders === 1, `${tv.return_rate}`);
check('Marketing spend counted once per marketing row = 500', close(tv.marketing_spend, 500), `${tv.marketing_spend}`);
check('Marketing efficiency = 480 / 500 = 0.96', close(tv.marketing_efficiency, 0.96), `${tv.marketing_efficiency}`);
check('COGS through unique product key: A1 (3x60+1x20) + A4 (1x60+2x20) = 300', close(tv.cogs, 300), `${tv.cogs}`);
check('Inventory risk uses latest snapshot only (1 item, not 3)', tv.items_below_reorder === 1, `${tv.items_below_reorder}`);
// Fan-out detector on classic mistakes
const fan = async (sql) => (await sem.detectJoinFanout(TRAP, sql, tm)).map((f) => f.kind);
check('Detects order lines JOIN refunds then SUM(line amount) (one-to-many inflation)', (await fan('SELECT SUM(s.qty * s.unit_price) FROM sales_lines s JOIN refunds r ON s.order_no = r.order_no')).length > 0);
check('Detects CROSS JOIN of sales and marketing', (await fan('SELECT SUM(s.qty * s.unit_price) / SUM(m.spend) FROM sales_lines s CROSS JOIN marketing_campaigns m')).includes('cross_join'));
check('Detects marketing joined to order lines on store_id (many-to-many)', (await fan('SELECT SUM(m.spend) FROM sales_lines s JOIN marketing_campaigns m ON s.store_id = m.store_id')).length > 0);
check('Accepts refunds LEFT JOIN orders-dimension style lookups (refund summed on its own rows)', (await fan('SELECT SUM(r.refund_amount) FROM refunds r LEFT JOIN customers c ON 1 = 1 AND r.order_no = r.order_no')).filter((k) => k !== 'cross_join').length === 0);
check('Accepts many-to-one joins to unique dimensions (sales by product category)', (await fan('SELECT p.category, SUM(s.qty) FROM sales_lines s JOIN products p ON s.product_id = p.product_id GROUP BY 1')).length === 0);
check('Accepts the engine’s own combined SQL (single-row aggregates)', (await fan(sem.metricSql(tm, 'marketing_efficiency'))).length === 0);

// ============================================================================
console.log('\n=== C. Filters keep metric semantics ===\n');
const filtered = async (filters) => (await sem.computeMetrics(BENCH, ['valid_orders', 'net_sales', 'units_sold', 'return_rate'], { filters, model })).values;
const indep = async (where) => (await runRawSql(BENCH, `SELECT COUNT(DISTINCT o.order_id) co, SUM(o.quantity * o.unit_price_ghs * (1 - o.discount_pct)) n, SUM(o.quantity) u
  FROM orders o LEFT JOIN products p ON o.product_id = p.product_id LEFT JOIN customers c ON o.customer_id = c.customer_id
  WHERE o.order_status = 'Completed' AND ${where}`, { maxRows: 1 })).rows[0];
const filterCases = [
  ['Store filter', [{ column: 'store_id', values: ['S003'], table: 'orders' }], `o.store_id = 'S003'`],
  ['Category filter (products dimension)', [{ column: 'category', values: ['Electronics'], table: 'products' }], `p.category = 'Electronics'`],
  ['Customer segment filter (customers dimension)', [{ column: 'customer_segment', values: ['Corporate'], table: 'customers' }], `c.customer_segment = 'Corporate'`],
  ['Month filter', [{ column: '__month__:order_date', values: ['2025-03'], table: 'orders' }], `strftime(o.order_date, '%Y-%m') = '2025-03'`],
  ['Store + category + segment together', [
    { column: 'store_id', values: ['S001', 'S002'], table: 'orders' },
    { column: 'category', values: ['Fashion'], table: 'products' },
    { column: 'customer_segment', values: ['Consumer'], table: 'customers' }
  ], `o.store_id IN ('S001','S002') AND p.category = 'Fashion' AND c.customer_segment = 'Consumer'`]
];
for (const [label, filters, where] of filterCases) {
  const got = await filtered(filters);
  const exp = await indep(where);
  check(`${label}: completed orders, net sales and units match independent SQL`, close(got.valid_orders, exp.co) && close(got.net_sales, exp.n, 0.01) && close(got.units_sold, exp.u), `${got.valid_orders}/${exp.co}, ${got.net_sales}/${exp.n}`);
}
const statusSliced = await filtered([{ column: 'order_status', values: ['Cancelled'], table: 'orders' }]);
check('A slicer on order_status cannot turn cancelled orders into "completed sales" (mandatory filter preserved)', statusSliced.valid_orders === 0 && (statusSliced.net_sales ?? 0) === 0);
const card = await runDashboardFilteredSql(BENCH, sem.metricSql(model, 'net_sales'), [{ column: 'store_id', values: ['S003'], table: 'orders' }]);
check('Dashboard card path (saved SQL + slicer) equals the engine under the same filter', close(Object.values(card.rows[0])[0], (await filtered([{ column: 'store_id', values: ['S003'], table: 'orders' }])).net_sales, 0.01));

// ============================================================================
console.log('\n=== D. Autopilot end-to-end with a controlled model (replays the original bug) ===\n');
const BUGGY_PLAN = {
  description: 'Executive overview',
  kind: 'report',
  slicers: [
    { table: 'orders', column: 'order_status', label: 'Status' },
    { table: 'orders', column: 'order_date', label: 'Month' },
    { table: 'stores', column: 'store_name', label: 'Store' }
  ],
  items: [
    { title: 'Completed Orders', sql: 'SELECT COUNT(DISTINCT order_id) AS completed_orders FROM orders', chartType: 'kpi' },
    { title: 'Units Sold', sql: 'SELECT SUM(quantity) AS units_sold FROM orders', chartType: 'kpi' },
    { title: 'Gross Sales', sql: 'SELECT ROUND(SUM(quantity * unit_price_ghs), 2) AS gross_sales FROM orders', chartType: 'kpi' },
    { title: 'Discounts', sql: 'SELECT ROUND(SUM(quantity * unit_price_ghs * discount_pct), 2) AS discounts FROM orders', chartType: 'kpi' },
    { title: 'Net Sales Before Refunds', sql: 'SELECT ROUND(SUM(quantity * unit_price_ghs * (1 - discount_pct)), 2) AS net_sales_before_refunds FROM orders', chartType: 'kpi' },
    { title: 'Refunds', sql: 'SELECT ROUND(SUM(refund_amount_ghs), 2) AS refunds FROM returns LEFT JOIN orders ON returns.order_id = orders.order_id', chartType: 'kpi' },
    { title: 'Net Sales After Refunds', sql: 'SELECT ROUND(SUM(quantity * unit_price_ghs * (1 - discount_pct)) - (SELECT SUM(refund_amount_ghs) FROM returns), 2) AS nsar FROM orders', chartType: 'kpi' },
    { title: 'Average Order Value', sql: 'SELECT ROUND(SUM(quantity * unit_price_ghs) / NULLIF(COUNT(*), 0), 2) AS aov FROM orders', chartType: 'kpi' },
    { title: 'Orders with Returns', sql: 'SELECT COUNT(DISTINCT returns.order_id) AS owr FROM returns LEFT JOIN orders ON returns.order_id = orders.order_id', chartType: 'kpi' },
    { title: 'Order Return Rate', sql: 'SELECT ROUND(100.0 * COUNT(DISTINCT returns.order_id) / NULLIF(COUNT(DISTINCT orders.order_id), 0), 2) AS order_return_rate_pct FROM orders LEFT JOIN returns ON orders.order_id = returns.order_id', chartType: 'kpi' },
    { title: 'Marketing Efficiency', sql: 'SELECT ROUND(SUM(o.quantity * o.unit_price_ghs * (1 - o.discount_pct)) / NULLIF(SUM(m.spend_ghs), 0), 2) AS sales_to_marketing_ratio FROM orders o CROSS JOIN marketing_spend m', chartType: 'kpi' },
    { title: 'Total Marketing Spend', sql: 'SELECT ROUND(SUM(spend_ghs), 2) AS total_marketing_spend FROM marketing_spend', chartType: 'kpi' },
    { title: 'Sales by Category', sql: 'SELECT category, ROUND(SUM(o.quantity * o.unit_price_ghs), 2) AS gross_sales FROM orders o LEFT JOIN products p ON o.product_id = p.product_id GROUP BY category ORDER BY gross_sales DESC', chartType: 'bar' },
    { title: 'Monthly Sales Trend', sql: "SELECT strftime(TRY_CAST(order_date AS DATE), '%Y-%m') AS month, ROUND(SUM(quantity * unit_price_ghs), 2) AS gross_sales FROM orders GROUP BY month ORDER BY month ASC", chartType: 'line' },
    { title: 'Sales vs Returns by Store', sql: 'SELECT o.store_id, SUM(o.quantity * o.unit_price_ghs) AS sales, SUM(r.refund_amount_ghs) AS refunds FROM orders o JOIN returns r ON o.order_id = r.order_id GROUP BY 1', chartType: 'bar' },
    { title: 'Net Sales by Payment Method', sql: "SELECT payment_method, ROUND(SUM(quantity * unit_price_ghs * (1 - discount_pct)), 2) AS net_sales FROM orders WHERE order_status = 'Completed' GROUP BY 1 ORDER BY 2 DESC", chartType: 'bar' },
    { title: 'Orders by Status', sql: 'SELECT order_status, COUNT(DISTINCT order_id) AS orders FROM orders GROUP BY 1', chartType: 'donut' },
    { title: 'Drop Orders Table', sql: 'DROP TABLE orders', chartType: 'table' }
  ]
};
const WRONG_NARRATIVE = {
  executiveSummary: 'The business generated GHS 12,372,762 in gross sales across 7,200 completed orders, with an AOV of GHS 1,718.44 and a 6.82% return rate.',
  recommendations: ['Increase marketing because it caused a 1.43x return.'],
  itemInsights: { 'Gross Sales': 'Gross sales reached GHS 12,372,762.' }
};
let llmCalls = 0;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    llmCalls++;
    const msg = JSON.parse(body || '{}').messages?.[0]?.content || '';
    const content = /principal BI developer/i.test(msg) ? BUGGY_PLAN : /executive report|decision-grade executive brief/i.test(msg) ? WRONG_NARRATIVE : { sql: 'SELECT 1' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
store.data.aiSettings = { provider: 'custom', baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, model: 'mock-model', apiKey: '', temperature: 0, fallbackProvider: 'none', profiles: {} };

const brief = 'Executive overview of completed retail sales, returns and marketing efficiency.';
let session = await ai.startAgentSession(BENCH, brief);
check('Stage 1 proposes certified measures (no SUM(unit_price) "sales")', session.proposedMeasures.some((m) => /Certified/.test(m.description || '')) && !session.proposedMeasures.some((m) => /^ROUND\(SUM\("orders"\."unit_price_ghs"\), 2\)$/.test(m.expression)), session.proposedMeasures.map((m) => m.name).join(', '));
session = await ai.approveStage1Cleaning(session.id, []);
session = await ai.approveStage2ModelAndPlan(session.id, session.proposedRelationships, session.proposedMeasures);
check('Controlled model was actually used for planning', llmCalls > 0);
const items = session.analysisItems;
const kpi = (title) => items.find((i) => i.title === title);
const kpiVal = (title) => Number(Object.values(kpi(title)?.previewRows?.[0] || {})[0]);
const expectKpi = [
  ['Completed Orders', 6547], ['Units Sold', 9727], ['Gross Sales', 11363266.0], ['Discounts', 861272.7],
  ['Net Sales Before Refunds', 10501993.3], ['Refunds', 672242.95], ['Net Sales After Refunds', 9829750.35],
  ['Average Order Value', 1604.09], ['Orders with Returns', 491], ['Order Return Rate', 7.5],
  ['Marketing Efficiency', 32.88], ['Total Marketing Spend', 319357.98]
];
for (const [title, expected] of expectKpi) {
  check(`Autopilot KPI "${title}" = ${expected} and carries a certified calculation`, close(kpiVal(title), expected, 0.0051) && kpi(title)?.calculation?.status === 'validated', `${kpiVal(title)}`);
}
const cat = kpi('Sales by Category');
const catTotal = (cat?.previewRows || []).reduce((a, r) => a + Number(r.gross_sales || 0), 0);
check('"Sales by Category" chart got the mandatory Completed filter (bars sum to completed gross sales)', close(catTotal, 11363266, 0.05) && /order_status/.test(cat?.sql || ''), `${catTotal}`);
const trend = kpi('Monthly Sales Trend');
const trendTotal = (trend?.previewRows || []).reduce((a, r) => a + Number(r.gross_sales || 0), 0);
check('"Monthly Sales Trend" agrees with the Gross Sales KPI', close(trendTotal, 11363266, 0.05), `${trendTotal}`);
const fanItem = kpi('Sales vs Returns by Store');
check('Fact-to-fact fan-out chart is flagged and NOT trusted', fanItem && fanItem.verified === false && /fan-out|one-to-many|inflated/i.test(fanItem.verificationNote || ''), fanItem?.verificationNote);
check('"Orders by Status" keeps every status (explicit status intent is respected)', (kpi('Orders by Status')?.previewRows || []).length === 3);
check('Model-generated DROP TABLE never executes (read-only execution layer)', kpi('Drop Orders Table')?.verified === false && Number(await one(BENCH, 'SELECT COUNT(*) FROM orders')) === 7200);

check('Month / store slicers do not mistake the Completed filter for a hard-coded pick (no "still filters" warnings)', !(session.notes || []).some((n) => /still filters a fixed/.test(n)), (session.notes || []).filter((n) => /still filters/.test(n)).join(' | '));
const pm = kpi('Net Sales by Payment Method');
check("Slicer clean-up keeps an LLM-written order_status = 'Completed' filter", /order_status/.test(pm?.sql || '') && close((pm?.previewRows || []).reduce((a, r) => a + Number(r.net_sales || 0), 0), 10501993.3, 0.1));
const built = await ai.buildDashboardAndInterpretStage45(session.id, session.analysisItems, 'Retail Accuracy Test');
const summary = built.dashboard.executiveSummary || '';
check('Narrative with unsupported numbers (12,372,762 / 7,200 / 1,718.44 / 6.82%) is rejected', !/12,372,762|1,718\.44|6\.82/.test(summary) && (built.session.notes || []).some((n) => /not found in the validated results/.test(n)), summary.slice(0, 160));
check('Executive summary uses the certified values shown on the KPI cards', /6,547/.test(summary) && /10,501,993\.30/.test(summary) && /7\.50%/.test(summary) && /32\.88x/.test(summary), summary.slice(0, 220));
check('Dashboard stores the certified metric snapshot with passing validations', built.dashboard.metricSnapshot?.ok === true && built.dashboard.metricSnapshot.metrics.length >= 10);
const savedKpis = store.data.questions.filter((q) => q.workspaceId === BENCH && q.collectionName === 'AI Autopilot' && q.calculation);
check('Saved KPI questions keep calculation lineage (metric id, version, filters, SQL)', savedKpis.length >= 12 && savedKpis.every((q) => q.calculation.metricId && q.calculation.definitionVersion && q.calculation.sql === q.sql));
const gsQ = savedKpis.find((q) => q.calculation.metricId === 'gross_sales');
check('Certified card keeps order_status even though the page has an order_status slicer', /order_status/.test(gsQ?.sql || ''));
const badInsight = store.data.questions.find((q) => q.workspaceId === BENCH && q.name === 'Gross Sales' && q.collectionName === 'AI Autopilot');
check('Per-visual AI insight with a wrong figure is not attached', !/12,372,762/.test(badInsight?.aiInsight || ''));
const flaggedQ = store.data.questions.find((q) => q.workspaceId === BENCH && q.name === 'Sales vs Returns by Store');
check('Unvalidated visual is published with a visible accuracy warning', /Accuracy warning/.test(flaggedQ?.aiInsight || ''));
mock.close();

// Offline Autopilot (no LLM configured): the plan itself must be built from certified metrics.
store.data.aiSettings = { provider: 'deterministic', baseUrl: '', model: '', apiKey: '', temperature: 0, fallbackProvider: 'none', profiles: {} };
let off = await ai.startAgentSession(BENCH, 'Offline executive overview');
off = await ai.approveStage1Cleaning(off.id, []);
off = await ai.approveStage2ModelAndPlan(off.id, off.proposedRelationships, off.proposedMeasures);
const offKpis = off.analysisItems.filter((i) => i.chartType === 'kpi');
check('Offline plan: every KPI is a certified metric', offKpis.length >= 6 && offKpis.every((i) => i.calculation?.status === 'validated'), offKpis.map((i) => i.title).join(', '));
check('Offline plan never charts SUM(unit price) as sales', !off.analysisItems.some((i) => /unit_price_ghs\)\s*AS|Unit Price/i.test(`${i.title} ${i.sql}`.replace(/quantity"? \* "?unit_price_ghs/g, ''))));
const breakdowns = off.analysisItems.filter((i) => /^Net Sales Before Refunds by /.test(i.title));
check('Offline plan: every net-sales breakdown reconciles with the Net Sales KPI', breakdowns.length >= 3 && breakdowns.every((b) => close((b.previewRows || []).reduce((a, r) => a + Number(r.net_sales || 0), 0), 10501993.3, 0.1)), breakdowns.map((b) => `${b.title}=${(b.previewRows || []).reduce((a, r) => a + Number(r.net_sales || 0), 0).toFixed(2)}`).join('; '));
const offTrend = off.analysisItems.find((i) => /Trend/.test(i.title));
check('Offline plan: monthly trend reconciles with the Net Sales KPI', close((offTrend?.previewRows || []).reduce((a, r) => a + Number(r.net_sales || 0), 0), 10501993.3, 0.1));

// ============================================================================
console.log('\n=== E. Explain Spike/Drop reuses the metric definition ===\n');
const ex = await explainSpikeOrDrop(BENCH, { table: 'orders', metricColumn: '', periodColumn: 'order_date', periodA: '2025-01', periodB: '2025-02', metricId: 'net_sales', breakdownColumn: 'category' });
const exTruth = (await runRawSql(BENCH, `SELECT SUM(CASE WHEN strftime(order_date, '%Y-%m') = '2025-01' THEN quantity * unit_price_ghs * (1 - discount_pct) END) a, SUM(CASE WHEN strftime(order_date, '%Y-%m') = '2025-02' THEN quantity * unit_price_ghs * (1 - discount_pct) END) b FROM orders WHERE order_status = 'Completed'`, { maxRows: 1 })).rows[0];
check('Explain totals equal completed net sales for both periods (all groups, not top-12)', close(ex.totalA, exTruth.a, 0.02) && close(ex.totalB, exTruth.b, 0.02), `${ex.totalA}/${exTruth.a} ${ex.totalB}/${exTruth.b}`);
check('Explain drivers sum to the total change', close(ex.drivers.reduce((a, d) => a + d.contribution, 0), ex.delta, 0.05));
check('Explain labels drivers as observed contributions, not causes', ex.evidence === 'observed_contribution' && /not confirmed causes/.test(ex.summary));
const exRaw = await explainSpikeOrDrop(BENCH, { table: 'orders', metricColumn: 'unit_price_ghs', periodColumn: 'order_date', periodA: '2025-01', periodB: '2025-02' });
check('Explain on a raw all-status column warns that it is not a certified sales metric', (exRaw.warnings || []).some((w) => /every order_status/.test(w)));
const exFiltered = await explainSpikeOrDrop(BENCH, { table: 'orders', metricColumn: '', periodColumn: 'order_date', periodA: '2025-01', periodB: '2025-02', metricId: 'net_sales', breakdownColumn: 'category', filters: [{ column: 'store_id', values: ['S001'], table: 'orders' }] });
check('Explain respects chart filters (store S001 subset is smaller)', exFiltered.totalA < ex.totalA && exFiltered.totalA > 0);

// ============================================================================
console.log('\n=== F/G. Analyst guard & regression of the original failure ===\n');
const g1 = await ai.guardAnalystSql(BENCH, 'SELECT ROUND(SUM(quantity * unit_price_ghs), 2) AS gross FROM orders', 'What were our gross sales?');
check('Analyst SQL without the status filter is corrected', /order_status/.test(g1.sql) && close(Object.values((await runRawSql(BENCH, g1.sql)).rows[0])[0], 11363266, 0.01));
const g2 = await ai.guardAnalystSql(BENCH, "SELECT COUNT(DISTINCT order_id) FROM orders WHERE order_status = 'Cancelled'", 'How many cancelled orders?');
check('Analyst question about cancelled orders is left alone', !/IN \('Completed'\)/.test(g2.sql));
const g3 = await ai.guardAnalystSql(BENCH, 'SELECT SUM(o.quantity) / SUM(m.spend_ghs) FROM orders o CROSS JOIN marketing_spend m', 'units per cedi of marketing');
check('Analyst CROSS JOIN of facts produces a double-counting warning', g3.warnings.some((w) => /double counting/i.test(w)));
const regression = [
  ['Counts all 7,200 order lines as completed orders', kpiVal('Completed Orders') === 7200],
  ['Includes cancelled/pending in completed sales (gross 12,372,762)', close(kpiVal('Gross Sales'), 12372762, 1)],
  ['Uses all-status units (10,647)', kpiVal('Units Sold') === 10647],
  ['AOV over all rows (1,718.44)', close(kpiVal('Average Order Value'), 1718.44, 0.01)],
  ['Marketing efficiency from CROSS JOIN (1.43)', close(kpiVal('Marketing Efficiency'), 1.43, 0.01)],
  ['Return rate with all-orders denominator (6.82%)', close(kpiVal('Order Return Rate'), 6.82, 0.01)]
];
for (const [bug, present] of regression) check(`Regression: Autopilot no longer ${bug.charAt(0).toLowerCase()}${bug.slice(1)}`, !present);

// ============================================================================
console.log('\n=== Benchmark table ===\n');
console.table(benchTable.map((r) => ({ Metric: r.metric, Expected: r.expected, Actual: r.actual, Status: r.status })));
const failed = results.filter((r) => !r.ok);
console.log(`\n=== Summary: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed ===\n`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  // Windows may still hold DuckDB files
}
process.exit(failed.length > 0 ? 1 : 0);
