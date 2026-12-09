/**
 * WonderTech BI — All-Column Relationship Discovery Regression Suite (Tests A–K + Akwaaba)
 * Runs strictly in isolated temporary DuckDB workspaces.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const { executeStatement } = await import('../apps/api/dist/duckdb.js');
const { analyzeWorkspaceRelationships } = await import('../apps/api/dist/relationshipEngine.js');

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

const ws = `ws_test_allcol_rel_${Date.now()}`;

function cleanup(wsId) {
  const wsDir = path.join(rootDir, 'data', 'workspaces');
  for (const suffix of ['.duckdb', '.duckdb.wal']) {
    const p = path.join(wsDir, `${wsId}${suffix}`);
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch {}
    }
  }
}

function findRel(rels, t1, c1, t2, c2) {
  return rels.find(
    (r) =>
      (r.fromTable === t1 && r.fromColumn === c1 && r.toTable === t2 && r.toColumn === c2) ||
      (r.fromTable === t2 && r.fromColumn === c2 && r.toTable === t1 && r.toColumn === c1)
  );
}

try {
  await executeStatement(ws, `
    -- Test A: ID relationship (customers.customer_id <-> sales.customer_id)
    CREATE TABLE customers (customer_id VARCHAR, customer_name VARCHAR, customer_age INT);
    INSERT INTO customers VALUES ('C1','Ama Mensah',28),('C2','Kojo Boateng',35),('C3','Yaa Asantewaa',42),('C4','Kwame Nkrumah',31);

    -- Test B & E: Name-based categorical + Normalized values (payment_methods.method_name <-> sales.payment_method)
    CREATE TABLE payment_methods (method_id VARCHAR, method_name VARCHAR, description VARCHAR);
    INSERT INTO payment_methods VALUES
      ('PM1','Cash','Physical currency'),
      ('PM2','Mobile Money','MTN/Vodafone MoMo'),
      ('PM3','Bank Transfer','Direct bank transfer'),
      ('PM4','Card','Debit/Credit card');

    -- Bonus Akwaaba-exact: sales_channels.channel_name <-> sales.sales_channel
    CREATE TABLE sales_channels (sales_channel_id VARCHAR, channel_name VARCHAR, description VARCHAR);
    INSERT INTO sales_channels VALUES
      ('CH1','In-Store','Physical branch'),
      ('CH2','Online','Web store'),
      ('CH3','Mobile App','Mobile checkout');

    -- Test C & D: Different naming conventions (branches.branch_name <-> sales.branch) & Region (regions.region_name <-> branches.region)
    CREATE TABLE regions (region_id VARCHAR, region_name VARCHAR);
    INSERT INTO regions VALUES ('R1','Greater Accra'),('R2','Ashanti'),('R3','Western'),('R4','Northern');

    CREATE TABLE branches (branch_id VARCHAR, branch_name VARCHAR, region VARCHAR);
    INSERT INTO branches VALUES
      ('B1','Accra Central','Greater Accra'),
      ('B2','Kumasi Mall','Ashanti'),
      ('B3','Takoradi Plaza','Western'),
      ('B4','Tamale Hub','Northern'),
      ('B5','East Legon','Greater Accra');

    -- Date dimension (dim_date.date_key <-> sales.transaction_date)
    CREATE TABLE dim_date (date_key DATE, year INT, quarter_label VARCHAR);
    INSERT INTO dim_date VALUES
      (DATE '2025-01-01',2025,'Q1'),
      (DATE '2025-01-02',2025,'Q1'),
      (DATE '2025-01-03',2025,'Q1'),
      (DATE '2025-01-04',2025,'Q1');

    -- Sales table with IDs, categorical names, dirty variants, partial unmatched category, and NULLs (Tests A, B, C, E, I, J)
    CREATE TABLE sales (
      transaction_id VARCHAR,
      transaction_date DATE,
      customer_id VARCHAR,
      payment_method VARCHAR,
      sales_channel VARCHAR,
      branch VARCHAR,
      quantity INT,
      is_vip VARCHAR
    );
    INSERT INTO sales VALUES
      ('T1', DATE '2025-01-01', 'C1', 'Cash',          'In-Store',  'Accra Central', 2, 'Yes'),
      ('T2', DATE '2025-01-01', 'C1', 'CASH',          'In Store',  'Accra Central', 1, 'No'),
      ('T3', DATE '2025-01-02', 'C2', 'Cash Payment',  'Online',    'Kumasi Mall',   3, 'Yes'),
      ('T4', DATE '2025-01-02', 'C2', 'MoMo',          'ONLINE',    'Kumasi Mall',   1, 'No'),
      ('T5', DATE '2025-01-03', 'C3', 'Mobile Money',  'Mobile App','Takoradi Plaza',4, 'Yes'),
      ('T6', DATE '2025-01-03', 'C3', 'Bank Transfer', 'InStore',   'Tamale Hub',    2, 'No'),
      ('T7', DATE '2025-01-04', 'C4', 'Card',          'Online',    'East Legon',    1, 'Yes'),
      ('T8', DATE '2025-01-04', NULL, 'CryptoVoucher', 'Online',    NULL,            5, 'No'),
      ('T9', DATE '2025-01-04', NULL, NULL,            NULL,        'Accra Central', 2, 'Yes');

    -- Test F: One-to-one (customer_profiles.customer_id <-> customer_preferences.customer_id)
    CREATE TABLE customer_profiles (customer_id VARCHAR, tier VARCHAR);
    INSERT INTO customer_profiles VALUES ('C1','Gold'),('C2','Silver'),('C3','Bronze'),('C4','Platinum');

    CREATE TABLE customer_preferences (customer_id VARCHAR, pref_lang VARCHAR);
    INSERT INTO customer_preferences VALUES ('C1','EN'),('C2','EN'),('C3','FR'),('C4','EN');

    -- Test G: Many-to-many (products_m2m <-> product_suppliers with repeated keys on both sides)
    CREATE TABLE product_tags_left (product_id VARCHAR, tag VARCHAR);
    INSERT INTO product_tags_left VALUES ('P1','Promo'),('P1','New'),('P2','Clearance'),('P2','Hot');

    CREATE TABLE product_suppliers_right (product_id VARCHAR, supplier_id VARCHAR);
    INSERT INTO product_suppliers_right VALUES ('P1','SUP1'),('P1','SUP2'),('P2','SUP2'),('P2','SUP3');

    -- Test H: False-positive protection (customer_age <-> product_age, quantity <-> stock_quantity, generic Yes/No)
    CREATE TABLE inventory_fp (sku VARCHAR, product_age INT, stock_quantity INT, is_active VARCHAR);
    INSERT INTO inventory_fp VALUES ('SKU1',28,2,'Yes'),('SKU2',35,1,'No'),('SKU3',42,3,'Yes'),('SKU4',31,4,'No');

    -- Test K: Composite key (branch_id + product_id unique together, non-unique individually)
    CREATE TABLE branch_stock (branch_id VARCHAR, product_id VARCHAR, on_hand INT);
    INSERT INTO branch_stock VALUES ('B1','P1',10),('B1','P2',20),('B2','P1',15),('B2','P2',5);

    CREATE TABLE branch_quota (branch_id VARCHAR, product_id VARCHAR, quota INT);
    INSERT INTO branch_quota VALUES ('B1','P1',12),('B1','P2',25),('B2','P1',18),('B2','P2',8);
  `);

  const report = await analyzeWorkspaceRelationships(ws);
  const rels = report.relationships;

  console.log('\n=== All-Column Relationship Discovery Tests A–K ===');

  // Test A — ID relationship
  const relA = findRel(rels, 'customers', 'customer_id', 'sales', 'customer_id');
  assert(
    Boolean(relA) && (relA.cardinality === 'one-to-many' || relA.cardinality === 'many-to-one'),
    `Test A: ID relationship customers.customer_id <-> sales.customer_id (${relA?.cardinality}, ${relA?.confidence}%)`
  );

  // Test B & E — Name-based categorical + Normalized values
  const relB = findRel(rels, 'payment_methods', 'method_name', 'sales', 'payment_method');
  assert(
    Boolean(relB) && (relB.cardinality === 'one-to-many' || relB.cardinality === 'many-to-one'),
    `Test B: Categorical name relationship payment_methods.method_name <-> sales.payment_method (${relB?.cardinality}, ${relB?.confidence}%)`
  );
  assert(
    (relB?.evidence?.normalizedOverlapPercent ?? 0) > (relB?.evidence?.exactOverlapPercent ?? 0),
    `Test E: Normalized value overlap (${relB?.evidence?.normalizedOverlapPercent}%) exceeds raw exact overlap (${relB?.evidence?.exactOverlapPercent}%) without altering raw data`
  );

  // Bonus Akwaaba-exact: sales_channels.channel_name <-> sales.sales_channel & dim_date.date_key <-> sales.transaction_date
  const relChan = findRel(rels, 'sales_channels', 'channel_name', 'sales', 'sales_channel');
  assert(
    Boolean(relChan) && (relChan.cardinality === 'one-to-many' || relChan.cardinality === 'many-to-one'),
    `Akwaaba Channel: sales_channels.channel_name <-> sales.sales_channel (${relChan?.cardinality}, ${relChan?.confidence}%)`
  );
  const relDate = findRel(rels, 'dim_date', 'date_key', 'sales', 'transaction_date');
  assert(
    Boolean(relDate) && (relDate.cardinality === 'one-to-many' || relDate.cardinality === 'many-to-one'),
    `Akwaaba Date Dim: dim_date.date_key <-> sales.transaction_date (${relDate?.cardinality}, ${relDate?.confidence}%)`
  );

  // Test C — Different naming conventions
  const relC = findRel(rels, 'branches', 'branch_name', 'sales', 'branch');
  assert(
    Boolean(relC) && (relC.cardinality === 'one-to-many' || relC.cardinality === 'many-to-one'),
    `Test C: Different naming convention branches.branch_name <-> sales.branch (${relC?.cardinality}, ${relC?.confidence}%)`
  );

  // Test D — Region relationship
  const relD = findRel(rels, 'regions', 'region_name', 'branches', 'region');
  assert(
    Boolean(relD) && (relD.cardinality === 'one-to-many' || relD.cardinality === 'many-to-one'),
    `Test D: Region relationship regions.region_name <-> branches.region (${relD?.cardinality}, ${relD?.confidence}%)`
  );

  // Test F — One-to-one
  const relF = findRel(rels, 'customer_profiles', 'customer_id', 'customer_preferences', 'customer_id');
  assert(
    relF?.cardinality === 'one-to-one',
    `Test F: One-to-one customer_profiles.customer_id <-> customer_preferences.customer_id (${relF?.cardinality}, ${relF?.confidence}%)`
  );

  // Test G — Many-to-many
  const relG = findRel(rels, 'product_tags_left', 'product_id', 'product_suppliers_right', 'product_id');
  assert(
    relG?.cardinality === 'many-to-many' && relG?.active === false && relG?.tier === 'ambiguous',
    `Test G: Many-to-many detected safely inactive & ambiguous (${relG?.cardinality}, tier=${relG?.tier})`
  );

  // Test H — False-positive protection
  const fpAge = findRel(rels, 'customers', 'customer_age', 'inventory_fp', 'product_age');
  const fpQty = findRel(rels, 'sales', 'quantity', 'inventory_fp', 'stock_quantity');
  const fpBin = findRel(rels, 'sales', 'is_vip', 'inventory_fp', 'is_active');
  assert(!fpAge && !fpQty && !fpBin, 'Test H: False-positive protection blocks customer_age<->product_age, quantity<->stock_quantity, and Yes/No binary columns');

  // Test I — Partial matching (sales has unmatched 'CryptoVoucher')
  assert(
    (relB?.evidence?.unmatchedToKeys ?? 0) >= 1 || (relB?.evidence?.unmatchedFromKeys ?? 0) >= 1,
    `Test I: Partial match reports unmatched category count (L=${relB?.evidence?.unmatchedFromKeys}, R=${relB?.evidence?.unmatchedToKeys})`
  );

  // Test J — Null handling (sales.customer_id has 2 NULLs; must not count as matching keys)
  assert(
    (relA?.evidence?.toNullCount ?? 0) === 2 || (relA?.evidence?.fromNullCount ?? 0) === 2,
    `Test J: NULLs tracked separately and excluded from matches (fromNull=${relA?.evidence?.fromNullCount}, toNull=${relA?.evidence?.toNullCount})`
  );

  // Test K — Composite key
  const relK = rels.find(
    (r) =>
      r.compositeKeys &&
      r.compositeKeys.length === 2 &&
      ((r.fromTable === 'branch_stock' && r.toTable === 'branch_quota') ||
        (r.fromTable === 'branch_quota' && r.toTable === 'branch_stock'))
  );
  assert(Boolean(relK), `Test K: Composite key discovered (branch_id + product_id, ${relK?.cardinality}, ${relK?.confidence}%)`);

  // Candidate tier grouping check
  assert(
    report.tiers && Array.isArray(report.tiers.strong) && Array.isArray(report.tiers.ambiguous) && report.summary.categorical >= 3,
    `Candidate tiers populated (strong=${report.summary.strong}, probable=${report.summary.probable}, possible=${report.summary.possible}, ambiguous=${report.summary.ambiguous}, categorical=${report.summary.categorical})`
  );
} finally {
  cleanup(ws);
}

console.log(`\n========================================`);
console.log(`ALL-COLUMN RELATIONSHIP TESTS: ${passed} PASSED, ${failed} FAILED`);
console.log(`========================================`);
if (failed > 0) {
  console.error('Failures:\n - ' + failures.join('\n - '));
  process.exit(1);
}
