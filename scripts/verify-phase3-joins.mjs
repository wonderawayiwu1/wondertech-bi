/**
 * WonderTech BI — Phase 3B Verification: Join Intelligence & Fan-Out Protection
 */
import fs from 'node:fs';
import { executeStatement, runRawSql } from '../apps/api/dist/duckdb.js';
import { getWorkspaceDbPath } from '../apps/api/dist/store.js';
import { analyzeJoin, executeIntelligentJoin } from '../apps/api/dist/joinEngine.js';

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

const wsId = `ws_test_p3_join_${Date.now()}`;

try {
  console.log('\n=== Phase 3B: Join Intelligence Verification ===\n');

  await executeStatement(
    wsId,
    `CREATE TABLE orders_j (order_id INTEGER, cust_id VARCHAR, region VARCHAR, revenue DOUBLE);
     INSERT INTO orders_j VALUES
       (1, 'C1', 'North', 100.0),
       (2, 'C1', 'North', 200.0),
       (3, 'C2', 'South', 150.0),
       (4, 'C9', 'West',  50.0),
       (5, NULL, 'East',  75.0);

     CREATE TABLE customers_unique (cust_id VARCHAR, segment VARCHAR);
     INSERT INTO customers_unique VALUES ('C1', 'Enterprise'), ('C2', 'SMB'), ('C3', 'Mid');

     CREATE TABLE promo_m2m (cust_id VARCHAR, promo VARCHAR);
     INSERT INTO promo_m2m VALUES ('C1', 'P1'), ('C1', 'P2'), ('C1', 'P3'), ('C2', 'P1');

     CREATE TABLE comp_left (org_id INTEGER, period VARCHAR, val DOUBLE);
     INSERT INTO comp_left VALUES (1, '2025-01', 10), (1, '2025-02', 20), (2, '2025-01', 30);

     CREATE TABLE comp_right (org_id INTEGER, period VARCHAR, target DOUBLE);
     INSERT INTO comp_right VALUES (1, '2025-01', 15), (2, '2025-02', 35);

     CREATE TABLE type_right (order_id VARCHAR, tag VARCHAR);
     INSERT INTO type_right VALUES ('1', 'vip'), ('2', 'std');

     CREATE TABLE empty_tbl (cust_id VARCHAR, x INTEGER);`
  );

  // 1. Many-to-one clean LEFT JOIN with NULL key & unmatched key
  const m2o = await analyzeJoin(wsId, {
    leftTable: 'orders_j',
    rightTable: 'customers_unique',
    joinType: 'LEFT',
    keys: [{ leftColumn: 'cust_id', rightColumn: 'cust_id' }]
  });
  check('Many-to-one cardinality detected accurately', m2o.cardinality === 'many-to-one', `card=${m2o.cardinality}`);
  check('Exact output rows = 5 (3 matched + 2 unmatched including NULL)', m2o.expectedOutputRows === 5 && m2o.matchedOutputRows === 3 && m2o.unmatchedLeftRows === 2);
  check('NULL key warning emitted', m2o.warnings.some((w) => /NULL/i.test(w)));

  // 2. INNER JOIN drops unmatched + NULL rows
  const inner = await analyzeJoin(wsId, {
    leftTable: 'orders_j',
    rightTable: 'customers_unique',
    joinType: 'INNER',
    keys: [{ leftColumn: 'cust_id', rightColumn: 'cust_id' }]
  });
  check('INNER JOIN predicts exact 3 matched rows', inner.expectedOutputRows === 3);

  // 3. Many-to-many fan-out & metric inflation warning
  const m2m = await analyzeJoin(wsId, {
    leftTable: 'orders_j',
    rightTable: 'promo_m2m',
    joinType: 'LEFT',
    keys: [{ leftColumn: 'cust_id', rightColumn: 'cust_id' }]
  });
  // C1 has 2 orders * 3 promos = 6 rows, C2 has 1*1=1 row, C9 unmatched=1, NULL unmatched=1 => 9 total rows!
  check('Many-to-many detected with exact predicted output = 9 rows', m2m.cardinality === 'many-to-many' && m2m.expectedOutputRows === 9, `out=${m2m.expectedOutputRows}`);
  check('Fan-out risk is high/critical and requiresConfirmation=true', (m2m.fanOutRisk === 'high' || m2m.fanOutRisk === 'critical') && m2m.requiresConfirmation);
  check('Explanation warns about metric inflation', /inflates|inflated/i.test(m2m.explanation + m2m.warnings.join(' ')));

  // Unconfirmed execution must be blocked
  let blocked = false;
  try {
    await executeIntelligentJoin(wsId, {
      leftTable: 'orders_j',
      rightTable: 'promo_m2m',
      joinType: 'LEFT',
      keys: [{ leftColumn: 'cust_id', rightColumn: 'cust_id' }],
      outputTable: 'should_not_exist'
    });
  } catch {
    blocked = true;
  }
  check('Blocks unconfirmed high fan-out join execution', blocked);

  // Confirmed execution demonstrates actual fan-out inflation vs true revenue (575 -> 1175!)
  const execM2m = await executeIntelligentJoin(wsId, {
    leftTable: 'orders_j',
    rightTable: 'promo_m2m',
    joinType: 'LEFT',
    keys: [{ leftColumn: 'cust_id', rightColumn: 'cust_id' }],
    confirmFanOut: true,
    outputTable: 'orders_promo_joined'
  });
  const sumBefore = Number((await runRawSql(wsId, 'SELECT SUM(revenue) AS s FROM orders_j')).rows[0].s);
  const sumAfter = Number((await runRawSql(wsId, 'SELECT SUM(revenue) AS s FROM orders_promo_joined')).rows[0].s);
  check('Predicted fan-out matches actual executed row count (9) & proves revenue inflation (575 -> 1175)',
    execM2m.rowCount === 9 && sumBefore === 575 && sumAfter === 1175,
    `before=${sumBefore}, after=${sumAfter}`
  );

  // 4. Composite keys (individual columns match, but only 1 composite pair matches: (1, '2025-01'))
  const comp = await analyzeJoin(wsId, {
    leftTable: 'comp_left',
    rightTable: 'comp_right',
    joinType: 'INNER',
    keys: [
      { leftColumn: 'org_id', rightColumn: 'org_id' },
      { leftColumn: 'period', rightColumn: 'period' }
    ]
  });
  check('Composite key evaluates full tuple: individual keys match 2 each, composite matches ONLY 1',
    comp.keyProfiles[0].matchedDistinctKeys === 2 &&
    comp.keyProfiles[1].matchedDistinctKeys === 2 &&
    comp.compositeMatchedDistinctKeys === 1 &&
    comp.expectedOutputRows === 1
  );

  // 5. Type mismatch detection & safe explicit VARCHAR cast
  const tm = await analyzeJoin(wsId, {
    leftTable: 'orders_j',
    rightTable: 'type_right',
    joinType: 'INNER',
    keys: [{ leftColumn: 'order_id', rightColumn: 'order_id' }],
    castKeysToVarchar: true
  });
  check('Detects INT vs VARCHAR key type mismatch and succeeds with explicit cast',
    !tm.keyProfiles[0].typeCompatible && tm.expectedOutputRows === 2
  );

  // 6. Empty table handling
  const empty = await analyzeJoin(wsId, {
    leftTable: 'orders_j',
    rightTable: 'empty_tbl',
    joinType: 'LEFT',
    keys: [{ leftColumn: 'cust_id', rightColumn: 'cust_id' }]
  });
  check('Empty right table handled cleanly (cardinality=empty, LEFT keeps all 5 rows)',
    empty.cardinality === 'empty' && empty.expectedOutputRows === 5
  );

  // 7. CROSS JOIN requires confirmation
  const cross = await analyzeJoin(wsId, {
    leftTable: 'orders_j',
    rightTable: 'customers_unique',
    joinType: 'CROSS',
    keys: []
  });
  check('CROSS JOIN predicts exact Cartesian product (5 * 3 = 15) and requiresConfirmation=true',
    cross.cardinality === 'cross' && cross.expectedOutputRows === 15 && cross.requiresConfirmation
  );

  console.log(`\n=== Phase 3B Joins Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
} finally {
  const dbPath = getWorkspaceDbPath(wsId);
  for (const p of [dbPath, `${dbPath}.wal`]) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
  }
}
process.exit(failed > 0 ? 1 : 0);
