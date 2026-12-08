/**
 * WonderTech BI — Phase 3D/E Verification: SourceVault Lineage, Reproducibility,
 * Autopilot DAG Generation & Stale-Plan Detection
 */
import fs from 'node:fs';
import { executeStatement, runRawSql } from '../apps/api/dist/duckdb.js';
import { getWorkspaceDbPath, store } from '../apps/api/dist/store.js';
import { computeTableFingerprint, getVaultEntry } from '../apps/api/dist/sourceVault.js';
import {
  checkPipelineStaleness,
  executePipeline,
  generateAutopilotPipeline,
  listDatasetLineage,
  updatePipeline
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

const wsId = `ws_test_p3_lin_${Date.now()}`;

try {
  console.log('\n=== Phase 3D/E: Lineage, Reproducibility, Autopilot DAG & Stale-Plan Verification ===\n');

  await executeStatement(
    wsId,
    `CREATE TABLE messy_sales (id INTEGER, customer VARCHAR, amount DOUBLE);
     INSERT INTO messy_sales VALUES
       (1, '  Acme Corp  ', 100.0),
       (1, '  Acme Corp  ', 100.0),
       (2, 'Beta LLC',      200.0);`
  );

  const origFp = await computeTableFingerprint(wsId, 'messy_sales');

  // 1. Autopilot generates real validated DAG from profiling & audit
  const auto = await generateAutopilotPipeline(wsId, 'messy_sales', { outputTable: 'messy_sales_clean' });
  check('Autopilot generates valid DAG with dedupe + normalize_text + output nodes',
    auto.validation.valid &&
    auto.pipeline.origin === 'autopilot' &&
    auto.pipeline.nodes.some((n) => n.type === 'dedupe' && n.destructive) &&
    auto.pipeline.nodes.some((n) => n.type === 'normalize_text')
  );
  check('Autopilot provides per-node explanations with destructive flags', auto.explanations.length === auto.pipeline.nodes.length);

  // 2. Execute Autopilot DAG -> verify SourceVault original untouched + Lineage recorded
  const run1 = await executePipeline(wsId, auto.pipeline.id, { triggeredBy: 'autopilot' });
  check('Autopilot DAG executes cleanly and publishes messy_sales_clean (2 rows)',
    run1.status === 'succeeded' && run1.publishedOutputs[0]?.rowCount === 2
  );

  const afterFp = await computeTableFingerprint(wsId, 'messy_sales');
  check('Original source table remains bit-for-bit untouched after DAG execution',
    origFp.checksum === afterFp.checksum && afterFp.rowCount === 3
  );

  const vault = getVaultEntry(wsId, 'messy_sales');
  check('SourceVault preserves immutable Parquet copy with SHA-256 checksum and version',
    Boolean(vault && vault.kind === 'parquet' && vault.checksum && vault.checksum.length === 64 && vault.version === 1)
  );

  const lineage = listDatasetLineage(wsId, 'messy_sales_clean');
  check('DatasetLineageRecord links output to source checksum, pipeline version, execution ID, and reproducible=true',
    lineage.length === 1 &&
    lineage[0].pipelineId === auto.pipeline.id &&
    lineage[0].pipelineVersion === auto.pipeline.version &&
    lineage[0].executionId === run1.id &&
    lineage[0].reproducible === true &&
    lineage[0].sources[0]?.checksum === vault?.checksum
  );

  // 3. Reproducibility: repeated execution on unchanged source produces identical output checksum
  const outFp1 = await computeTableFingerprint(wsId, 'messy_sales_clean');
  await executePipeline(wsId, auto.pipeline.id, { triggeredBy: 'repro_check' });
  const outFp2 = await computeTableFingerprint(wsId, 'messy_sales_clean');
  check('Repeated execution produces identical deterministic output checksum', outFp1.checksum === outFp2.checksum);

  // 4. Stale-Plan Detection: mutating source table invalidates plan and blocks execution
  await executeStatement(wsId, `INSERT INTO messy_sales VALUES (3, 'Gamma Inc', 300.0);`);
  const staleness = await checkPipelineStaleness(wsId, auto.pipeline.id);
  check('Stale-plan detector flags data change when source table mutates',
    staleness.isStale && staleness.sourceDiffs[0]?.status === 'data_changed'
  );

  let staleBlocked = false;
  try {
    await executePipeline(wsId, auto.pipeline.id);
  } catch (err) {
    staleBlocked = /stale/i.test(err instanceof Error ? err.message : String(err));
  }
  check('Stale pipeline execution is blocked until revalidated/reapproved', staleBlocked);

  // Revalidate/refresh snapshot -> execution succeeds again with 3 clean rows
  await updatePipeline(wsId, auto.pipeline.id, { refreshSnapshots: true, changeNote: 'Reapproved after source update' });
  const run3 = await executePipeline(wsId, auto.pipeline.id);
  check('After snapshot refresh/reapproval, pipeline executes cleanly (3 rows)',
    run3.status === 'succeeded' && run3.publishedOutputs[0]?.rowCount === 3
  );

  const cleanRows = (await runRawSql(wsId, 'SELECT customer FROM messy_sales_clean ORDER BY id')).rows;
  check('Trimmed customer value verified ("Acme Corp")', cleanRows[0]?.customer === 'Acme Corp');

  console.log(`\n=== Phase 3D/E Lineage & Autopilot Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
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
