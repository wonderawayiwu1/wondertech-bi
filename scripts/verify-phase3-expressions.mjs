/**
 * WonderTech BI — Phase 3A Verification: Safe AST Expression Engine
 */
import fs from 'node:fs';
import { executeStatement } from '../apps/api/dist/duckdb.js';
import { getWorkspaceDbPath } from '../apps/api/dist/store.js';
import {
  analyzeCalculatedColumnDependencies,
  buildSchemaColumnMap,
  previewExpressionOnTable,
  validateAndCompileExpression
} from '../apps/api/dist/expressionEngine.js';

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

const wsId = `ws_test_p3_expr_${Date.now()}`;

try {
  console.log('\n=== Phase 3A: Safe AST Expression Engine Verification ===\n');

  await executeStatement(
    wsId,
    `CREATE TABLE sales_expr (
      id INTEGER,
      price DOUBLE,
      qty INTEGER,
      discount DOUBLE,
      name VARCHAR,
      order_date DATE,
      ship_date DATE
    );
    INSERT INTO sales_expr VALUES
      (1, 100.0, 2, 10.0, '  Alice Smith  ', DATE '2025-01-10', DATE '2025-01-15'),
      (2, 50.0,  0, NULL, 'bob JONES',       DATE '2025-02-01', DATE '2025-02-04'),
      (3, -25.0, 4, 5.0,  NULL,              DATE '2025-03-20', DATE '2025-03-25');`
  );

  // 1. Operator precedence & arithmetic
  const p1 = await previewExpressionOnTable(wsId, 'sales_expr', 'prec', '2 + 3 * 4');
  check('Operator precedence: 2 + 3 * 4 = 14', p1.valid && Number(p1.sampleRows[0]?.output) === 14);

  const p2 = await previewExpressionOnTable(wsId, 'sales_expr', 'prec2', '(2 + 3) * 4');
  check('Parentheses override precedence: (2 + 3) * 4 = 20', p2.valid && Number(p2.sampleRows[0]?.output) === 20);

  // 2. Division by zero safety & warning
  const pDiv = await previewExpressionOnTable(wsId, 'sales_expr', 'unit_val', 'price / qty');
  check('Division by zero returns NULL safely & emits warning',
    pDiv.valid &&
    Number(pDiv.sampleRows[0]?.output) === 50 &&
    pDiv.sampleRows[1]?.output === null &&
    pDiv.warnings.some((w) => /NULLIF/i.test(w))
  );

  // 3. Nested IF & CASE WHEN & NULL handling
  const pCase = await previewExpressionOnTable(
    wsId,
    'sales_expr',
    'tier',
    "CASE WHEN price >= 100 AND qty > 0 THEN 'High' WHEN price < 0 THEN 'Refund' ELSE IF(discount IS NULL, 'NoDiscount', 'Standard') END"
  );
  check('Nested CASE WHEN + IF + IS NULL produces exact reference outputs',
    pCase.valid &&
    pCase.inferredType === 'string' &&
    pCase.sampleRows[0]?.output === 'High' &&
    pCase.sampleRows[1]?.output === 'NoDiscount' &&
    pCase.sampleRows[2]?.output === 'Refund'
  );

  // 4. COALESCE & NULLIF & Numeric functions
  const pNum = await previewExpressionOnTable(wsId, 'sales_expr', 'net', 'ROUND(ABS(price) * qty - COALESCE(discount, 0), 2)');
  check('Numeric functions (ABS, ROUND, COALESCE) compute exact values',
    pNum.valid &&
    Number(pNum.sampleRows[0]?.output) === 190 &&
    Number(pNum.sampleRows[1]?.output) === 0 &&
    Number(pNum.sampleRows[2]?.output) === 95
  );

  const pSqrt = await previewExpressionOnTable(wsId, 'sales_expr', 'sq', 'SQRT(price)');
  check('SQRT guards negative values by returning NULL', pSqrt.valid && Number(pSqrt.sampleRows[0]?.output) === 10 && pSqrt.sampleRows[2]?.output === null);

  // 5. String functions
  const pStr = await previewExpressionOnTable(wsId, 'sales_expr', 'clean_name', "CONCAT(UPPER(LEFT(TRIM(name), 1)), LOWER(SUBSTRING(TRIM(name), 2)))");
  check('String functions (TRIM, UPPER, LOWER, LEFT, SUBSTRING, CONCAT) work',
    pStr.valid && pStr.sampleRows[0]?.output === 'Alice smith' && pStr.sampleRows[1]?.output === 'Bob jones'
  );

  // 6. Date functions
  const pDate = await previewExpressionOnTable(wsId, 'sales_expr', 'lead_days', "DATE_DIFF('day', order_date, ship_date)");
  check('DATE_DIFF computes exact day difference (5, 3, 5)',
    pDate.valid &&
    Number(pDate.sampleRows[0]?.output) === 5 &&
    Number(pDate.sampleRows[1]?.output) === 3 &&
    Number(pDate.sampleRows[2]?.output) === 5
  );

  const pExt = await previewExpressionOnTable(wsId, 'sales_expr', 'ord_year', 'EXTRACT(YEAR FROM order_date)');
  check('EXTRACT(YEAR FROM order_date) returns 2025', pExt.valid && Number(pExt.sampleRows[0]?.output) === 2025);

  // 7. Static type mismatches & missing columns
  const schema = buildSchemaColumnMap([
    { name: 'price', type: 'DOUBLE' },
    { name: 'name', type: 'VARCHAR' }
  ]);
  const badType = validateAndCompileExpression('name + price', schema);
  check('Rejects string + numeric type mismatch', !badType.valid && badType.errors.some((e) => e.code === 'TYPE_MISMATCH'));

  const badCond = validateAndCompileExpression('IF(price, 1, 2)', schema);
  check('Rejects non-boolean IF condition', !badCond.valid && badCond.errors.some((e) => e.code === 'TYPE_MISMATCH'));

  const missingCol = validateAndCompileExpression('price * unknown_col', schema);
  check('Rejects missing column reference', !missingCol.valid && missingCol.errors.some((e) => e.code === 'MISSING_COLUMN'));

  const badArity = validateAndCompileExpression('ROUND(price, 2, 3)', schema);
  check('Rejects invalid function arity', !badArity.valid && badArity.errors.some((e) => e.code === 'INVALID_ARITY'));

  // 8. Malicious & unsupported expressions
  for (const [label, expr] of [
    ['SQL statement smuggling (;)', 'price; DROP TABLE sales_expr'],
    ['SQL comment injection (--)', 'price -- comment'],
    ['Subquery / SELECT keyword', 'SELECT 1'],
    ['Filesystem function read_csv()', "read_csv('/etc/passwd')"],
    ['JavaScript eval() function', "eval('process.exit(1)')"]
  ]) {
    const res = validateAndCompileExpression(expr, schema);
    check(`Blocks malicious expression: ${label}`, !res.valid);
  }

  // 9. Multi-column dependency graph & circular dependency detection
  const baseCols = [
    { name: 'price', type: 'DOUBLE' },
    { name: 'qty', type: 'INTEGER' }
  ];
  const validDeps = analyzeCalculatedColumnDependencies(
    [
      { name: 'net_margin', expression: 'gross_rev * 0.3' },
      { name: 'gross_rev', expression: 'price * qty' }
    ],
    baseCols
  );
  check('Resolves multi-column dependencies in topological order',
    validDeps.valid && validDeps.evaluationOrder[0] === 'gross_rev' && validDeps.evaluationOrder[1] === 'net_margin'
  );

  const cycleDeps = analyzeCalculatedColumnDependencies(
    [
      { name: 'col_a', expression: 'col_b + 1' },
      { name: 'col_b', expression: 'col_a + 1' }
    ],
    baseCols
  );
  check('Detects and rejects circular column dependencies',
    !cycleDeps.valid && cycleDeps.errors.some((e) => e.code === 'CIRCULAR_DEPENDENCY')
  );

  // 10. Large dataset execution (100,000 rows)
  await executeStatement(
    wsId,
    `CREATE TABLE big_expr AS SELECT i AS id, CAST((i % 100) + 1 AS DOUBLE) AS val FROM range(100000) t(i);`
  );
  const bigPrev = await previewExpressionOnTable(wsId, 'big_expr', 'scaled', 'ROUND(val * 1.15, 2)', { exactThreshold: 250000 });
  check('100k-row exact expression preview succeeds cleanly', bigPrev.valid && bigPrev.mode === 'exact' && bigPrev.totalRows === 100000 && bigPrev.nullCount === 0);

  console.log(`\n=== Phase 3A Expressions Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
} finally {
  const dbPath = getWorkspaceDbPath(wsId);
  for (const p of [dbPath, `${dbPath}.wal`]) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
  }
}
process.exit(failed > 0 ? 1 : 0);
