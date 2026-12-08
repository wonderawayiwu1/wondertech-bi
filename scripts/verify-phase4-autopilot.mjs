/**
 * WonderTech BI — Phase 4 Verification:
 * Intelligent Autopilot, Editable Plans, Automation Policies (Levels 1–4),
 * Approval Workflows, Stale-Plan Detection, DAG Execution & Post-Execution Verification
 */
import fs from 'node:fs';
import { executeStatement, runRawSql } from '../apps/api/dist/duckdb.js';
import { getWorkspaceDbPath, store } from '../apps/api/dist/store.js';
import { createValidationRule, deleteValidationRule } from '../apps/api/dist/validationEngine.js';
import {
  createPolicy,
  evaluateOperationPolicy,
  updatePolicy
} from '../apps/api/dist/autopilotPolicyEngine.js';
import {
  analyzeAndCreateAutopilotPlan,
  approveAutopilotPlan,
  checkAutopilotPlanStaleness,
  executeAutopilotPlan,
  getAutopilotPlan,
  listAutopilotPlanVersions,
  rejectAutopilotPlan,
  updateAutopilotPlan,
  validateAutopilotPlanSteps
} from '../apps/api/dist/autopilotEngine.js';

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

const wsId = `ws_test_p4_${Date.now()}`;
const otherWsId = `ws_test_p4_other_${Date.now()}`;
const createdRuleIds = [];

try {
  console.log('\n=== 1. Automation Policy Engine (Levels 1–4, Conflicts, Expiration, Isolation) ===\n');

  // Level 1 blocks automatic data changes, allows profiling
  const l1Prof = evaluateOperationPolicy({ workspaceId: wsId, operation: 'profile', requestedLevel: 1 });
  const l1Dedupe = evaluateOperationPolicy({ workspaceId: wsId, operation: 'dedupe', requestedLevel: 1, destructive: true });
  check('Level 1 allows read-only profiling automatically', l1Prof.allowed && !l1Prof.requiresApproval);
  check('Level 1 prohibits automatic data-changing dedupe', !l1Dedupe.allowed && l1Dedupe.decision === 'prohibited');

  // Level 2 requires approval for reversible & explicit approval for destructive
  const l2Norm = evaluateOperationPolicy({ workspaceId: wsId, operation: 'normalize_text', requestedLevel: 2 });
  const l2Dedupe = evaluateOperationPolicy({ workspaceId: wsId, operation: 'dedupe', requestedLevel: 2, destructive: true });
  check('Level 2 requires approval for reversible normalize_text', l2Norm.allowed && l2Norm.requiresApproval);
  check('Level 2 requires explicit approval for destructive dedupe', l2Dedupe.allowed && l2Dedupe.decision === 'explicit_approval');

  // Cross-workspace always prohibited
  const crossWs = evaluateOperationPolicy({ workspaceId: wsId, operation: 'join', requestedLevel: 4, crossWorkspace: true });
  check('Cross-workspace operation is strictly prohibited even at Level 4', !crossWs.allowed && crossWs.decision === 'prohibited');

  // Create Level 4 policy + conflicting restrictive policy + expired policy + disabled policy
  const polL4 = createPolicy(wsId, {
    name: 'L4 Governed Policy',
    enabled: true,
    automationLevel: 4,
    allowedOperations: ['source_table', 'profile', 'validate', 'normalize_text', 'fill_null', 'output_table', 'calculated_column'],
    restrictedOperations: ['pivot'],
    approvalRequiredOperations: ['dedupe'],
    maxAffectedRows: 50000,
    maxDatasetRows: 1000000,
    allowSchemaChanges: true,
    allowDestructiveWithoutApproval: false,
    requireRollbackVault: true,
    requirePostVerification: true
  });
  // Expired policy that would have blocked fill_null — must be ignored
  createPolicy(wsId, {
    name: 'Expired Blocker',
    enabled: true,
    automationLevel: 1,
    allowedOperations: [],
    restrictedOperations: ['fill_null'],
    approvalRequiredOperations: [],
    allowSchemaChanges: false,
    allowDestructiveWithoutApproval: false,
    requireRollbackVault: true,
    requirePostVerification: true,
    expiresAt: '2020-01-01T00:00:00.000Z'
  });
  // Disabled policy — must be ignored
  createPolicy(wsId, {
    name: 'Disabled Blocker',
    enabled: false,
    automationLevel: 1,
    allowedOperations: [],
    restrictedOperations: ['normalize_text'],
    approvalRequiredOperations: [],
    allowSchemaChanges: false,
    allowDestructiveWithoutApproval: false,
    requireRollbackVault: true,
    requirePostVerification: true
  });

  const l4Fill = evaluateOperationPolicy({ workspaceId: wsId, operation: 'fill_null', requestedLevel: 4 });
  const l4Pivot = evaluateOperationPolicy({ workspaceId: wsId, operation: 'pivot', requestedLevel: 4 });
  const l4Dedupe = evaluateOperationPolicy({ workspaceId: wsId, operation: 'dedupe', requestedLevel: 4, destructive: true });
  check('Expired & disabled policies are ignored cleanly (fill_null allowed under L4)', l4Fill.allowed && !l4Fill.requiresApproval);
  check('Level 4 still enforces server-side restrictedOperations (pivot prohibited)', !l4Pivot.allowed && l4Pivot.decision === 'prohibited');
  check('Level 4 still enforces approval for destructive dedupe', l4Dedupe.allowed && l4Dedupe.requiresApproval);

  // Conflicting active policy resolves via safest-wins precedence
  const polConflict = createPolicy(wsId, {
    name: 'Strict Row Limit Policy',
    enabled: true,
    automationLevel: 4,
    allowedOperations: ['source_table', 'profile', 'validate', 'normalize_text', 'fill_null', 'output_table'],
    restrictedOperations: [],
    approvalRequiredOperations: ['fill_null'],
    maxAffectedRows: 100,
    allowSchemaChanges: true,
    allowDestructiveWithoutApproval: false,
    requireRollbackVault: true,
    requirePostVerification: true
  });
  const conflictEval = evaluateOperationPolicy({ workspaceId: wsId, operation: 'fill_null', requestedLevel: 4, estimatedRows: 500 });
  check('Conflicting policies resolve via safest-wins (approval_required / explicit_approval wins over automatic)',
    conflictEval.allowed && conflictEval.requiresApproval && conflictEval.matchedPolicyIds.length >= 2
  );
  // Disable the strict conflict policy so subsequent L4 tests run cleanly
  updatePolicy(wsId, polConflict.id, { enabled: false }, 'admin');
  void polL4;

  console.log('\n=== 2. Planning, Real Dataset Inspection & Clarification Gate ===\n');

  await executeStatement(
    wsId,
    `CREATE TABLE tx_clean (tx_id INTEGER, customer VARCHAR, amount DOUBLE, region VARCHAR);
     INSERT INTO tx_clean VALUES
       (1, '  Alice  ', 100.0, 'North'),
       (1, '  Alice  ', 100.0, 'North'),
       (2, 'Bob',       NULL,  'South'),
       (3, 'Carol',     200.0, 'North'),
       (4, 'Dave',      300.0, 'East');

     CREATE TABLE empty_ds (id INTEGER, val DOUBLE);`
  );

  // Ambiguous request triggers clarification without running anything
  const ambig = await analyzeAndCreateAutopilotPlan(wsId, { objective: 'help', automationLevel: 2 });
  check('Ambiguous request asks focused clarification questions and generates 0 mutation steps',
    Boolean(ambig.clarificationNeeded) && (ambig.clarificationQuestions?.length ?? 0) > 0 && ambig.steps.length === 0
  );

  // Real objective inspects real dataset and builds DAG-compatible plan
  const plan = await analyzeAndCreateAutopilotPlan(wsId, {
    objective: 'Clean duplicate transactions, normalize customer text, and impute missing amount values',
    datasets: ['tx_clean'],
    automationLevel: 2,
    outputTable: 'tx_clean_verified',
    user: 'analyst@wondertech.bi'
  });
  check('Plan references real dataset & real columns from DuckDB inspection',
    plan.inspections.length === 1 &&
    plan.inspections[0].rowCount === 5 &&
    plan.inspections[0].duplicateRowCount === 1
  );
  check('Plan includes dedupe, normalize_text, fill_null, validate, and output_table steps',
    plan.steps.some((s) => s.nodeType === 'dedupe') &&
    plan.steps.some((s) => s.nodeType === 'normalize_text') &&
    plan.steps.some((s) => s.nodeType === 'fill_null') &&
    plan.steps.some((s) => s.nodeType === 'output_table')
  );
  check('Plan generation does NOT execute data-changing operations (output table does not exist yet)',
    Number((await runRawSql(wsId, "SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema='main' AND table_name='tx_clean_verified'")).rows[0].c) === 0
  );

  // Unsupported operation & cyclic dependency rejected
  const badOpCheck = validateAutopilotPlanSteps([
    { ...plan.steps[0], nodeType: 'arbitrary_shell_exec' }
  ]);
  check('Unsupported operation is rejected by plan validator', !badOpCheck.valid && badOpCheck.issues.some((i) => i.code === 'UNSUPPORTED_OPERATION'));

  console.log('\n=== 3. Plan Editing, Versioning & Approval Enforcement ===\n');

  // Cycle injection via edit must be rejected
  let cycleRejected = false;
  try {
    const cyclicSteps = structuredClone(plan.steps);
    cyclicSteps[0].dependsOn = [cyclicSteps[1].id];
    await updateAutopilotPlan(wsId, plan.id, { steps: cyclicSteps, user: 'analyst@wondertech.bi' });
  } catch {
    cycleRejected = true;
  }
  check('Editing plan to introduce a DAG cycle is rejected', cycleRejected);

  // Valid edit saves immutable v2
  const edited = await updateAutopilotPlan(wsId, plan.id, {
    objective: 'Clean duplicate transactions, normalize text, and impute missing amounts (v2)',
    changeNote: 'Clarified objective',
    user: 'analyst@wondertech.bi'
  });
  const vers = listAutopilotPlanVersions(wsId, plan.id);
  check('Valid edit creates immutable v2 while preserving v1', edited.plan.version === 2 && vers.length === 2);

  // Executing unapproved plan MUST be blocked
  let unapprovedBlocked = false;
  try {
    await executeAutopilotPlan(wsId, plan.id, { triggeredBy: 'analyst@wondertech.bi' });
  } catch (err) {
    unapprovedBlocked = /approval required/i.test(err instanceof Error ? err.message : String(err));
  }
  check('Backend blocks executing unapproved Level 2 plan', unapprovedBlocked);

  // Rejecting plan blocks execution
  rejectAutopilotPlan(wsId, plan.id, 'reviewer@wondertech.bi', 'Hold for review');
  let rejectedBlocked = false;
  try {
    await executeAutopilotPlan(wsId, plan.id, { triggeredBy: 'analyst@wondertech.bi' });
  } catch (err) {
    rejectedBlocked = /rejected/i.test(err instanceof Error ? err.message : String(err));
  }
  check('Backend blocks executing rejected plan', rejectedBlocked);

  console.log('\n=== 4. Stale-Plan Detection (Data + Validation Rules) ===\n');

  // Approve plan, then mutate source dataset -> must become stale and block execution
  approveAutopilotPlan(wsId, plan.id, 'reviewer@wondertech.bi', 'Looks good');
  await executeStatement(wsId, `INSERT INTO tx_clean VALUES (5, 'Eve', 400.0, 'West');`);
  const staleData = await checkAutopilotPlanStaleness(wsId, plan.id);
  check('Mutating source dataset marks plan stale and identifies affected steps',
    staleData.isStale && staleData.affectedStepIds.length > 0 && getAutopilotPlan(wsId, plan.id)?.status === 'stale'
  );

  let staleBlocked = false;
  try {
    await executeAutopilotPlan(wsId, plan.id);
  } catch (err) {
    staleBlocked = /stale/i.test(err instanceof Error ? err.message : String(err));
  }
  check('Stale plan cannot execute without revalidation and re-approval', staleBlocked);

  // Adding a validation rule also triggers staleness
  await updateAutopilotPlan(wsId, plan.id, { refreshFingerprint: true, changeNote: 'Refreshed after insert' });
  const rule = createValidationRule(wsId, {
    name: 'amount >= 0',
    tableName: 'tx_clean',
    columnName: 'amount',
    ruleType: 'range',
    severity: 'error',
    config: { min: 0 }
  });
  createdRuleIds.push(rule.id);
  const staleRule = await checkAutopilotPlanStaleness(wsId, plan.id);
  check('Changing workspace validation rules triggers stale-plan detection', staleRule.isStale);

  // Refresh fingerprint & re-approve cleanly
  await updateAutopilotPlan(wsId, plan.id, { refreshFingerprint: true, changeNote: 'Refreshed after rule add' });
  approveAutopilotPlan(wsId, plan.id, 'reviewer@wondertech.bi', 'Re-approved after fingerprint refresh');

  console.log('\n=== 5. Authoritative Execution, Idempotency, Cancellation & Verification ===\n');

  const idemKey = `idem_${Date.now()}`;
  const exec1 = await executeAutopilotPlan(wsId, plan.id, { triggeredBy: 'analyst@wondertech.bi', idempotencyKey: idemKey });
  check('Approved plan executes cleanly through Phase 3 DAG engine', exec1.status === 'completed' && exec1.publishedOutputs[0]?.tableName === 'tx_clean_verified');
  check('Output table has exact expected row count (6 input - 1 dup = 5 rows)', exec1.publishedOutputs[0]?.rowCount === 5);

  // Verify actual output data in DuckDB: 0 duplicates, 0 NULL amounts, trimmed 'Alice'
  const outStats = (await runRawSql(wsId, `SELECT COUNT(*) AS cnt, COUNT(*) FILTER (WHERE amount IS NULL) AS nulls, MIN(customer) AS first_c FROM tx_clean_verified`)).rows[0];
  check('Actual DuckDB output data verified: 5 rows, 0 NULL amounts, trimmed "Alice"',
    Number(outStats.cnt) === 5 && Number(outStats.nulls) === 0 && outStats.first_c === 'Alice'
  );

  // Post-execution deterministic verification report
  const vr = exec1.verificationReport;
  check('Post-execution verification report passed source immutability, row reconciliation, dedupe, and NULL checks',
    Boolean(vr && vr.overallStatus === 'verified' && vr.failedChecks === 0 && vr.passedChecks >= 4)
  );
  check('Grounded summary cites deterministic execution & verification facts', Boolean(exec1.groundedSummary && exec1.groundedSummary.includes('tx_clean_verified')));

  // Idempotent retry returns same execution without re-running
  const execRetry = await executeAutopilotPlan(wsId, plan.id, { triggeredBy: 'analyst@wondertech.bi', idempotencyKey: idemKey });
  check('Retry with same idempotencyKey returns existing execution without duplicating work', execRetry.id === exec1.id);

  // Cancellation test (re-approve completed plan before triggering new run)
  approveAutopilotPlan(wsId, plan.id, 'reviewer@wondertech.bi', 'Re-approved for cancellation test');
  const execCancel = await executeAutopilotPlan(wsId, plan.id, { triggeredBy: 'analyst@wondertech.bi', preCancelForTest: true });
  check('Cancelled execution stops safely with status="cancelled" and 0 published outputs',
    execCancel.status === 'cancelled' && execCancel.publishedOutputs.length === 0
  );

  // Workspace isolation check
  check('Cross-workspace plan lookup returns undefined (strict isolation)', getAutopilotPlan(otherWsId, plan.id) === undefined);

  // Empty dataset handling
  const emptyPlan = await analyzeAndCreateAutopilotPlan(wsId, {
    objective: 'Inspect and clean empty_ds dataset',
    datasets: ['empty_ds'],
    automationLevel: 2,
    outputTable: 'empty_ds_out'
  });
  approveAutopilotPlan(wsId, emptyPlan.id, 'reviewer@wondertech.bi');
  const emptyExec = await executeAutopilotPlan(wsId, emptyPlan.id);
  check('Empty dataset plan executes and verifies cleanly (0 rows)',
    emptyExec.status === 'completed' && emptyExec.publishedOutputs[0]?.rowCount === 0 && emptyExec.verificationReport?.overallStatus === 'verified'
  );

  console.log(`\n=== Phase 4 Autopilot Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
} finally {
  for (const id of createdRuleIds) deleteValidationRule(wsId, id);
  store.data.autopilotPolicies = (store.data.autopilotPolicies || []).filter((p) => p.workspaceId !== wsId);
  store.data.autopilotPlans = (store.data.autopilotPlans || []).filter((p) => p.workspaceId !== wsId);
  store.data.autopilotPlanVersions = (store.data.autopilotPlanVersions || []).filter((v) => v.workspaceId !== wsId);
  store.data.autopilotApprovals = (store.data.autopilotApprovals || []).filter((a) => a.workspaceId !== wsId);
  store.data.autopilotExecutions = (store.data.autopilotExecutions || []).filter((e) => e.workspaceId !== wsId);
  store.data.pipelines = (store.data.pipelines || []).filter((p) => p.workspaceId !== wsId);
  store.data.pipelineVersions = (store.data.pipelineVersions || []).filter((v) => v.workspaceId !== wsId);
  store.data.pipelineRuns = (store.data.pipelineRuns || []).filter((r) => r.workspaceId !== wsId);
  store.data.datasetLineage = (store.data.datasetLineage || []).filter((l) => l.workspaceId !== wsId);
  store.data.aiAuditLogs = (store.data.aiAuditLogs || []).filter((l) => l.workspaceId !== wsId);
  if (store.data.sourceVault) delete store.data.sourceVault[wsId];
  store.save();
  const dbPath = getWorkspaceDbPath(wsId);
  for (const p of [dbPath, `${dbPath}.wal`]) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
  }
  try { fs.rmSync(dbPath.replace(/\.duckdb$/, '_sources'), { recursive: true, force: true }); } catch { /* ignore */ }
}
process.exit(failed > 0 ? 1 : 0);
