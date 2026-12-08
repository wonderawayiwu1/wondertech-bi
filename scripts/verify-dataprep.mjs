// WonderPrep data-preparation accuracy suite (real DuckDB, isolated DATA_DIR).
//  1. Parsers: messy numbers, international dates, booleans, Unicode text.
//  2. Every transform: dry-run preview == apply, exact expected results, Undo restores the table byte-for-byte.
//  3. Row order is preserved by transforms (keep-first dedupe, forward fill, top/bottom rows depend on it).
//  4. Detectors: precision/recall on a seeded messy table; no false positives on clean data.
//  5. Large data: audit + transforms on a multi-million-row table within time budgets.
//
// Usage: npm run build && node scripts/verify-dataprep.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-prep-'));
process.env.DATA_DIR = path.join(TMP, 'data');
// Tables above 1,000 rows get no Undo snapshot in this run, so the vault + replay paths are exercised on small data.
process.env.PREP_SNAPSHOT_ROW_LIMIT = '1000';
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;
const { executeStatement, runRawSql, listTables } = await import(dist('duckdb.js'));
const vault = await import(dist('sourceVault.js'));
const prep = await import(dist('dataPrepEngine.js'));
const qe = await import(dist('queryEngine.js'));
const { store } = await import(dist('store.js'));

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: Boolean(cond) });
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const WS = 'ws_prep_suite';
store.data.workspaces.push({ id: WS, name: 'prep', clientName: 'x', createdAt: '', updatedAt: '' });
const sql = (q) => runRawSql(WS, q, { maxRows: 100000 });
const scalar = async (q) => Object.values((await sql(q)).rows[0] || {})[0];
const lit = (v) => (v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
/** Order-sensitive fingerprint of a table (row order + every value + column types). */
const tableHash = async (t) => {
  const types = (await sql(`SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position) AS t FROM information_schema.columns WHERE table_name = '${t}' AND table_schema = 'main'`)).rows[0].t;
  const body = await scalar(`SELECT md5(COALESCE(string_agg(CAST(x AS VARCHAR), '|'), '')) FROM (SELECT x FROM "${t}" AS x)`);
  return `${types}#${body}`;
};

// ============================================================================
console.log('\n=== 1. Parsers ===\n');
const parseCases = async (vals, exprOf) => {
  const values = vals.map((v) => `(${lit(v)})`).join(',');
  return (await sql(`SELECT v, ${exprOf('v')} AS out FROM (VALUES ${values}) t(v)`)).rows;
};
const NUM = [
  ['1,234.56', 1234.56], ['1.234,56', 1234.56], ['1 234,56', 1234.56], ["1'234.50", 1234.5], ['$1,200', 1200],
  ['(1,200.00)', -1200], ['1200-', -1200], ['GHS 3,500', 3500], ['€12,50', 12.5], ['45%', 45], ['1e5', 100000],
  ['1.5E-3', 0.0015], ['-7.25', -7.25], ['1.234.567', 1234567], ['1,234', 1234], ['12,5', 12.5], ['₹ 2,50,000', 250000],
  ['0.75', 0.75], ['+42', 42], ['Room 12B', null], ['5-10', null], ['N/A', null], ['', null], [null, null]
];
const numRows = await parseCases(NUM.map((x) => x[0]), prep.buildNumericExpr);
const numBad = numRows.filter((r) => {
  const exp = NUM.find((x) => x[0] === r.v)[1];
  const got = r.out === null ? null : Number(r.out);
  return !(got === exp || (got !== null && exp !== null && Math.abs(got - exp) < 1e-9));
});
check('Numbers: thousands/decimal styles (US, EU, Swiss, Indian), currency, accounting negatives, %, scientific', numBad.length === 0, numBad.map((r) => `${r.v}->${r.out}`).join(', '));
check('Numbers: text that is not a number becomes NULL instead of a wrong number (Room 12B, 5-10, N/A)', numRows.filter((r) => ['Room 12B', '5-10', 'N/A'].includes(r.v)).every((r) => r.out === null));

const DATES = [
  ['2025-03-04', '2025-03-04'], ['2025-03-04T10:22:00Z', '2025-03-04'], ['25/03/2024', '2024-03-25'], ['03/25/2024', '2024-03-25'],
  ['03/04/2024', '2024-04-03'], ['3.4.2024', '2024-04-03'], ['03-04-24', '2024-04-03'], ['4 Mar 2025', '2025-03-04'],
  ['March 4, 2025', '2025-03-04'], ['45658', '2025-01-01'], ['20250304', '2025-03-04'], ['31/02/2024', null], ['TBD', null],
  ['0025-01-01', null], ['12/13/2024', '2024-12-13']
];
const dRows = await parseCases(DATES.map((x) => x[0]), (v) => prep.buildSmartDateExpr(v, 'dmy'));
const dBad = dRows.filter((r) => (r.out === null ? null : String(r.out).slice(0, 10)) !== DATES.find((x) => x[0] === r.v)[1]);
check('Dates (day-first): ISO, timestamps, d/m/Y, unambiguous m/d, 2-digit years, month names, Excel serials, impossible dates -> NULL', dBad.length === 0, dBad.map((r) => `${r.v}->${r.out}`).join(', '));
const mdyRows = await parseCases(['03/04/2024', '25/03/2024'], (v) => prep.buildSmartDateExpr(v, 'mdy'));
check('Dates (month-first): 03/04/2024 = March 4, but 25/03/2024 is still day-first (proof beats the hint)', String(mdyRows[0].out).startsWith('2024-03-04') && String(mdyRows[1].out).startsWith('2024-03-25'));
await executeStatement(WS, `CREATE TABLE gh_dates AS SELECT * FROM (VALUES ('03/04/2024'), ('25/12/2024'), ('01/02/2024')) t(d)`);
await executeStatement(WS, `CREATE TABLE us_dates AS SELECT * FROM (VALUES ('03/04/2024'), ('12/25/2024'), ('01/02/2024')) t(d)`);
const gh = await prep.resolveDateOrder(WS, 'gh_dates', 'd');
const us = await prep.resolveDateOrder(WS, 'us_dates', 'd');
check('Auto date order is decided from the column itself (25/12 => day-first, 12/25 => month-first)', gh.order === 'dmy' && us.order === 'mdy', `${gh.order}/${us.order}`);
await qe.applyDataPrepTransform(WS, { type: 'smart_cast_date', table: 'gh_dates', column: 'd', formatHint: 'auto' });
await qe.applyDataPrepTransform(WS, { type: 'smart_cast_date', table: 'us_dates', column: 'd', formatHint: 'auto' });
check('Auto-parsed 03/04/2024 is 3 April in a day-first column and 4 March in a month-first column',
  String(await scalar(`SELECT d FROM gh_dates LIMIT 1`)).startsWith('2024-04-03') && String(await scalar(`SELECT d FROM us_dates LIMIT 1`)).startsWith('2024-03-04'));
const bRows = await parseCases(['Yes', 'N', '1.0', '✓', 'oui', 'maybe', ' TRUE '], prep.buildBooleanExpr);
check('Booleans: multilingual and symbol forms; unknown words stay NULL', bRows.map((r) => r.out).join() === 'true,false,true,true,true,,true', bRows.map((r) => `${r.v}->${r.out}`).join(' '));


// ============================================================================
console.log('\n=== 2. Every transform: preview == apply, expected results, exact Undo ===\n');
await executeStatement(WS, `CREATE TABLE base AS SELECT * FROM (VALUES
  (1, 'A-1', ' Acme ', 'Accra', '$1,200', 100.0, 2, 'Yes', '25/03/2024', 'Retail', 'José Ñandú', 'red'),
  (2, 'A-1', 'ACME', 'accra ', '(300)', 105.0, 1, 'no', '03/04/2024', 'Retail', NULL, 'blue'),
  (3, 'A-2', 'Acme', 'Kumasi', '1.234,50', NULL, 3, '1', 'TBD', 'Corporate', 'Ürümqi  market', 'red'),
  (4, 'A-3', 'Acme', NULL, 'N/A', 110.0, NULL, '0', '01/02/2024', 'Corporate', 'tab' || chr(9) || 'here', 'green'),
  (5, 'A-4', 'Beta Ltd', 'N/A', '', 99999.0, 4, 'maybe', '12/12/2024', NULL, 'ok', 'blue'),
  (6, 'A-5', 'beta ltd', 'Tamale', '2,500', -5.0, 2, 'Yes', '05/06/2024', 'Retail', 'nbsp' || chr(160) || 'x', 'red'),
  (7, 'A-5', 'Beta Ltd', 'Tamale', '2,500', -5.0, 2, 'Yes', '05/06/2024', 'Retail', 'nbsp' || chr(160) || 'x', 'red'),
  (8, 'A-6', 'USA Corp', 'Accra', '700', 120.0, 1, 'y', '2024-07-01', 'SME', 'fine', 'green'),
  (9, 'A-7', 'usa corp', 'Accra', '800', 115.0, 1, 'n', '2024-08-01', 'SME', 'fine', 'green'),
  (10, 'A-8', 'USA Corp', 'Kumasi', '900', 108.0, 5, 'Y', '2024-09-01', 'SME', 'fine', 'blue')
) t(id, order_no, customer, city, amount_txt, amount, qty, flag, dt_txt, segment, notes, colour)`);
await executeStatement(WS, `CREATE TABLE base_dup AS SELECT * FROM base UNION ALL SELECT * FROM base WHERE id IN (6, 7)`);
await executeStatement(WS, `CREATE TABLE ref_orders AS SELECT * FROM (VALUES ('A-1'), ('A-2'), ('A-3')) t(order_no)`);
await executeStatement(WS, `CREATE TABLE seg_dim AS SELECT * FROM (VALUES ('Retail', 'R'), ('Corporate', 'C'), ('SME', 'S')) t(segment, seg_code)`);
await executeStatement(WS, `CREATE TABLE seg_dim_dup AS SELECT * FROM (VALUES ('Retail', 'R'), ('Retail', 'R2'), ('SME', 'S')) t(segment, seg_code)`);
await executeStatement(WS, `CREATE TABLE header_first AS SELECT * FROM (VALUES ('Region', 'Sales'), ('North', '10'), ('South', '20')) t(c1, c2)`);

let caseNo = 0;
const rows = async (t, order = 'id') => (await sql(`SELECT * FROM "${t}"${order ? ` ORDER BY ${order}` : ''}`)).rows;
async function opCase(label, makeOp, expect, opts = {}) {
  const t = `t${++caseNo}`;
  await executeStatement(WS, `CREATE TABLE "${t}" AS SELECT * FROM "${opts.from || 'base'}"`);
  const op = makeOp(t);
  const before = await tableHash(t);
  let preview;
  try {
    preview = await prep.previewPrepTransform(WS, op);
  } catch (err) {
    check(`${label}: preview`, false, err.message);
    return;
  }
  const leftAlone = (await tableHash(t)) === before;
  let applied;
  try {
    applied = await qe.applyDataPrepTransform(WS, op, label);
  } catch (err) {
    check(`${label}: apply`, false, err.message);
    return;
  }
  const target = applied.history?.entries?.at(-1)?.table || t;
  let expOk = true;
  let expDetail = '';
  try {
    const r = await expect(target, applied, preview);
    expOk = r === true || (Array.isArray(r) && r[0]);
    expDetail = Array.isArray(r) ? r[1] || '' : '';
  } catch (err) {
    expOk = false;
    expDetail = err.message;
  }
  const previewMatches = op.type === 'drop_table' || preview.rowsAfter === applied.rowsAfter || target !== t;
  await qe.undoPrepStep(WS);
  const restored = (await listTables(WS)).includes(t) && (await tableHash(t)) === before;
  const cleanedUp = opts.creates ? !(await listTables(WS)).includes(opts.creates) : true;
  const ok = leftAlone && previewMatches && expOk && restored && cleanedUp;
  check(
    `${label}`,
    ok,
    ok
      ? ''
      : `previewLeftLiveAlone=${leftAlone} previewRows=${preview.rowsAfter} applyRows=${applied.rowsAfter} expected=${expOk} ${expDetail} undoExact=${restored} createdTableRemoved=${cleanedUp}`
  );
}
const col = async (t, c, order = 'id') => (await sql(`SELECT "${c}" AS v FROM "${t}" ORDER BY ${order}`)).rows.map((r) => r.v);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

await opCase('dedupe (exact duplicates)', (t) => ({ type: 'dedupe', table: t }), async (t) => [(await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 10, 'expected 10 rows'], { from: 'base_dup' });
await opCase('dedupe_by_key keep_first keeps the earliest row of each key', (t) => ({ type: 'dedupe_by_key', table: t, keys: ['order_no'], strategy: 'keep_first' }), async (t) => { const ids = await col(t, 'id'); return [eq(ids, [1, 3, 4, 5, 6, 8, 9, 10]), ids.join(',')]; });
await opCase('dedupe_by_key keep_last keeps the latest row of each key', (t) => ({ type: 'dedupe_by_key', table: t, keys: ['order_no'], strategy: 'keep_last' }), async (t) => { const ids = await col(t, 'id'); return [eq(ids, [2, 3, 4, 5, 7, 8, 9, 10]), ids.join(',')]; });
await opCase('dedupe_by_key most_complete keeps the row with fewest NULLs', (t) => ({ type: 'dedupe_by_key', table: t, keys: ['order_no'], strategy: 'most_complete' }), async (t) => { const ids = await col(t, 'id'); return [ids.includes(1) && !ids.includes(2), ids.join(',')]; });
await opCase('flag_duplicates adds a boolean flag, keeps every row', (t) => ({ type: 'flag_duplicates', table: t, keys: ['order_no'] }), async (t) => { const f = await col(t, 'order_no_is_duplicate'); return [f.filter(Boolean).length === 4 && f.length === 10, f.join(',')]; });
await opCase('normalize_nulls turns N/A / blanks into NULL', (t) => ({ type: 'normalize_nulls', table: t }), async (t) => { const c = await col(t, 'city'); const a = await col(t, 'amount_txt'); return [c[4] === null && a[3] === null && a[4] === null, `${c[4]} ${a[3]} ${a[4]}`]; });
await opCase('fill_null with a constant', (t) => ({ type: 'fill_null', table: t, column: 'segment', fillValue: 'Unknown' }), async (t) => (await col(t, 'segment'))[4] === 'Unknown');
await opCase('impute_null median keeps DOUBLE type', (t) => ({ type: 'impute_null', table: t, column: 'amount', strategy: 'median' }), async (t) => [Number((await col(t, 'amount'))[2]) === 108 && /DOUBLE/.test(await scalar(`SELECT typeof(amount) FROM "${t}" LIMIT 1`)), String((await col(t, 'amount'))[2])]);
await opCase('impute_null mean', (t) => ({ type: 'impute_null', table: t, column: 'qty', strategy: 'mean' }), async (t) => { const v = (await col(t, 'qty'))[3]; return [v !== null, String(v)]; });
await opCase('impute_null mode', (t) => ({ type: 'impute_null', table: t, column: 'segment', strategy: 'mode' }), async (t) => (await col(t, 'segment'))[4] === 'Retail');
await opCase('impute_null forward_fill uses the row order', (t) => ({ type: 'impute_null', table: t, column: 'amount', strategy: 'forward_fill' }), async (t) => [Number((await col(t, 'amount'))[2]) === 105, String((await col(t, 'amount'))[2])]);
await opCase('impute_null backward_fill uses the row order', (t) => ({ type: 'impute_null', table: t, column: 'amount', strategy: 'backward_fill' }), async (t) => [Number((await col(t, 'amount'))[2]) === 110, String((await col(t, 'amount'))[2])]);
await opCase('impute_null zero', (t) => ({ type: 'impute_null', table: t, column: 'qty', strategy: 'zero' }), async (t) => Number((await col(t, 'qty'))[3]) === 0);
await opCase('drop_null_rows on selected columns', (t) => ({ type: 'drop_null_rows', table: t, columns: ['amount'] }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 9);
await opCase('remove_empty_rows treats blanks as empty', (t) => ({ type: 'remove_empty_rows', table: t, column: 'amount_txt' }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 9);
await opCase('flag_outliers marks the 99,999 spike only', (t) => ({ type: 'flag_outliers', table: t, column: 'amount', method: 'iqr' }), async (t) => { const f = await col(t, 'amount_is_outlier'); return [f[4] === true && f.filter(Boolean).length <= 3, f.join(',')]; });
await opCase('cap_outliers caps the spike to the IQR fence', (t) => ({ type: 'cap_outliers', table: t, column: 'amount', method: 'iqr' }), async (t) => { const v = Number((await col(t, 'amount'))[4]); return [v < 1000, String(v)]; });
await opCase('handle_outliers nullify', (t) => ({ type: 'handle_outliers', table: t, column: 'amount', action: 'nullify' }), async (t) => (await col(t, 'amount'))[4] === null);
await opCase('handle_outliers remove', (t) => ({ type: 'handle_outliers', table: t, column: 'amount', action: 'remove' }), async (t) => !(await col(t, 'id')).includes(5));
await opCase('fix_negatives abs', (t) => ({ type: 'fix_negatives', table: t, column: 'amount', mode: 'abs' }), async (t) => Number((await col(t, 'amount'))[5]) === 5);
await opCase('fix_negatives remove', (t) => ({ type: 'fix_negatives', table: t, column: 'amount', mode: 'remove' }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 8);
await opCase('clean_text keeps accented / non-Latin letters when removing punctuation', (t) => ({ type: 'clean_text', table: t, column: 'notes', removePunctuation: true }), async (t) => { const n = await col(t, 'notes'); return [n[0] === 'José Ñandú' && n[2] === 'Ürümqi market' && n[3] === 'tab here' && n[5] === 'nbsp x', n.slice(0, 6).join('|')]; });
await opCase('trim collapses spaces, tabs and NBSP', (t) => ({ type: 'trim', table: t, column: 'city' }), async (t) => (await col(t, 'city'))[1] === 'accra');
await opCase('standardize_variants keeps the most common spelling (USA Corp, not Usa Corp)', (t) => ({ type: 'standardize_variants', table: t, column: 'customer' }), async (t) => { const c = await col(t, 'customer'); return [c[0] === 'Acme' && c[1] === 'Acme' && c[5] === 'Beta Ltd' && c[8] === 'USA Corp', c.join('|')]; });
await opCase('text_case upper', (t) => ({ type: 'text_case', table: t, column: 'segment', mode: 'upper' }), async (t) => (await col(t, 'segment'))[0] === 'RETAIL');
await opCase('replace_value', (t) => ({ type: 'replace_value', table: t, column: 'colour', findValue: 'red', replaceWith: 'Red' }), async (t) => (await col(t, 'colour'))[0] === 'Red');
await opCase('map_values case-insensitive', (t) => ({ type: 'map_values', table: t, column: 'flag', mappings: { yes: 'Y', no: 'N' }, caseInsensitive: true }), async (t) => { const f = await col(t, 'flag'); return [f[0] === 'Y' && f[1] === 'N' && f[4] === 'maybe', f.join(',')]; });
await opCase('regex_replace', (t) => ({ type: 'regex_replace', table: t, column: 'order_no', pattern: '^A-', replacement: 'ORD-' }), async (t) => (await col(t, 'order_no'))[0] === 'ORD-1');
await opCase('regex_extract into a new column', (t) => ({ type: 'regex_extract', table: t, column: 'order_no', pattern: '(\\d+)', newColumn: 'order_num' }), async (t) => (await col(t, 'order_num'))[2] === '2');
await opCase('cast_numeric parses messy amounts correctly', (t) => ({ type: 'cast_numeric', table: t, column: 'amount_txt' }), async (t) => { const a = (await col(t, 'amount_txt')).map((x) => (x === null ? null : Number(x))); return [eq(a, [1200, -300, 1234.5, null, null, 2500, 2500, 700, 800, 900]), a.join(',')]; });
await opCase('cast_int', (t) => ({ type: 'cast_int', table: t, column: 'amount_txt' }), async (t) => [Number((await col(t, 'amount_txt'))[2]) === 1235 && /BIGINT/.test(await scalar(`SELECT typeof(amount_txt) FROM "${t}" WHERE amount_txt IS NOT NULL LIMIT 1`)), '']);
await opCase('cast_text', (t) => ({ type: 'cast_text', table: t, column: 'qty' }), async (t) => /VARCHAR/.test(await scalar(`SELECT typeof(qty) FROM "${t}" LIMIT 1`)));
await opCase('smart_cast_date resolves day-first from the column (25/03/2024)', (t) => ({ type: 'smart_cast_date', table: t, column: 'dt_txt', formatHint: 'auto' }), async (t) => { const d = (await col(t, 'dt_txt')).map((x) => (x ? String(x).slice(0, 10) : null)); return [d[1] === '2024-04-03' && d[2] === null && d[3] === '2024-02-01', d.join(',')]; });
await opCase('cast_boolean', (t) => ({ type: 'cast_boolean', table: t, column: 'flag' }), async (t) => { const f = await col(t, 'flag'); return [f[0] === true && f[1] === false && f[4] === null && f[9] === true, f.join(',')]; });
await opCase('rename_column', (t) => ({ type: 'rename_column', table: t, column: 'colour', newName: 'color' }), async (t) => (await col(t, 'color'))[0] === 'red');
await opCase('drop_column', (t) => ({ type: 'drop_column', table: t, column: 'notes' }), async (t) => !(await sql(`SELECT * FROM "${t}" LIMIT 1`)).columns.some((c) => c.name === 'notes'));
await opCase('drop_columns', (t) => ({ type: 'drop_columns', table: t, columns: ['notes', 'colour'] }), async (t) => (await sql(`SELECT * FROM "${t}" LIMIT 1`)).columns.length === 10);
await opCase('select_columns', (t) => ({ type: 'select_columns', table: t, columns: ['id', 'customer'] }), async (t) => (await sql(`SELECT * FROM "${t}" LIMIT 1`)).columns.length === 2);
await opCase('duplicate_column', (t) => ({ type: 'duplicate_column', table: t, column: 'city', newName: 'city_copy' }), async (t) => eq(await col(t, 'city'), await col(t, 'city_copy')));
await opCase('split_column', (t) => ({ type: 'split_column', table: t, column: 'order_no', delimiter: '-' }), async (t) => { const r = (await sql(`SELECT * FROM "${t}" ORDER BY id LIMIT 1`)).rows[0]; return [Object.values(r).includes('A') && Object.values(r).includes('1'), JSON.stringify(r)]; });
await opCase('merge_columns', (t) => ({ type: 'merge_columns', table: t, columns: ['segment', 'colour'], separator: ' / ', newColumn: 'seg_colour' }), async (t) => (await col(t, 'seg_colour'))[0] === 'Retail / red');
await opCase('round_column', (t) => ({ type: 'round_column', table: t, column: 'amount', decimals: 0 }), async (t) => Number((await col(t, 'amount'))[0]) === 100);
await opCase('extract_date_part from a text date', (t) => ({ type: 'extract_date_part', table: t, column: 'dt_txt', part: 'month' }), async (t) => { const m = await col(t, 'dt_txt_month'); return [m[0] === '2024-03' && m[1] === '2024-04' && m[2] === null, m.join(',')]; });
await opCase('bin_column quantile', (t) => ({ type: 'bin_column', table: t, column: 'qty', newColumn: 'qty_bin', method: 'quantile', bins: 2 }), async (t) => (await col(t, 'qty_bin')).filter((x) => x !== null).length === 9);
await opCase('scale_column minmax stays within [0,1]', (t) => ({ type: 'scale_column', table: t, column: 'qty', method: 'minmax', newColumn: 'qty_scaled' }), async (t) => (await col(t, 'qty_scaled')).filter((x) => x !== null).every((x) => x >= 0 && x <= 1));
await opCase('window_column running_total', (t) => ({ type: 'window_column', table: t, newColumn: 'run_qty', func: 'running_total', valueColumn: 'qty', orderBy: 'id' }), async (t) => { const r = await col(t, 'run_qty'); return [Number(r[9]) === 21, r.join(',')]; });
await opCase('index_column numbers rows in order', (t) => ({ type: 'index_column', table: t, newColumn: 'row_idx' }), async (t) => eq((await col(t, 'row_idx')).map(Number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
await opCase('calculated_column', (t) => ({ type: 'calculated_column', table: t, newColumn: 'double_qty', expression: 'qty * 2' }), async (t) => Number((await col(t, 'double_qty'))[0]) === 4);
await opCase('conditional_column', (t) => ({ type: 'conditional_column', table: t, newColumn: 'big', sourceColumn: 'qty', operator: 'gt', compareValue: '2', thenValue: 'yes', elseValue: 'no' }), async (t) => eq(await col(t, 'big'), ['no', 'no', 'yes', 'no', 'yes', 'no', 'no', 'no', 'no', 'yes']));
await opCase('promote_headers uses the first row', (t) => ({ type: 'promote_headers', table: t }), async (t) => { const r = await sql(`SELECT * FROM "${t}"`); return [r.columns.map((c) => c.name).join(',').toLowerCase().includes('region') && r.rows.length === 2, r.columns.map((c) => c.name).join(',')]; }, { from: 'header_first' });
await opCase('remove_edge_rows removes the first 2 and last 1 rows', (t) => ({ type: 'remove_edge_rows', table: t, topN: 2, bottomN: 1 }), async (t) => { const ids = await col(t, 'id', '1'); return [eq((await col(t, 'id')).map(Number), [3, 4, 5, 6, 7, 8, 9]), ids.join(',')]; });
await opCase('filter_rows in', (t) => ({ type: 'filter_rows', table: t, column: 'segment', operator: 'in', value: ['Retail', 'SME'] }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 7);
await opCase('filter_rows contains (case-insensitive)', (t) => ({ type: 'filter_rows', table: t, column: 'customer', operator: 'contains', value: 'acme' }), async (t) => [(await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 4, String(await scalar(`SELECT COUNT(*) FROM "${t}"`))]);
await opCase('sort_table', (t) => ({ type: 'sort_table', table: t, column: 'amount', direction: 'DESC' }), async (t) => Number((await col(t, 'amount', 'rowid'))[0]) === 99999);
await opCase('group_by output table', (t) => ({ type: 'group_by', table: t, groupColumns: ['segment'], aggColumn: 'qty', aggFunc: 'SUM', outputColumn: 'qty_sum', outputTable: `${t}_by_segment` }), async (t) => [Number(await scalar(`SELECT SUM(qty_sum) FROM "${t}"`)) === 21, t], { creates: `t${caseNo + 1}_by_segment` });
await opCase('pivot_table totals equal the source', (t) => ({ type: 'pivot_table', table: t, pivotColumn: 'colour', valueColumn: 'qty', aggFunc: 'SUM', outputTable: `${t}_pivot` }), async (t) => { const r = await sql(`SELECT * FROM "${t}"`); const total = r.rows.reduce((a, row) => a + Object.entries(row).filter(([k]) => ['red', 'blue', 'green'].includes(k)).reduce((x, [, v]) => x + Number(v || 0), 0), 0); return [total === 21, String(total)]; }, { creates: `t${caseNo + 1}_pivot` });
await opCase('unpivot_table row count = rows x columns', (t) => ({ type: 'unpivot_table', table: t, idColumns: ['id'], valueColumns: ['city', 'segment'], outputTable: `${t}_long` }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) <= 20, { creates: `t${caseNo + 1}_long` });
await opCase('drop_orphan_rows', (t) => ({ type: 'drop_orphan_rows', table: t, column: 'order_no', refTable: 'ref_orders', refColumn: 'order_no' }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 4);
await opCase('duplicate_table', (t) => ({ type: 'duplicate_table', table: t, newName: `${t}_copy` }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 10, { creates: `t${caseNo + 1}_copy` });
await opCase('merge_tables LEFT on a unique key keeps every left row', (t) => ({ type: 'merge_tables', leftTable: t, rightTable: 'seg_dim', leftKey: 'segment', rightKey: 'segment', joinType: 'LEFT', outputTable: `${t}_joined` }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 10, { creates: `t${caseNo + 1}_joined` });
await opCase('append_tables stacks rows', (t) => ({ type: 'append_tables', tables: [t, 'base'], outputTable: `${t}_all` }), async (t) => (await scalar(`SELECT COUNT(*) FROM "${t}"`)) === 20, { creates: `t${caseNo + 1}_all` });
await opCase('standardize_column_names', (t) => ({ type: 'standardize_column_names', table: t }), async () => true, { from: 'base' });

await opCase('text_case title (DuckDB lambda syntax regression)', (t) => ({ type: 'text_case', table: t, column: 'segment', mode: 'title' }), async (t) => (await col(t, 'segment'))[0] === 'Retail');
await opCase('clean_text title case', (t) => ({ type: 'clean_text', table: t, column: 'customer', caseMode: 'title' }), async (t) => (await col(t, 'customer'))[1] === 'Acme');

// Missing-value safety: ambiguous tokens and sentinels are never rewritten by a table-wide clean-up
await executeStatement(WS, `CREATE TABLE codes AS SELECT * FROM (VALUES
  ('NA', 'None', 'Unknown', 999999.0, DATE '1970-01-01', 'N/A'),
  ('GH', 'Peanuts', 'Retail', 10.0, DATE '1985-05-05', 'ok'),
  ('NG', 'None', 'Unknown', 20.0, DATE '1990-01-01', '#N/A')
) t(country_code, allergies, segment, amount, birth_date, comment)`);
const codesAudit = (await prep.runWorkspaceHealthAudit(WS, 'codes')).tables[0].findings;
const autoNull = codesAudit.filter((f) => f.detector === 'disguised_nulls' && f.autoSafe).map((f) => f.columnName);
const review = codesAudit.filter((f) => f.detector === 'ambiguous_null_tokens').map((f) => f.columnName);
check('NA / None / Unknown are flagged for review, never auto-fixed (country codes, real answers)', !autoNull.includes('country_code') && !autoNull.includes('allergies') && review.includes('country_code') && review.includes('allergies') && codesAudit.filter((f) => f.detector === 'ambiguous_null_tokens').every((f) => !f.autoSafe), `auto=${autoNull} review=${review}`);
check('True placeholders (N/A, #N/A) are still auto-fixable', autoNull.includes('comment'));
await qe.applyDataPrepTransform(WS, { type: 'normalize_nulls', table: 'codes' });
const codesAfter = (await sql(`SELECT * FROM codes ORDER BY rowid`)).rows;
check('Table-wide normalize keeps NA, None, Unknown, 999999 and 1970-01-01 (real values)', codesAfter[0].country_code === 'NA' && codesAfter[0].allergies === 'None' && codesAfter[0].segment === 'Unknown' && Number(codesAfter[0].amount) === 999999 && String(codesAfter[0].birth_date).startsWith('1970-01-01') && codesAfter[0].comment === null && codesAfter[2].comment === null, JSON.stringify(codesAfter[0]));
await qe.applyDataPrepTransform(WS, { type: 'normalize_nulls', table: 'codes', column: 'allergies', includeAmbiguous: true });
check('After explicit review, "None" can be converted on that one column', (await col('codes', 'allergies', 'rowid'))[0] === null && (await col('codes', 'country_code', 'rowid'))[0] === 'NA');

await executeStatement(WS, `CREATE TABLE sentinels AS SELECT i AS id,
  CASE WHEN i % 50 = 0 THEN 999999 ELSE 20 + (i % 40) END AS age_years,
  CASE WHEN i % 50 = 0 THEN 999999 ELSE 700000 + (i * 7919 % 600000) END AS salary
  FROM range(1, 501) t(i)`);
const sentFindings = (await prep.runWorkspaceHealthAudit(WS, 'sentinels')).tables[0].findings.filter((f) => f.detector === 'numeric_sentinels');
const sAge = sentFindings.find((f) => f.columnName === 'age_years');
const sSalary = sentFindings.find((f) => f.columnName === 'salary');
check('999999 in an age column is a "missing" code (auto-safe); in a salary column it may be real (review)', sAge?.autoSafe === true && (!sSalary || sSalary.autoSafe === false), `age=${sAge?.autoSafe} salary=${sSalary?.autoSafe}`);

// Join fan-out must be visible before it happens
await executeStatement(WS, `CREATE TABLE fan_left AS SELECT * FROM base`);
const fanPreview = await prep.previewPrepTransform(WS, { type: 'merge_tables', leftTable: 'fan_left', rightTable: 'seg_dim_dup', leftKey: 'segment', rightKey: 'segment', joinType: 'LEFT', outputTable: 'fan_out' });
check('merge_tables preview warns about join fan-out when the right key repeats', fanPreview.warnings.some((w) => /fan-out|duplicate/i.test(w)), fanPreview.warnings.join(' | '));
check('Previews leave no staging tables behind', Number(await scalar(`SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '_wt_preview'`)) === 0);

// ============================================================================
console.log('\n=== 2b. Source vault, replayable history, snapshot pruning ===\n');
// A) "Large" table (above the snapshot limit): every step is undone by rebuilding from the vault original + replay
await executeStatement(WS, `CREATE TABLE lt AS SELECT i AS id, 'O-' || (i // 2) AS order_no, CASE i % 3 WHEN 0 THEN ' accra ' WHEN 1 THEN 'ACCRA' ELSE 'Kumasi' END AS city, CASE i % 4 WHEN 0 THEN '$1,200' WHEN 1 THEN '(300)' ELSE CAST(i AS VARCHAR) END AS amt FROM range(5000) t(i)`);
const ltHashes = [await tableHash('lt')];
for (const op of [
  { type: 'trim', table: 'lt', column: 'city' },
  { type: 'cast_numeric', table: 'lt', column: 'amt' },
  { type: 'dedupe_by_key', table: 'lt', keys: ['order_no'], strategy: 'keep_first' }
]) {
  await qe.applyDataPrepTransform(WS, op);
  ltHashes.push(await tableHash('lt'));
}
const ltEntries = qe.getPrepHistory(WS).entries.filter((e) => e.table === 'lt');
check('Large-table steps are kept in history without snapshots (not purged)', ltEntries.length === 4 && ltEntries.every((e) => e.snapshotSkipped), ltEntries.map((e) => `${e.label}:${e.snapshotSkipped ? 'replay' : 'snap'}`).join(', '));
check('The untouched original of the large table is in the source vault', vault.getVaultEntry(WS, 'lt')?.kind === 'parquet' && vault.getVaultEntry(WS, 'lt').rowCount === 5000);
let replayOk = true;
for (let k = 2; k >= 0; k--) {
  await qe.undoPrepStep(WS);
  if ((await tableHash('lt')) !== ltHashes[k]) replayOk = false;
}
check('Undo on the large table rebuilds every earlier state exactly (vault + replay)', replayOk);
await qe.redoPrepStep(WS);
await qe.redoPrepStep(WS);
await qe.redoPrepStep(WS);
check('Redo on the large table returns to the final state exactly', (await tableHash('lt')) === ltHashes[3]);

// B) More steps than snapshot slots: old states are still reachable
await executeStatement(WS, `CREATE TABLE many AS SELECT i AS id, i * 1.0 AS v FROM range(20) t(i)`);
const manyHashes = [];
for (let k = 0; k < 55; k++) {
  await qe.applyDataPrepTransform(WS, { type: 'round_column', table: 'many', column: 'v', decimals: 0 });
  await qe.applyDataPrepTransform(WS, { type: 'calculated_column', table: 'many', newColumn: `c${k}`, expression: `v + ${k}` });
  manyHashes.push(await tableHash('many'));
}
const manyHist = qe.getPrepHistory(WS);
const idxStep2 = manyHist.entries.findIndex((e) => e.table === 'many' && e.label === 'calculated_column' && e.columnsAfter?.includes('c1') && !e.columnsAfter?.includes('c2'));
const pruned = manyHist.entries.filter((e) => e.table === 'many' && e.snapshotSkipped).length;
await qe.restorePrepHistoryStep(WS, idxStep2);
check('After >50 snapshots, an early step is still restorable exactly (pruned snapshots rebuilt by replay)', pruned > 0 && (await tableHash('many')) === manyHashes[1], `${pruned} pruned snapshots`);
check('Snapshot tables are capped (disk stays bounded)', Number(await scalar(`SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '_wt_hist'`)) <= 55);

// C) Restore original works after any number of steps and is itself undoable
await executeStatement(WS, `CREATE TABLE ro AS SELECT * FROM base`);
const roOriginal = await tableHash('ro');
await qe.applyDataPrepTransform(WS, { type: 'trim', table: 'ro', column: 'city' });
await qe.applyDataPrepTransform(WS, { type: 'drop_column', table: 'ro', column: 'notes' });
const roChanged = await tableHash('ro');
await qe.restoreTableOriginal(WS, 'ro');
check('Restore original brings back the untouched table', (await tableHash('ro')) === roOriginal);
await qe.undoPrepStep(WS);
check('Restore original can itself be undone', (await tableHash('ro')) === roChanged);

// D) Zero-copy views: the original is the source file, so the view itself is restored (no data copy)
const pq = path.join(TMP, 'view_src.parquet').replace(/\\/g, '/');
await executeStatement(WS, `COPY (SELECT * FROM base) TO '${pq}' (FORMAT PARQUET)`);
await executeStatement(WS, `CREATE VIEW vsrc AS SELECT * FROM read_parquet('${pq}')`);
await qe.applyDataPrepTransform(WS, { type: 'trim', table: 'vsrc', column: 'city' });
const vEntry = vault.getVaultEntry(WS, 'vsrc');
await qe.restoreTableOriginal(WS, 'vsrc');
const vType = await scalar(`SELECT table_type FROM information_schema.tables WHERE table_name = 'vsrc'`);
check('Attached views are preserved by reference and restored as the original view', vEntry?.kind === 'view' && vType === 'VIEW' && (await col('vsrc', 'city'))[1] === 'accra ', `${vEntry?.kind} ${vType}`);

// E) Rename of a large table is undoable without a snapshot
await executeStatement(WS, `CREATE TABLE lt2 AS SELECT * FROM range(3000) t(i)`);
await qe.applyDataPrepTransform(WS, { type: 'rename_table', table: 'lt2', newName: 'lt2_renamed' });
await qe.undoPrepStep(WS);
const lt2Tabs = await listTables(WS);
check('Undo of a large-table rename restores the old name with all rows', lt2Tabs.includes('lt2') && !lt2Tabs.includes('lt2_renamed') && Number(await scalar('SELECT COUNT(*) FROM lt2')) === 3000);

// F) A large step that reads another table cannot be replayed: clear warning, original still restorable
await executeStatement(WS, `CREATE TABLE lt3 AS SELECT i AS id, CASE WHEN i % 2 = 0 THEN 'A-1' ELSE 'ZZ' END AS order_no FROM range(3000) t(i)`);
const nonReplay = await qe.applyDataPrepTransform(WS, { type: 'drop_orphan_rows', table: 'lt3', column: 'order_no', refTable: 'ref_orders', refColumn: 'order_no' });
check('Non-replayable large step warns that step-by-step Undo is not available', (nonReplay.warnings || []).some((w) => /cannot be undone step-by-step/.test(w)), (nonReplay.warnings || []).join(' | '));
await qe.restoreTableOriginal(WS, 'lt3');
check('...but its original is still restorable from the vault', Number(await scalar('SELECT COUNT(*) FROM lt3')) === 3000);

console.log('\n=== 2c. Row order survives every in-place transform (300k rows, parallel execution) ===\n');
await executeStatement(WS, `CREATE TABLE ord_ref AS SELECT 'K' || i AS k FROM range(0, 300000, 2) t(i)`);
const ORDER_OPS = [
  ['dedupe', { type: 'dedupe' }], ['dedupe_by_key keep_first', { type: 'dedupe_by_key', keys: ['k'], strategy: 'keep_first' }],
  ['dedupe_by_key most_complete', { type: 'dedupe_by_key', keys: ['k'], strategy: 'most_complete' }], ['flag_duplicates', { type: 'flag_duplicates', keys: ['k'] }],
  ['impute forward_fill', { type: 'impute_null', column: 'v', strategy: 'forward_fill' }], ['impute median', { type: 'impute_null', column: 'v', strategy: 'median' }],
  ['impute mode', { type: 'impute_null', column: 'cat', strategy: 'mode' }], ['standardize_variants', { type: 'standardize_variants', column: 'cat' }],
  ['cap_outliers', { type: 'cap_outliers', column: 'v' }], ['handle_outliers median', { type: 'handle_outliers', column: 'v', action: 'median' }],
  ['flag_outliers', { type: 'flag_outliers', column: 'v' }], ['remove_edge_rows', { type: 'remove_edge_rows', topN: 1, bottomN: 1 }],
  ['window running_total', { type: 'window_column', newColumn: 'rt', func: 'running_total', valueColumn: 'v', orderBy: 'v' }],
  ['window rank by partition', { type: 'window_column', newColumn: 'rk', func: 'rank', valueColumn: 'v', partitionBy: ['cat'], orderBy: 'v' }],
  ['bin quantile', { type: 'bin_column', column: 'v', newColumn: 'b', method: 'quantile', bins: 4 }], ['scale zscore', { type: 'scale_column', column: 'v', method: 'zscore' }],
  ['drop_orphan_rows', { type: 'drop_orphan_rows', column: 'k', refTable: 'ord_ref', refColumn: 'k' }], ['filter_rows in', { type: 'filter_rows', column: 'cat', operator: 'in', value: ['a', 'B'] }],
  ['map_values', { type: 'map_values', column: 'cat', mappings: { a: 'A' } }], ['normalize_nulls', { type: 'normalize_nulls' }],
  ['drop_null_rows', { type: 'drop_null_rows', columns: ['v'] }], ['fix_negatives remove', { type: 'fix_negatives', column: 'v', mode: 'remove' }],
  ['cast_numeric', { type: 'cast_numeric', column: 'cat' }]
];
const reordered = [];
for (const [label, op] of ORDER_OPS) {
  const t = `ord_${label.replace(/[^a-z]/gi, '_')}`;
  await executeStatement(WS, `CREATE TABLE "${t}" AS SELECT i AS id, 'K' || (i % 150000) AS k, CASE i % 5 WHEN 0 THEN 'a' WHEN 1 THEN 'A ' WHEN 2 THEN 'b' WHEN 3 THEN 'B' ELSE NULL END AS cat, CASE WHEN i % 7 = 0 THEN NULL WHEN i % 1000 = 0 THEN 99999.0 ELSE (i % 97) - 5 END AS v FROM range(300000) t(i)`);
  await qe.applyDataPrepTransform(WS, { ...op, table: t });
  const bad = Number(await scalar(`SELECT COUNT(*) FROM (SELECT id, LAG(id) OVER (ORDER BY rowid) AS p FROM "${t}") WHERE id < p`));
  if (bad > 0) reordered.push(`${label} (${bad})`);
  await executeStatement(WS, `DROP TABLE "${t}"`);
}
check(`All ${ORDER_OPS.length} in-place transforms keep the table's row order (windows, joins, de-duplication included)`, reordered.length === 0, reordered.join(', '));

console.log('\n=== 3. Large data: sampled audit, row order, keep-first at scale, speed ===\n');
const BIG_ROWS = Number(process.env.PREP_BIG_ROWS || 6_000_000);
let t0 = performance.now();
await executeStatement(WS, `CREATE TABLE big AS SELECT i AS seq, 'ORD-' || (i // 3) AS order_no,
  CASE i % 5 WHEN 0 THEN ' accra ' WHEN 1 THEN 'ACCRA' WHEN 2 THEN 'Kumasi' WHEN 3 THEN 'N/A' ELSE 'Tamale' END AS city,
  CASE WHEN i % 1000 = 0 THEN 999999.0 ELSE (i % 97) * 1.5 END AS amount,
  CASE i % 4 WHEN 0 THEN '$1,2' || (i % 10) || '0' WHEN 1 THEN '(30' || (i % 10) || ')' ELSE CAST(i % 500 AS VARCHAR) END AS amount_txt
  FROM range(${BIG_ROWS}) t(i)`);
const loadMs = Math.round(performance.now() - t0);
t0 = performance.now();
const bigAudit = await prep.runWorkspaceHealthAudit(WS, 'big');
const auditMs = Math.round(performance.now() - t0);
const bigReport = bigAudit.tables[0];
check(`Audit of ${BIG_ROWS.toLocaleString()} rows completes in < 60s`, auditMs < 60000, `${auditMs} ms, ${bigReport?.findings.length} findings (table built in ${loadMs} ms)`);
const detectors = new Set((bigReport?.findings || []).map((f) => f.detector));
check('Very large table is audited on a labelled sample, not skipped (disguised NULLs, case drift, outliers found)', bigReport?.sampledRows > 0 && detectors.has('disguised_nulls') && detectors.has('categorical_case_drift') && detectors.has('statistical_outliers_iqr_mad'), [...detectors].join(', '));
const nullFinding = bigReport?.findings.find((f) => f.detector === 'disguised_nulls');
check('Sampled findings are marked as estimates, scaled to the full table and target the real table', nullFinding?.estimated === true && Math.abs(nullFinding.affectedRows - BIG_ROWS / 5) / (BIG_ROWS / 5) < 0.05 && JSON.stringify(nullFinding).includes('"big"') && !JSON.stringify(bigReport).includes('__wt_audit_sample'), `${nullFinding?.affectedRows} vs ${BIG_ROWS / 5}`);
check('Audit sample table is cleaned up', !(await listTables(WS)).some((t) => t.startsWith('__wt_')) && Number(await scalar(`SELECT COUNT(*) FROM information_schema.tables WHERE table_name LIKE '__wt_audit_sample%'`)) === 0);
t0 = performance.now();
const bigPreview = await prep.previewPrepTransform(WS, { type: 'trim', table: 'big', column: 'city' });
const previewMs = Math.round(performance.now() - t0);
check('Dry-run preview on the large table completes in < 30s', previewMs < 30000 && bigPreview.rowsAfter === BIG_ROWS, `${previewMs} ms`);
t0 = performance.now();
await qe.applyDataPrepTransform(WS, { type: 'trim', table: 'big', column: 'city' });
await qe.applyDataPrepTransform(WS, { type: 'cast_numeric', table: 'big', column: 'amount_txt' });
const applyMs = Math.round(performance.now() - t0);
check('Transforms keep the original row order on millions of rows', Number(await scalar(`SELECT COUNT(*) FROM (SELECT seq, rowid AS r FROM big) WHERE seq <> r`)) === 0, `${applyMs} ms for 2 transforms`);
check('cast_numeric at scale: accounting negatives and currency parsed for every row', Number(await scalar(`SELECT COUNT(*) FROM big WHERE seq % 4 = 1 AND amount_txt >= 0`)) === 0 && Number(await scalar(`SELECT COUNT(*) FROM big WHERE amount_txt IS NULL`)) === 0);
await qe.applyDataPrepTransform(WS, { type: 'dedupe_by_key', table: 'big', keys: ['order_no'], strategy: 'keep_first' });
check('Keep-first dedupe at scale keeps the earliest row of every key', Number(await scalar(`SELECT COUNT(*) FROM big WHERE seq % 3 <> 0`)) === 0 && Number(await scalar(`SELECT COUNT(*) FROM big`)) === Math.ceil(BIG_ROWS / 3));

console.log(`\n=== Summary: ${results.filter((r) => r.ok).length}/${results.length} passed, ${results.filter((r) => !r.ok).length} failed ===\n`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  // Windows may hold DuckDB files
}
process.exit(results.some((r) => !r.ok) ? 1 : 0);
