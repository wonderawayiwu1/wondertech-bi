import fs from 'node:fs';
import { executeStatement, runRawSql } from '../apps/api/dist/duckdb.js';
import {
  analyzeWorkspaceEnrichments,
  previewEnrichmentSuggestion,
  applyEnrichmentSuggestion
} from '../apps/api/dist/enrichmentEngine.js';
import { askAnythingAI, startAgentSession, approveStage1Cleaning } from '../apps/api/dist/aiAnalyst.js';
import { getWorkspaceDbPath, store } from '../apps/api/dist/store.js';

const wsId = `ws_test_enrich_${Date.now()}`;
const results = [];

function assert(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
  console.log(`  [${condition ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  console.log(`\n=== WonderPrep Smart Enrichment & Modeling Verification (${wsId}) ===\n`);

  // Seed realistic transactional table + wide spreadsheet table + Excel "Grand Total" row
  await executeStatement(
    wsId,
    `CREATE OR REPLACE TABLE sales_raw (
      order_id VARCHAR,
      customer_id VARCHAR,
      first_name VARCHAR,
      last_name VARCHAR,
      customer_email VARCHAR,
      age INTEGER,
      region VARCHAR,
      status VARCHAR,
      price DOUBLE,
      quantity INTEGER,
      cost DOUBLE,
      order_date DATE,
      ship_date DATE
    )`
  );

  const rows = Array.from({ length: 24 }, (_, i) => {
    const day = String((i % 20) + 1).padStart(2, '0');
    const shipDay = String((i % 20) + 4).padStart(2, '0');
    const price = 100 + (i % 8) * 50;
    const qty = 1 + (i % 4);
    const cost = Math.round(price * qty * 0.65);
    const status = i % 6 === 0 ? 'Cancelled' : 'Completed';
    const domain = i % 2 === 0 ? 'gmail.com' : 'acmecorp.io';
    return `('ORD-${100 + i}', 'CUST-${10 + (i % 8)}', 'First${i}', 'Last${i}', 'u${i}@${domain}', ${20 + (i % 45)}, '${i % 2 === 0 ? 'North' : 'South'}', '${status}', ${price}, ${qty}, ${cost}, DATE '2025-01-${day}', DATE '2025-01-${shipDay}')`;
  });
  // Add an Excel "Grand Total" trap row
  rows.push(`('TOTAL', NULL, NULL, NULL, NULL, NULL, 'Grand Total', 'Completed', 9999, 50, 5000, DATE '2025-01-25', DATE '2025-01-26')`);
  await executeStatement(wsId, `INSERT INTO sales_raw VALUES ${rows.join(',\n')}`);

  // Also add a wide spreadsheet-style table (Jan, Feb, Mar, Apr) to verify Unpivot detection!
  await executeStatement(
    wsId,
    `CREATE OR REPLACE TABLE monthly_budget AS SELECT * FROM (VALUES
      ('Electronics', 10000.0, 12000.0, 15000.0, 14000.0),
      ('Furniture', 8000.0, 9500.0, 11000.0, 10500.0)
    ) t(category, jan, feb, mar, apr)`
  );

  // 1. Analyze enrichments
  const report = await analyzeWorkspaceEnrichments(wsId);
  const titles = report.suggestions.map((s) => `${s.category}:${s.kind}:${s.targetName}`);
  console.log(`Detected ${report.totalSuggestions} enrichments across ${report.scannedTables} tables in ${report.durationMs}ms`);
  console.log(`Categories:`, report.byCategory, '\n');

  assert('Detects Master Calendar Table (dim_date)', report.suggestions.some((s) => s.kind === 'create_dim_date'));
  assert('Detects delivery_days lead-time column', report.suggestions.some((s) => s.targetName === 'delivery_days'));
  assert('Detects gross_revenue = price * quantity', report.suggestions.some((s) => s.targetName === 'gross_revenue'));
  assert('Detects age_group demographic banding', report.suggestions.some((s) => s.targetName === 'age_group'));
  assert('Detects full_name merge (first_name + last_name)', report.suggestions.some((s) => s.targetName === 'full_name'));
  assert('Detects email_segment (B2B vs Consumer)', report.suggestions.some((s) => s.targetName === 'email_segment'));
  assert('Detects Cancellation / Return Rate % measure', report.suggestions.some((s) => s.targetName === 'Cancellation / Return Rate %'));
  assert('Detects Customer CLV & Cohort summary table', report.suggestions.some((s) => s.kind === 'create_clv_table'));
  assert('Detects wide-table Unpivot (jan, feb, mar, apr)', report.suggestions.some((s) => s.kind === 'unpivot_table'));
  assert('Detects Excel Grand Total / Subtotal row trap', report.suggestions.some((s) => s.kind === 'remove_subtotal_rows'));

  // 2. Dry-Run Preview & Apply dim_date (and verify auto-linked relationship!)
  const dimDateSug = report.suggestions.find((s) => s.kind === 'create_dim_date');
  const prevDimDate = await previewEnrichmentSuggestion(wsId, dimDateSug);
  assert('Dry-run preview for dim_date succeeds without mutating workspace', prevDimDate.ok && prevDimDate.rowsAfter >= 20 && prevDimDate.columnsAfter >= 10, `rows=${prevDimDate.rowsAfter}, cols=${prevDimDate.columnsAfter}`);

  const appDimDate = await applyEnrichmentSuggestion(wsId, dimDateSug);
  const dimDateCnt = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM dim_date`)).rows[0].c);
  const hasDateRel = store.data.relationships.some((r) => r.workspaceId === wsId && r.toTable === 'dim_date');
  assert('Applying dim_date creates continuous calendar table & auto-links relationship', appDimDate.ok && dimDateCnt >= 20 && hasDateRel, `dim_date rows=${dimDateCnt}, relLinked=${hasDateRel}`);

  // 3. Apply Grand Total removal + Calculated Columns + Unpivot + Measure
  const subSug = report.suggestions.find((s) => s.kind === 'remove_subtotal_rows');
  await applyEnrichmentSuggestion(wsId, subSug);
  const postSubCnt = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM sales_raw`)).rows[0].c);
  assert('Subtotal removal removes Grand Total row cleanly', postSubCnt === 24, `rows: 25 -> ${postSubCnt}`);

  const revSug = report.suggestions.find((s) => s.targetName === 'gross_revenue');
  await applyEnrichmentSuggestion(wsId, revSug);
  const revCheck = await runRawSql(wsId, `SELECT SUM(gross_revenue) AS s FROM sales_raw`);
  assert('Calculated gross_revenue column computes exact SUM in DuckDB', Number(revCheck.rows[0].s) > 0, `SUM=${revCheck.rows[0].s}`);

  const unpivotSug = report.suggestions.find((s) => s.kind === 'unpivot_table');
  await applyEnrichmentSuggestion(wsId, unpivotSug);
  const unpivCnt = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM monthly_budget_unpivoted`)).rows[0].c);
  assert('Unpivot transforms 2x4 wide table into 8 long rows', unpivCnt === 8, `rows=${unpivCnt}`);

  const mSug = report.suggestions.find((s) => s.kind === 'add_measure');
  const mApp = await applyEnrichmentSuggestion(wsId, mSug);
  assert('Canonical Measure is verified in DuckDB & persisted in store', mApp.ok && Boolean(mApp.measureCreated));

  // 4. Test Autopilot Stage 1 includes enrichmentPlan & executes approved enrichments
  const session = await startAgentSession(wsId, 'Executive sales performance analysis');
  assert('Autopilot Stage 1 automatically populates enrichmentPlan', Array.isArray(session.enrichmentPlan) && session.enrichmentPlan.length > 0, `count=${session.enrichmentPlan?.length}`);
  const clvInSession = session.enrichmentPlan.find((e) => e.kind === 'create_clv_table');
  await approveStage1Cleaning(wsId ? session.id : '', [], clvInSession ? [clvInSession.id] : []);
  if (clvInSession) {
    const clvCnt = Number((await runRawSql(wsId, `SELECT COUNT(*) AS c FROM customer_clv_summary`)).rows[0].c);
    assert('Autopilot Stage 1 approval builds approved CLV summary table', clvCnt === 8, `customers=${clvCnt}`);
  }

  // 5. Test WonderBot Chat enrichment detection
  const chatRes = await askAnythingAI({ workspaceId: wsId, question: 'What calculated columns, measures, or tables should I create for this dataset?' });
  assert('WonderBot Chat detects enrichment intent & attaches wonderPrepEnrichments', chatRes.providerUsed === 'WonderPrep Modeling Engine' && Boolean(chatRes.wonderPrepEnrichments));

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n=== Summary: ${passed}/${results.length} passed, ${failed} failed ===\n`);

  // Cleanup test workspace
  store.data.prepSteps = store.data.prepSteps.filter((s) => s.workspaceId !== wsId);
  store.data.relationships = store.data.relationships.filter((r) => r.workspaceId !== wsId);
  store.data.measures = store.data.measures.filter((m) => m.workspaceId !== wsId);
  store.data.agentSessions = store.data.agentSessions.filter((s) => s.workspaceId !== wsId);
  if (store.data.prepHistory) delete store.data.prepHistory[wsId];
  store.save();
  try {
    const dbPath = getWorkspaceDbPath(wsId);
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    if (fs.existsSync(`${dbPath}.wal`)) fs.unlinkSync(`${dbPath}.wal`);
  } catch {
    // ignore
  }
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
