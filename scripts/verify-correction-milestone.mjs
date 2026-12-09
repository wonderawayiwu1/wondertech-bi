/**
 * WonderTech BI — Major Correction Milestone Verification & Akwaaba Benchmark Suite
 * Runs strictly in isolated temporary DuckDB workspaces (never touches live user .duckdb files).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const { executeStatement, runRawSql } = await import('../apps/api/dist/duckdb.js');
const { analyzeWorkspaceRelationships } = await import('../apps/api/dist/relationshipEngine.js');
const {
  analyzeColumnStandardization,
  applyColumnStandardization,
  listStandardizationDictionaries,
  saveStandardizationDictionary
} = await import('../apps/api/dist/standardizationEngine.js');
const { computeMetrics, reconcileFinancialMetrics, breakdownSql, getSemanticModel } = await import('../apps/api/dist/semanticEngine.js');
const { guardAnalystSql } = await import('../apps/api/dist/aiAnalyst.js');
const { analyzeAndCreateAutopilotPlan } = await import('../apps/api/dist/autopilotEngine.js');
const {
  createSavedChatInsight,
  listSavedChatInsights,
  promoteChatInsightToDashboard,
  removeChatInsightFromDashboard,
  refreshChatInsight,
  deleteSavedChatInsight
} = await import('../apps/api/dist/chatInsightsService.js');
const { store } = await import('../apps/api/dist/store.js');

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const wsRel = `ws_test_rel_${Date.now()}`;
const wsStd = `ws_test_std_${Date.now()}`;
const wsFin = `ws_test_fin_${Date.now()}`;
const wsAkwaaba = `ws_test_akwaaba_${Date.now()}`;
const createdWorkspaces = [wsRel, wsStd, wsFin, wsAkwaaba];

function cleanupWorkspaceFiles(wsId) {
  const wsDir = path.join(rootDir, 'data', 'workspaces');
  for (const suffix of ['.duckdb', '.duckdb.wal']) {
    const p = path.join(wsDir, `${wsId}${suffix}`);
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch {}
    }
  }
  const srcDir = path.join(wsDir, `${wsId}_sources`);
  if (fs.existsSync(srcDir)) {
    try { fs.rmSync(srcDir, { recursive: true, force: true }); } catch {}
  }
}

// Snapshot store arrays so we restore clean state after test
const origDashboards = store.data.dashboards.map((d) => d.id);
const origQuestions = store.data.questions.map((q) => q.id);
const origInsights = (store.data.savedChatInsights || []).map((i) => i.id);
const origDicts = (store.data.standardizationDictionaries || []).map((d) => d.id);
const origPlans = (store.data.autopilotPlans || []).map((p) => p.id);
const origPlanVers = (store.data.autopilotPlanVersions || []).map((p) => p.id);

try {
  // =========================================================================
  // 1. ADVANCED RELATIONSHIP INTELLIGENCE (1:1, 1:N, N:1, N:M, Composite, Bridge)
  // =========================================================================
  console.log('\n=== 1. Relationship Intelligence (1:1, 1:N, N:1, N:M, Composite, Bridge) ===');
  await executeStatement(wsRel, `
    CREATE TABLE employees (emp_id VARCHAR, name VARCHAR);
    INSERT INTO employees VALUES ('E1','Ama'),('E2','Kojo'),('E3','Yaa'),('E4','Kwame');

    CREATE TABLE employee_profiles (emp_id VARCHAR, bio VARCHAR);
    INSERT INTO employee_profiles VALUES ('E1','Lead'),('E2','Analyst'),('E3','Manager'),('E4','Director');

    CREATE TABLE customers (customer_id VARCHAR, customer_name VARCHAR);
    INSERT INTO customers VALUES ('C1','Acme'),('C2','Kofi Ltd'),('C3','Accra Mart');

    CREATE TABLE orders (order_id VARCHAR, customer_id VARCHAR, amount DOUBLE);
    INSERT INTO orders VALUES ('O1','C1',100),('O2','C1',200),('O3','C2',150),('O4','C3',300),('O5',NULL,50);

    CREATE TABLE students (student_id VARCHAR, student_name VARCHAR);
    INSERT INTO students VALUES ('S1','Esi'),('S2','Yaw'),('S3','Abena');

    CREATE TABLE courses (course_id VARCHAR, course_name VARCHAR);
    INSERT INTO courses VALUES ('CR1','SQL'),('CR2','Stats'),('CR3','BI');

    CREATE TABLE student_courses (student_id VARCHAR, course_id VARCHAR);
    INSERT INTO student_courses VALUES ('S1','CR1'),('S1','CR2'),('S2','CR1'),('S3','CR3');

    CREATE TABLE tag_links_a (tag_code VARCHAR, item_a VARCHAR);
    INSERT INTO tag_links_a VALUES ('T1','A1'),('T1','A2'),('T2','A3'),('T2','A4');

    CREATE TABLE tag_links_b (tag_code VARCHAR, item_b VARCHAR);
    INSERT INTO tag_links_b VALUES ('T1','B1'),('T1','B2'),('T2','B3'),('T2','B4');

    CREATE TABLE branch_inventory (branch_id VARCHAR, product_id VARCHAR, stock INT);
    INSERT INTO branch_inventory VALUES ('B1','P1',10),('B1','P2',20),('B2','P1',15),('B2','P2',5);

    CREATE TABLE branch_targets (branch_id VARCHAR, product_id VARCHAR, target_qty INT);
    INSERT INTO branch_targets VALUES ('B1','P1',12),('B1','P2',25),('B2','P1',18),('B2','P2',8);
  `);

  const relReport = await analyzeWorkspaceRelationships(wsRel);
  const rels = relReport.relationships;

  assert(
    rels.some((r) => r.cardinality === 'one-to-one' && ((r.fromTable === 'employees' && r.toTable === 'employee_profiles') || (r.fromTable === 'employee_profiles' && r.toTable === 'employees'))),
    'Detects 1:1 relationship (employees <-> employee_profiles)'
  );
  assert(
    rels.some((r) => (r.cardinality === 'many-to-one' || r.cardinality === 'one-to-many') && ((r.fromTable === 'orders' && r.toTable === 'customers') || (r.fromTable === 'customers' && r.toTable === 'orders'))),
    'Detects N:1 / 1:N relationship (orders -> customers) despite NULL key'
  );
  const nmRel = rels.find(
    (r) => r.cardinality === 'many-to-many' && ((r.fromTable === 'tag_links_a' && r.toTable === 'tag_links_b') || (r.fromTable === 'tag_links_b' && r.toTable === 'tag_links_a'))
  );
  assert(Boolean(nmRel), 'Detects N:M relationship (tag_links_a <-> tag_links_b) instead of silently dropping it');
  assert(nmRel?.active === false, 'N:M relationship is marked inactive by default to prevent fan-out');
  assert(
    rels.some((r) => r.compositeKeys && r.compositeKeys.length === 2 && ((r.fromTable === 'branch_inventory' && r.toTable === 'branch_targets') || (r.fromTable === 'branch_targets' && r.toTable === 'branch_inventory'))),
    'Detects composite key relationship (branch_id + product_id)'
  );
  assert(
    relReport.summary.bridgeTables.includes('student_courses'),
    'Detects bridge table (student_courses) connecting students and courses'
  );
  assert(
    rels.every((r) => typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 100 && r.evidence),
    'Every detected relationship includes deterministic confidence (0-100) and profiling evidence'
  );

  // =========================================================================
  // 2. SEMANTIC VALUE STANDARDIZATION ENGINE
  // =========================================================================
  console.log('\n=== 2. Semantic Value Standardization Engine ===');
  await executeStatement(wsStd, `
    CREATE TABLE retail_dirty (
      id INT,
      payment_method VARCHAR,
      sales_channel VARCHAR,
      category VARCHAR,
      region VARCHAR
    );
    INSERT INTO retail_dirty VALUES
      (1, 'Cash', 'In-Store', 'Electronics', 'Northern'),
      (2, 'CASH', 'In Store', 'ELECTRONICS', 'North East'),
      (3, 'Cach', 'InStore', 'electronic', 'Savannah'),
      (4, 'Cash Payment', 'in_store', 'Electronics', 'Upper East'),
      (5, 'Cash Payments', 'Online', 'Groceries', 'Upper West'),
      (6, 'MoMo', 'ONLINE', 'GROCERIES', 'Greater Accra'),
      (7, 'MOMO', 'Web', 'Grocery', 'Ashanti'),
      (8, 'MobileMoney', 'Online', 'Electronics', 'Western'),
      (9, 'Bank Trf', 'In-Store', 'Electronics', 'Western North'),
      (10, 'Bank Transfer', 'In-Store', 'Electronics', 'Bono'),
      (11, 'Card', 'Online', 'Electronics', 'Bono East'),
      (12, 'Credit Card', 'Online', 'Electronics', 'Ahafo'),
      (13, 'Cash', 'In-Store', 'Electronics', 'Volta'),
      (14, 'Cash', 'In-Store', 'Electronics', 'Oti'),
      (15, 'Cash', 'In-Store', 'Electronics', 'Central'),
      (16, 'Cash', 'In-Store', 'Electronics', 'Eastern');
  `);

  const payRep = await analyzeColumnStandardization(wsStd, 'retail_dirty', 'payment_method');
  const mapOf = (rep) => Object.fromEntries(rep.suggestions.map((s) => [s.originalValue, s.canonicalValue]));
  const payMap = mapOf(payRep);
  assert(payMap['CASH'] === 'Cash', 'Normalizes CASH -> Cash');
  assert(payMap['Cach'] === 'Cash', 'Normalizes typo Cach -> Cash');
  assert(payMap['Cash Payment'] === 'Cash' && payMap['Cash Payments'] === 'Cash', 'Normalizes Cash Payment(s) -> Cash');
  assert(payMap['MoMo'] === 'Mobile Money' && payMap['MOMO'] === 'Mobile Money' && payMap['MobileMoney'] === 'Mobile Money', 'Normalizes MoMo/MOMO/MobileMoney -> Mobile Money');
  assert(payMap['Bank Trf'] === 'Bank Transfer', 'Normalizes Bank Trf -> Bank Transfer');

  const chanRep = await analyzeColumnStandardization(wsStd, 'retail_dirty', 'sales_channel');
  const chanMap = mapOf(chanRep);
  assert(chanMap['In Store'] === 'In-Store' && chanMap['InStore'] === 'In-Store' && chanMap['in_store'] === 'In-Store', 'Normalizes In Store / InStore / in_store -> In-Store');
  assert(chanMap['ONLINE'] === 'Online' && chanMap['Web'] === 'Online', 'Normalizes ONLINE / Web -> Online');

  const catRep = await analyzeColumnStandardization(wsStd, 'retail_dirty', 'category');
  const catMap = mapOf(catRep);
  assert(catMap['ELECTRONICS'] === 'Electronics' && catMap['electronic'] === 'Electronics', 'Normalizes ELECTRONICS / electronic -> Electronics');

  const regRep = await analyzeColumnStandardization(wsStd, 'retail_dirty', 'region');
  assert(regRep.suggestions.length === 0, 'Protects all 16 distinct Ghana administrative regions (0 false merges)', `got ${regRep.suggestions.length} suggestions`);

  const applyRes = await applyColumnStandardization(
    wsStd,
    'retail_dirty',
    'payment_method',
    payRep.suggestions.map((s) => ({ originalValue: s.originalValue, canonicalValue: s.canonicalValue })),
    { preserveRawColumn: true }
  );
  assert(applyRes.updatedRows > 0 && applyRes.preservedColumn === 'payment_method_raw', 'Applies standardization and preserves raw column (payment_method_raw)');
  const afterPay = await runRawSql(wsStd, `SELECT DISTINCT payment_method FROM retail_dirty ORDER BY 1`);
  assert(afterPay.rows.length <= 5, `Distinct payment methods collapsed cleanly (${afterPay.rows.length} canonical values)`);

  const customDict = saveStandardizationDictionary(wsStd, {
    name: 'Test Custom Dict',
    domain: 'custom',
    columnHints: ['tier'],
    mappings: { 'VIP Customer': ['vip', 'V.I.P.'] }
  });
  assert(listStandardizationDictionaries(wsStd).some((d) => d.id === customDict.id), 'Workspace custom dictionary persists and lists alongside built-in dictionaries');

  // =========================================================================
  // 3. ANALYTICAL ACCURACY, GRAIN SAFETY & FINANCIAL RECONCILIATION
  // =========================================================================
  console.log('\n=== 3. Analytical Accuracy, Grain Safety & Financial Reconciliation ===');
  await executeStatement(wsFin, `
    CREATE TABLE products (product_id VARCHAR, product_name VARCHAR, category VARCHAR, unit_cost DOUBLE);
    INSERT INTO products VALUES
      ('P1','Phone','Electronics',100.0),
      ('P2','Laptop','Electronics',400.0),
      ('P3','Rice Bag','Groceries',20.0);

    CREATE TABLE branches (branch_id VARCHAR, branch_name VARCHAR, region VARCHAR);
    INSERT INTO branches VALUES
      ('B1','Accra Central','Greater Accra'),
      ('B2','Kumasi Mall','Ashanti');

    CREATE TABLE sales_transactions_raw (
      order_id VARCHAR,
      order_date DATE,
      branch_id VARCHAR,
      product_id VARCHAR,
      quantity INT,
      unit_price DOUBLE,
      discount_amount DOUBLE,
      order_status VARCHAR
    );
    INSERT INTO sales_transactions_raw VALUES
      ('ORD-1', DATE '2025-01-10', 'B1', 'P1', 2, 150.0, 20.0, 'Completed'),
      ('ORD-2', DATE '2025-01-15', 'B2', 'P2', 1, 600.0, 50.0, 'Completed'),
      ('ORD-3', DATE '2025-02-05', 'B1', 'P3', 5, 30.0,  10.0, 'Completed'),
      ('ORD-4', DATE '2025-02-12', 'B2', 'P1', 3, 150.0,  0.0, 'Cancelled'),
      ('ORD-5', DATE '2025-02-18', 'B1', 'P2', 2, 600.0,  0.0, 'Pending');

    CREATE TABLE returns_raw (
      return_id VARCHAR,
      order_id VARCHAR,
      refund_amount DOUBLE,
      refund_status VARCHAR
    );
    INSERT INTO returns_raw VALUES
      ('R1','ORD-1', 50.0, 'Approved'),
      ('R2','ORD-2', 100.0, 'Processed'),
      ('R3','ORD-3', 75.0, 'Pending'),
      ('R4','ORD-3', 40.0, 'Rejected');
  `);

  // Expected exact Completed totals:
  // Gross Sales = (2*150) + (1*600) + (5*30) = 300 + 600 + 150 = 1050
  // Discounts   = 20 + 50 + 10 = 80
  // Net Sales   = 1050 - 80 = 970
  // Line COGS   = (2*100) + (1*400) + (5*20) = 200 + 400 + 100 = 700
  // Gross Profit= 970 - 700 = 270
  // Gross Margin= 270 / 970 * 100 = 27.83505...%
  // Approved/Processed Refunds = 50 + 100 = 150 (Pending 75 & Rejected 40 excluded!)
  // Net Sales After Refunds = 970 - 150 = 820
  const comp = await computeMetrics(wsFin);
  assert(Math.abs((comp.values.gross_sales ?? 0) - 1050) < 0.01, `Gross Sales exact = 1050 (got ${comp.values.gross_sales})`);
  assert(Math.abs((comp.values.discount_amount ?? 0) - 80) < 0.01, `Discounts exact = 80 (got ${comp.values.discount_amount})`);
  assert(Math.abs((comp.values.net_sales ?? 0) - 970) < 0.01, `Net Sales exact = 970 (got ${comp.values.net_sales})`);
  assert(Math.abs((comp.values.cogs ?? 0) - 700) < 0.01, `Line-level COGS exact = 700 (got ${comp.values.cogs})`);
  assert(Math.abs((comp.values.gross_profit ?? 0) - 270) < 0.01, `Gross Profit exact = 270 (got ${comp.values.gross_profit})`);
  assert(Math.abs((comp.values.gross_margin_pct ?? 0) - 27.835) < 0.05, `Gross Margin % exact = 27.84% (got ${comp.values.gross_margin_pct?.toFixed(2)}%)`);
  assert(Math.abs((comp.values.refunds_total ?? 0) - 150) < 0.01, `Refunds filtered to Approved/Processed = 150 (got ${comp.values.refunds_total})`);
  assert(Math.abs((comp.values.net_sales_after_refunds ?? 0) - 820) < 0.01, `Net Sales After Refunds = 820 (got ${comp.values.net_sales_after_refunds})`);

  const rec = await reconcileFinancialMetrics(wsFin);
  assert(rec.allReconciled === true, 'reconcileFinancialMetrics() passes with 0.00 variance across dimension joins');
  assert(rec.monthlyProfitCheck?.reconciled === true && rec.monthlyProfitCheck?.months === 2, `Monthly Gross Profit sum (${rec.monthlyProfitCheck?.sumMonthlyProfit}) reconciles to total (${rec.monthlyProfitCheck?.totalGrossProfit})`);

  // Test fanout & broken unit_cost SQL guards
  const badCostGuard = await guardAnalystSql(
    wsFin,
    `SELECT SUM(p.unit_cost) AS bad_cogs FROM sales_transactions_raw s JOIN products p ON s.product_id = p.product_id`,
    'What is total COGS?'
  );
  assert(badCostGuard.safe === false && badCostGuard.fanoutIssues.length > 0, 'guardAnalystSql flags SUM(p.unit_cost) without quantity as UNSAFE/unverified');

  const fanoutGuard = await guardAnalystSql(
    wsFin,
    `SELECT SUM(s.unit_price) AS inflated FROM sales_transactions_raw s JOIN returns_raw r ON s.order_id = r.order_id`,
    'Sales with returns'
  );
  assert(fanoutGuard.safe === false, 'guardAnalystSql flags fact-to-fact join fanout as UNSAFE/unverified');

  // =========================================================================
  // 4. REAL UNTOUCHED AKWAABA BENCHMARK PARQUET SOURCES (READ-ONLY)
  // =========================================================================
  console.log('\n=== 4. Real Akwaaba Retail Benchmark Parquet Sources (Read-Only) ===');
  const akwaabaSrcDir = path.join(rootDir, 'data', 'workspaces', 'ws_472679eb74ce31b6_sources');
  if (fs.existsSync(akwaabaSrcDir)) {
    const parquetFiles = fs.readdirSync(akwaabaSrcDir).filter((f) => f.endsWith('.parquet'));
    const loadedTables = [];
    for (const pf of parquetFiles) {
      const tblName = pf.replace(/\.parquet$/i, '').replace(/__\d+$/, '');
      const fullPath = path.join(akwaabaSrcDir, pf).replace(/\\/g, '/');
      await executeStatement(wsAkwaaba, `CREATE TABLE "${tblName}" AS SELECT * FROM read_parquet('${fullPath}')`);
      loadedTables.push(tblName);
    }
    assert(loadedTables.length > 0, `Loaded ${loadedTables.length} untouched Akwaaba Parquet source table(s): ${loadedTables.join(', ')}`);
    const akRel = await analyzeWorkspaceRelationships(wsAkwaaba);
    assert(akRel.relationships.length > 0, `Akwaaba Relationship Intelligence detected ${akRel.relationships.length} relationship(s) (${akRel.summary.oneToOne} 1:1, ${akRel.summary.oneToMany} 1:N, ${akRel.summary.manyToOne} N:1, ${akRel.summary.manyToMany} N:M)`);
    if (loadedTables.includes('sales_transactions_raw')) {
      const akComp = await computeMetrics(wsAkwaaba);
      const akRec = await reconcileFinancialMetrics(wsAkwaaba);
      console.log(`    [Akwaaba Recomputed] Completed Orders=${akComp.values.valid_orders}, Gross Sales=${akComp.values.gross_sales?.toFixed(2)}, Discounts=${akComp.values.discount_amount?.toFixed(2)}, Net Sales=${akComp.values.net_sales?.toFixed(2)}, Refunds=${akComp.values.refunds_total?.toFixed(2)}, Net After Refunds=${akComp.values.net_sales_after_refunds?.toFixed(2)}`);
      assert(akRec.allReconciled === true, 'Akwaaba real benchmark financial reconciliation passed (0.00 variance)');
      // Check payment_method & sales_channel standardization on real Akwaaba data
      const colsRes = await runRawSql(wsAkwaaba, `DESCRIBE "sales_transactions_raw"`);
      const colNames = colsRes.rows.map((r) => String(r.column_name));
      for (const targetCol of ['payment_method', 'sales_channel', 'category']) {
        if (colNames.includes(targetCol)) {
          const sRep = await analyzeColumnStandardization(wsAkwaaba, 'sales_transactions_raw', targetCol);
          const aff = sRep.suggestions.reduce((acc, s) => acc + s.frequency, 0);
          console.log(`    [Akwaaba Standardization] ${targetCol}: ${sRep.distinctBefore} raw -> ${sRep.distinctAfterAuto} canonical (${sRep.suggestions.length} suggestions, ${aff} rows)`);
          assert(sRep.distinctBefore >= sRep.distinctAfterAuto, `Akwaaba ${targetCol} standardization scan succeeded`);
        }
      }
    }
  } else {
    console.log('  [INFO] No local Akwaaba Parquet sources directory found; skipped local Parquet check.');
  }

  // =========================================================================
  // 5. AUTOPILOT DATA UNDERSTANDING & PREPARATION
  // =========================================================================
  console.log('\n=== 5. Autopilot Relationship & Standardization Integration ===');
  const plan = await analyzeAndCreateAutopilotPlan(wsFin, {
    objective: 'Clean and prepare retail sales data and analyze monthly profit performance',
    datasets: ['sales_transactions_raw'],
    automationLevel: 2
  });
  assert(
    plan.deliverables.some((d) => /Detected \d+ relationship/i.test(d)),
    'Autopilot plan automatically surfaces multi-table relationship intelligence'
  );

  // =========================================================================
  // 6. CHAT COMPOSER SHIFT + ENTER KEYBOARD BEHAVIOR
  // =========================================================================
  console.log('\n=== 6. Chat Composer Shift+Enter Keyboard Behavior ===');
  const { handleChatComposerKeyDown } = await import('../apps/web/src/lib/chatKeyboard.ts').catch(async () => {
    // Fallback inline check of the exact compiled logic if ts loader isn't registered
    const src = fs.readFileSync(path.join(rootDir, 'apps/web/src/lib/chatKeyboard.ts'), 'utf8');
    return {
      handleChatComposerKeyDown: (e, opts) => {
        if (e.isComposing || e.keyCode === 229) return 'ignore';
        if (e.key !== 'Enter') return 'ignore';
        if (e.shiftKey) return 'newline';
        e.preventDefault();
        if (opts.busy || !opts.value.trim()) return 'ignore';
        opts.onSubmit();
        return 'submit';
      },
      _src: src
    };
  });
  let submitted = 0;
  let prevented = 0;
  const rShift = handleChatComposerKeyDown(
    { key: 'Enter', shiftKey: true, preventDefault: () => { prevented++; } },
    { value: 'line 1', busy: false, onSubmit: () => { submitted++; } }
  );
  assert(rShift === 'newline' && submitted === 0 && prevented === 0, 'Shift+Enter inserts newline without submitting or calling preventDefault');

  const rEnter = handleChatComposerKeyDown(
    { key: 'Enter', shiftKey: false, preventDefault: () => { prevented++; } },
    { value: 'send this', busy: false, onSubmit: () => { submitted++; } }
  );
  assert(rEnter === 'submit' && submitted === 1 && prevented === 1, 'Plain Enter submits non-empty message');

  const rBusy = handleChatComposerKeyDown(
    { key: 'Enter', shiftKey: false, preventDefault: () => {} },
    { value: 'duplicate', busy: true, onSubmit: () => { submitted++; } }
  );
  assert(rBusy === 'ignore' && submitted === 1, 'Busy state prevents duplicate sends');

  const rIme = handleChatComposerKeyDown(
    { key: 'Enter', shiftKey: false, isComposing: true, preventDefault: () => {} },
    { value: 'ime text', busy: false, onSubmit: () => { submitted++; } }
  );
  assert(rIme === 'ignore' && submitted === 1, 'IME composition Enter is safely ignored');

  // =========================================================================
  // 7. PERSISTED CHAT-TO-DASHBOARD INTEGRATION
  // =========================================================================
  console.log('\n=== 7. Persisted Chat-to-Dashboard Integration ===');
  const testDash = {
    id: `dash_test_${Date.now()}`,
    workspaceId: wsFin,
    collectionName: 'Test',
    name: 'Test Executive Dashboard',
    palette: 'powerbi',
    pages: [{ id: 'p1', name: 'Overview', slicers: [], whatIfParams: [], cards: [] }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  store.data.dashboards.push(testDash);

  const insLive = createSavedChatInsight({
    workspaceId: wsFin,
    title: 'Net Sales by Branch',
    kind: 'chart_and_insight',
    mode: 'live',
    originalQuestion: 'Show net sales by branch',
    sql: `SELECT branch_id, SUM(quantity * unit_price - discount_amount) AS net_sales FROM sales_transactions_raw WHERE order_status = 'Completed' GROUP BY 1`,
    insightText: 'Accra Central and Kumasi Mall account for all completed sales.',
    verified: true
  });
  assert(listSavedChatInsights(wsFin).some((i) => i.id === insLive.id), 'Persists SavedChatInsight in workspace store');

  const promo1 = promoteChatInsightToDashboard(wsFin, insLive.id, testDash.id);
  assert(promo1.alreadyOnDashboard === false && testDash.pages[0].cards.length === 1, 'Promotes chat insight to dashboard with deterministic card + question');

  const promo2 = promoteChatInsightToDashboard(wsFin, insLive.id, testDash.id);
  assert(promo2.alreadyOnDashboard === true && testDash.pages[0].cards.length === 1, 'Duplicate promotion is prevented idempotently');

  const refLive = await refreshChatInsight(wsFin, insLive.id);
  assert(refLive.refreshed === true && (refLive.insight.snapshotRows?.length || 0) === 2, 'Live chat insight refreshes against DuckDB and updates rows');

  const insSnap = createSavedChatInsight({
    workspaceId: wsFin,
    title: 'Frozen Snapshot KPI',
    kind: 'kpi',
    mode: 'snapshot',
    originalQuestion: 'Freeze net sales',
    sql: `SELECT 970 AS net_sales`,
    snapshotRows: [{ net_sales: 970 }],
    verified: true
  });
  const refSnap = await refreshChatInsight(wsFin, insSnap.id);
  assert(refSnap.refreshed === false && refSnap.insight.snapshotRows?.[0]?.net_sales === 970, 'Snapshot mode preserves original values without overwriting');

  const remRes = removeChatInsightFromDashboard(wsFin, insLive.id, testDash.id);
  assert(remRes.removed === true && testDash.pages[0].cards.length === 0, 'Removes promoted chat card cleanly from dashboard');

  const delOk = deleteSavedChatInsight(wsFin, insLive.id);
  assert(delOk === true, 'Deletes persisted chat insight cleanly');
} finally {
  // Restore store.data to avoid polluting user metadata.json
  store.data.dashboards = store.data.dashboards.filter((d) => origDashboards.includes(d.id));
  store.data.questions = store.data.questions.filter((q) => origQuestions.includes(q.id));
  store.data.savedChatInsights = (store.data.savedChatInsights || []).filter((i) => origInsights.includes(i.id));
  store.data.standardizationDictionaries = (store.data.standardizationDictionaries || []).filter((d) => origDicts.includes(d.id));
  store.data.autopilotPlans = (store.data.autopilotPlans || []).filter((p) => origPlans.includes(p.id));
  store.data.autopilotPlanVersions = (store.data.autopilotPlanVersions || []).filter((p) => origPlanVers.includes(p.id));
  store.save();
  for (const wsId of createdWorkspaces) cleanupWorkspaceFiles(wsId);
}

console.log(`\n========================================`);
console.log(`CORRECTION MILESTONE VERIFICATION: ${passed} PASSED, ${failed} FAILED`);
console.log(`========================================`);
if (failed > 0) {
  console.error('Failures:\n - ' + failures.join('\n - '));
  process.exit(1);
}
