/**
 * WonderTech BI — Phase 3C Verification: Executable DAG Pipeline Engine
 */
import fs from 'node:fs';
import { executeStatement, runRawSql } from '../apps/api/dist/duckdb.js';
import { getWorkspaceDbPath, store } from '../apps/api/dist/store.js';
import {
  createPipeline,
  executePipeline,
  listPipelineVersions,
  previewPipelineNode,
  revertPipelineToVersion,
  updatePipeline,
  validatePipelineGraph
} from '../apps/api/dist/pipelineEngine.js';

let passed = 0;
let failed = 0;
const check = (label, cond, detail = '') => {
  if (cond) {
    console.log(`  [PASS] ${label}${detail ? ` — ${detail}` : ''}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
};

const wsId = `ws_test_p3_pipe_${Date.now()}`;

try {
  console.log('\n=== Phase 3C: Executable DAG Pipeline Verification ===\n');

  await executeStatement(
    wsId,
    `CREATE TABLE raw_orders (order_id INTEGER, cust_id VARCHAR, amount DOUBLE, qty INTEGER);
     INSERT INTO raw_orders VALUES
       (1, 'C1', 100.0, 2),
       (1, 'C1', 100.0, 2),
       (2, 'C2', 250.0, 1),
       (3, 'C1', 50.0,  3);

     CREATE TABLE raw_customers (cust_id VARCHAR, region VARCHAR);
     INSERT INTO raw_customers VALUES ('C1', 'North'), ('C2', 'South');`
  );

  // 1. DAG Validation: Cycle detection & missing inputs
  const cyclic = validatePipelineGraph(
    [
      { id: 'a', type: 'dedupe', label: 'A', config: {}, position: { x: 0, y: 0 } },
      { id: 'b', type: 'dedupe', label: 'B', config: {}, position: { x: 100, y: 0 } }
    ],
    [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'a' }
    ]
  );
  check('Rejects cyclic DAG with CYCLE_DETECTED', !cyclic.valid && cyclic.issues.some((i) => i.code === 'CYCLE_DETECTED'));

  const missingIn = validatePipelineGraph(
    [{ id: 'j1', type: 'join', label: 'Join', config: { joinType: 'LEFT', keys: [{ leftColumn: 'a', rightColumn: 'a' }] }, position: { x: 0, y: 0 } }],
    []
  );
  check('Rejects join node with missing inputs', !missingIn.valid && missingIn.issues.some((i) => i.code === 'MISSING_INPUT'));

  // 2. Branching & Merging DAG Execution
  const pipe = await createPipeline(wsId, {
    name: 'Orders + Customers Branch-Merge DAG',
    nodes: [
      { id: 'src_ord', type: 'source_table', label: 'Orders', config: { tableName: 'raw_orders' }, position: { x: 0, y: 0 } },
      { id: 'src_cust', type: 'source_table', label: 'Customers', config: { tableName: 'raw_customers' }, position: { x: 0, y: 150 } },
      { id: 'dedupe_ord', type: 'dedupe', label: 'Dedupe Orders', config: { keys: ['order_id'] }, position: { x: 200, y: 0 } },
      { id: 'calc_rev', type: 'calculated_column', label: 'Calc Total', config: { outputColumn: 'line_total', expression: 'amount * qty' }, position: { x: 400, y: 0 } },
      { id: 'join_oc', type: 'join', label: 'Join Region', config: { joinType: 'LEFT', keys: [{ leftColumn: 'cust_id', rightColumn: 'cust_id' }] }, position: { x: 600, y: 75 } },
      { id: 'agg_reg', type: 'aggregate', label: 'Sum by Region', config: { groupBy: ['region'], aggregations: [{ column: 'line_total', fn: 'SUM', alias: 'total_rev' }] }, position: { x: 800, y: 75 } },
      { id: 'out_reg', type: 'output_table', label: 'Publish Regional Revenue', config: { tableName: 'regional_revenue_dag' }, position: { x: 1000, y: 75 } }
    ],
    edges: [
      { id: 'e1', source: 'src_ord', target: 'dedupe_ord', targetPort: 'in' },
      { id: 'e2', source: 'dedupe_ord', target: 'calc_rev', targetPort: 'in' },
      { id: 'e3', source: 'calc_rev', target: 'join_oc', targetPort: 'left' },
      { id: 'e4', source: 'src_cust', target: 'join_oc', targetPort: 'right' },
      { id: 'e5', source: 'join_oc', target: 'agg_reg', targetPort: 'in' },
      { id: 'e6', source: 'agg_reg', target: 'out_reg', targetPort: 'in' }
    ]
  });

  // 3. Intermediate Node Preview (without mutating live workspace)
  const prev = await previewPipelineNode(wsId, pipe.id, 'calc_rev');
  check('Intermediate node preview returns exact rowCount=3 and added line_total column',
    prev.inputRowCount === 3 && prev.outputRowCount === 3 && prev.addedColumns.includes('line_total')
  );

  // 4. Full DAG Execution
  const run = await executePipeline(wsId, pipe.id, { triggeredBy: 'test@wondertech.bi' });
  check('Full branching+merging DAG executes and publishes output', run.status === 'succeeded' && run.publishedOutputs.length === 1);

  // Verify exact regional totals: North = (100*2) + (50*3) = 350, South = 250*1 = 250
  const outRows = (await runRawSql(wsId, 'SELECT region, total_rev FROM regional_revenue_dag ORDER BY region')).rows;
  check('Published output matches exact independent reference math (North=350, South=250)',
    outRows.length === 2 && Number(outRows[0].total_rev) === 350 && Number(outRows[1].total_rev) === 250,
    JSON.stringify(outRows)
  );

  // 5. Failure handling: broken expression must NOT publish partial output
  const badPipe = await createPipeline(wsId, {
    name: 'Failing Pipeline',
    nodes: [
      { id: 's1', type: 'source_table', label: 'Orders', config: { tableName: 'raw_orders' }, position: { x: 0, y: 0 } },
      { id: 'bad_calc', type: 'calculated_column', label: 'Broken Calc', config: { outputColumn: 'x', expression: 'non_existent_col + 1' }, position: { x: 200, y: 0 } },
      { id: 'bad_out', type: 'output_table', label: 'Should Not Publish', config: { tableName: 'never_published_tbl' }, position: { x: 400, y: 0 } }
    ],
    edges: [
      { id: 'e1', source: 's1', target: 'bad_calc' },
      { id: 'e2', source: 'bad_calc', target: 'bad_out' }
    ]
  });
  const badRun = await executePipeline(wsId, badPipe.id);
  const existsBad = Number((await runRawSql(wsId, "SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema='main' AND table_name='never_published_tbl'")).rows[0].c);
  check('Failed pipeline stops safely and does NOT publish partial output',
    badRun.status === 'failed' && badRun.publishedOutputs.length === 0 && existsBad === 0
  );

  // 6. Cooperative Cancellation
  const cancelRun = await executePipeline(wsId, pipe.id, { preCancelForTest: true });
  check('Cancelled pipeline halts cleanly with status="cancelled" and zero published outputs',
    cancelRun.status === 'cancelled' && cancelRun.publishedOutputs.length === 0
  );

  // 7. Versioning & Revert
  await updatePipeline(wsId, pipe.id, { name: 'Renamed v2 Pipeline', changeNote: 'Test rename' });
  const vers = listPipelineVersions(wsId, pipe.id);
  check('Pipeline versioning preserves immutable v1 and v2 snapshots', vers.length === 2 && vers[0].version === 2 && vers[1].version === 1);
  const reverted = await revertPipelineToVersion(wsId, pipe.id, 1);
  check('Revert restores v1 name as new v3 version', reverted?.version === 3 && reverted?.name === 'Orders + Customers Branch-Merge DAG');

  console.log(`\n=== Phase 3C Pipelines Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
} finally {
  store.data.pipelines = (store.data.pipelines || []).filter((p) => p.workspaceId !== wsId);
  store.data.pipelineVersions = (store.data.pipelineVersions || []).filter((v) => v.workspaceId !== wsId);
  store.data.pipelineRuns = (store.data.pipelineRuns || []).filter((r) => r.workspaceId !== wsId);
  store.data.datasetLineage = (store.data.datasetLineage || []).filter((l) => l.workspaceId !== wsId);
  if (store.data.sourceVault) delete store.data.sourceVault[wsId];
  store.save();
  const dbPath = getWorkspaceDbPath(wsId);
  for (const p of [dbPath, `${dbPath}.wal`]) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
  }
  try { fs.rmSync(dbPath.replace(/\.duckdb$/, '_sources'), { recursive: true, force: true }); } catch { /* ignore */ }
}
process.exit(failed > 0 ? 1 : 0);
