/**
 * WonderTech BI — Phase 1 Key Rotation & Phase 2 Deep Profiling + Validation Rules Verification
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  encryptSecret,
  decryptSecret,
  rotateMetadataFileSecrets
} from '../apps/api/dist/secrets.js';
import { executeStatement } from '../apps/api/dist/duckdb.js';
import { getWorkspaceDbPath, store } from '../apps/api/dist/store.js';
import { runTableDeepProfile } from '../apps/api/dist/profilingEngine.js';
import {
  createValidationRule,
  deleteValidationRule,
  listValidationRules,
  listValidationRuns,
  runValidationSuite
} from '../apps/api/dist/validationEngine.js';

let passed = 0;
let failed = 0;

function check(label, condition, detail = '') {
  if (condition) {
    console.log(`  [PASS] ${label}${detail ? ` — ${detail}` : ''}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

const wsId = `ws_test_phase2_${Date.now()}`;
const createdRuleIds = [];
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-phase2-'));

try {
  // ==========================================================================
  // 1. Phase 1 Key Rotation Verification
  // ==========================================================================
  console.log('\n=== 1. Phase 1 Secret Key Rotation ===\n');
  const keyA = crypto.randomBytes(32).toString('hex');
  const keyB = crypto.randomBytes(32).toString('hex');
  const metaPath = path.join(tmpDir, 'metadata.json');
  const sampleMeta = {
    aiSettings: { apiKey: encryptSecret('sk-old-secret-123456', keyA) },
    externalConnections: [{ id: 'c1', password: 'plain-db-password-999' }]
  };
  fs.writeFileSync(metaPath, JSON.stringify(sampleMeta, null, 2), 'utf-8');

  const rot = rotateMetadataFileSecrets(metaPath, keyA, keyB);
  check('Key rotation succeeds and reports exact counts', rot.verified && rot.rotatedCount === 1 && rot.migratedPlaintextCount === 1);
  check('Key rotation creates recoverable backup', Boolean(rot.backupPath && fs.existsSync(rot.backupPath)));
  const rotatedData = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
  check('Rotated AI key decrypts with new key B', decryptSecret(rotatedData.aiSettings.apiKey, keyB) === 'sk-old-secret-123456');
  check('Rotated DB password decrypts with new key B', decryptSecret(rotatedData.externalConnections[0].password, keyB) === 'plain-db-password-999');
  let oldKeyFailed = false;
  try {
    decryptSecret(rotatedData.aiSettings.apiKey, keyA);
  } catch {
    oldKeyFailed = true;
  }
  check('Old key A can no longer decrypt rotated secret', oldKeyFailed);

  // ==========================================================================
  // 2. Phase 2 Deep Table & Column Profiling
  // ==========================================================================
  console.log('\n=== 2. Phase 2 Deep Profiling (Exact vs Sampled, Distributions, Date Gaps, PII) ===\n');

  await executeStatement(
    wsId,
    `CREATE TABLE customers (customer_id VARCHAR, region VARCHAR);
     INSERT INTO customers VALUES ('C1', 'North'), ('C2', 'South'), ('C3', 'East');`
  );

  await executeStatement(
    wsId,
    `CREATE TABLE orders_p2 (
      order_id VARCHAR,
      customer_id VARCHAR,
      amount DOUBLE,
      discount DOUBLE,
      status VARCHAR,
      order_date DATE,
      ship_date DATE,
      email VARCHAR,
      ssn VARCHAR,
      note VARCHAR
    );
    INSERT INTO orders_p2 VALUES
      ('O1', 'C1', 100.0, 10.0, 'Completed', DATE '2025-01-01', DATE '2025-01-03', 'alice@example.com', '123-45-6789', '  padded  '),
      ('O2', 'C2', 200.0, 20.0, 'Completed', DATE '2025-01-02', DATE '2025-01-04', 'bob@company.org',   '987-65-4321', ''),
      ('O3', 'C1', 150.0, 15.0, 'Pending',   DATE '2025-01-03', DATE '2025-01-05', 'carol@test.io',     '555-44-3333', '   '),
      ('O4', 'C3', 0.0,   0.0,  'Cancelled', DATE '2025-01-04', DATE '2025-01-04', 'dave@domain.net',   '111-22-3333', 'ok'),
      ('O5', 'C2', -50.0, 0.0,  'Completed', DATE '2025-01-05', DATE '2025-01-06', 'eve@corp.co',       '222-33-4444', 'ok'),
      ('O6', 'C1', 120.0, 12.0, 'Completed', DATE '2025-01-06', DATE '2025-01-07', 'frank@mail.com',    '333-44-5555', 'ok'),
      ('O7', 'C2', 130.0, 13.0, 'Completed', DATE '2025-01-07', DATE '2025-01-08', 'grace@mail.com',    '444-55-6666', 'ok'),
      ('O8', 'C3', 140.0, 14.0, 'Completed', DATE '2025-01-12', DATE '2025-01-10', 'heidi@mail.com',    '666-77-8888', 'ok'),
      ('O9', 'C999', 5000.0, 50.0, 'InvalidStatus', DATE '2025-01-13', DATE '2025-01-15', 'ivan@mail.com', '777-88-9999', NULL),
      ('O9', 'C999', 5000.0, 50.0, 'InvalidStatus', DATE '2025-01-13', DATE '2025-01-15', 'ivan@mail.com', '777-88-9999', NULL),
      (NULL, 'C1', 110.0, 200.0, 'Completed', DATE '2029-06-01', DATE '2029-06-02', 'judy@mail.com', '888-99-0000', 'future');`
  );

  const exactProf = await runTableDeepProfile(wsId, 'orders_p2', { mode: 'exact', histogramBins: 10, topN: 5 });
  check('Exact profile reports mode="exact" and sampleSize=null', exactProf.mode === 'exact' && exactProf.sampleSize === null);
  check('Exact profile reports exact totalRows=11', exactProf.totalRows === 11, `rows=${exactProf.totalRows}`);
  check('Exact profile detects 1 exact duplicate row', exactProf.duplicateRowCount === 1, `dups=${exactProf.duplicateRowCount}`);

  const amountCol = exactProf.columns.find((c) => c.name === 'amount');
  check('Numeric profile computes min=-50, max=5000', amountCol?.numeric?.min === -50 && amountCol?.numeric?.max === 5000);
  check('Numeric profile counts zero=1, negative=1, positive=9', amountCol?.numeric?.zeroCount === 1 && amountCol?.numeric?.negativeCount === 1 && amountCol?.numeric?.positiveCount === 9);
  check('Numeric profile detects 5000 as statistical outlier', (amountCol?.numeric?.outlierCount ?? 0) >= 2, `outliers=${amountCol?.numeric?.outlierCount}`);
  const histSum = (amountCol?.numeric?.histogram || []).reduce((acc, b) => acc + b.count, 0);
  check('Numeric histogram bin counts sum to non-null row count (11)', histSum === 11, `sum=${histSum}`);

  const statusCol = exactProf.columns.find((c) => c.name === 'status');
  check('Categorical profile computes topValues frequency table', statusCol?.topValues?.[0]?.value === 'Completed' && statusCol?.topValues?.[0]?.count === 7, `top=${statusCol?.topValues?.[0]?.value}:${statusCol?.topValues?.[0]?.count}`);

  const noteCol = exactProf.columns.find((c) => c.name === 'note');
  check('Text length profile detects empty, whitespace-only, and padded strings',
    noteCol?.textLength?.emptyStringCount === 1 &&
    noteCol?.textLength?.whitespaceOnlyCount === 1 &&
    noteCol?.textLength?.leadingTrailingSpaceCount === 2
  );

  const dateCol = exactProf.columns.find((c) => c.name === 'order_date');
  check('Date coverage infers daily periodicity', dateCol?.dateCoverage?.inferredPeriodicity === 'daily');
  check('Date coverage detects missing date gaps (Jan 7 -> Jan 12 + future gap)', (dateCol?.dateCoverage?.missingGapCount ?? 0) >= 1, `gaps=${dateCol?.dateCoverage?.missingGapCount}`);
  check('Date coverage detects future date (2029-06-01)', dateCol?.dateCoverage?.futureDateCount === 1);

  const emailCol = exactProf.columns.find((c) => c.name === 'email');
  const ssnCol = exactProf.columns.find((c) => c.name === 'ssn');
  check('PII detector flags email column with high confidence', emailCol?.pii?.some((p) => p.type === 'email' && p.confidence === 'high'));
  check('PII detector flags SSN column with high confidence', ssnCol?.pii?.some((p) => p.type === 'ssn_national_id' && p.confidence === 'high'));
  check('PII samples are masked (no raw email/SSN leaked)',
    !JSON.stringify(emailCol?.sampleValues).includes('alice@example.com') &&
    !JSON.stringify(ssnCol?.sampleValues).includes('123-45-6789')
  );

  // Sampled mode explicit labeling test
  const sampledProf = await runTableDeepProfile(wsId, 'orders_p2', { mode: 'sampled', sampleSize: 5 });
  check('Sampled profile explicitly labels mode="sampled" with sampleSize=5 and exact totalRows=11',
    sampledProf.mode === 'sampled' && sampledProf.sampleSize === 5 && sampledProf.totalRows === 11 && Boolean(sampledProf.samplingReason)
  );

  // ==========================================================================
  // 3. Phase 2 User-Defined Validation Rules Engine
  // ==========================================================================
  console.log('\n=== 3. Phase 2 User-Defined Validation Rules (All 8 Rule Types) ===\n');

  const addRule = (input) => {
    const r = createValidationRule(wsId, input);
    createdRuleIds.push(r.id);
    return r;
  };

  addRule({ name: 'order_id not null', tableName: 'orders_p2', columnName: 'order_id', ruleType: 'not_null', severity: 'error' });
  addRule({ name: 'order_id unique', tableName: 'orders_p2', columnName: 'order_id', ruleType: 'unique', severity: 'error' });
  addRule({ name: 'amount non-negative <= 1000', tableName: 'orders_p2', columnName: 'amount', ruleType: 'range', severity: 'error', config: { min: 0, max: 1000 } });
  addRule({ name: 'status allowed', tableName: 'orders_p2', columnName: 'status', ruleType: 'allowed_values', severity: 'warning', config: { allowedValues: ['Completed', 'Pending', 'Cancelled'] } });
  addRule({ name: 'order_id format O<num>', tableName: 'orders_p2', columnName: 'order_id', ruleType: 'regex', severity: 'error', config: { pattern: '^O[0-9]+$' } });
  addRule({ name: 'order_date <= ship_date', tableName: 'orders_p2', columnName: 'order_date', ruleType: 'cross_column', severity: 'error', config: { operator: '<=', compareColumn: 'ship_date' } });
  addRule({ name: 'discount <= amount', tableName: 'orders_p2', ruleType: 'row_expression', severity: 'warning', config: { expression: 'discount <= amount' } });
  addRule({ name: 'customer_id FK in customers', tableName: 'orders_p2', columnName: 'customer_id', ruleType: 'referential_integrity', severity: 'error', config: { refTable: 'customers', refColumn: 'customer_id' } });
  addRule({ name: 'malicious row_expression blocked', tableName: 'orders_p2', ruleType: 'row_expression', severity: 'error', config: { expression: '1=1; DROP TABLE orders_p2' } });

  check('All 9 rules persisted and listed for workspace', listValidationRules(wsId, 'orders_p2').length === 9);

  const report = await runValidationSuite(wsId, { tableName: 'orders_p2', persistHistory: true });
  const byName = (n) => report.results.find((r) => r.ruleName === n);

  check('not_null detects 1 NULL order_id', byName('order_id not null')?.failedRows === 1);
  check('unique detects 2 duplicate O9 rows', byName('order_id unique')?.failedRows === 2);
  check('range detects 3 out-of-range amounts (-50, 5000, 5000)', byName('amount non-negative <= 1000')?.failedRows === 3);
  check('allowed_values detects 2 InvalidStatus rows (warning)', byName('status allowed')?.failedRows === 2 && byName('status allowed')?.severity === 'warning');
  check('regex passes all non-null O<num> order_ids', byName('order_id format O<num>')?.status === 'passed');
  check('cross_column detects 1 chronological inversion (O8 ship < order)', byName('order_date <= ship_date')?.failedRows === 1);
  check('row_expression detects 2 rows where discount > amount (O5 & future)', byName('discount <= amount')?.failedRows === 2);
  check('referential_integrity detects 2 orphan C999 rows', byName('customer_id FK in customers')?.failedRows === 2);
  check('malicious row_expression is rejected safely with status="error"', byName('malicious row_expression blocked')?.status === 'error');
  check('overallStatus is "failed" when error rules fail', report.overallStatus === 'failed');
  check('Run history persisted for workspace', listValidationRuns(wsId).length >= 1);

  console.log(`\n=== Phase 2 Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
} finally {
  // Clean up test rules, test runs, test DuckDB file, and temp directory
  for (const id of createdRuleIds) deleteValidationRule(wsId, id);
  store.data.validationRuns = (store.data.validationRuns || []).filter((r) => r.workspaceId !== wsId);
  store.save();
  const dbPath = getWorkspaceDbPath(wsId);
  for (const p of [dbPath, `${dbPath}.wal`]) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore
    }
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

process.exit(failed > 0 ? 1 : 0);
