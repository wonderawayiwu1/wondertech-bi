/**
 * Spreadsheet upload parser verification (security + data fidelity).
 *
 * The upload path parses untrusted .xlsx/.xls/.xlsb/.ods/.fods files. SheetJS 0.18.5 had public advisories for
 * crafted files (CVE-2023-30533 prototype pollution, CVE-2024-22363 ReDoS); the reader now requires >= 0.20.2.
 * This suite checks the version gate, feeds crafted workbooks with prototype-pollution bait in every place a name
 * can appear, and verifies end to end (ingest -> DuckDB) that numbers keep every digit and dates are real dates.
 *
 * Note: the exact proof-of-concept files for those CVEs are not public in this repo, so the pollution test is bait
 * in sheet names, defined names, custom/core properties, comments and cell text, plus the version gate.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSXNs from 'xlsx';

const XLSX = typeof XLSXNs.read === 'function' ? XLSXNs : XLSXNs.default;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-sheet-'));
process.env.DATA_DIR = path.join(TMP, 'data');
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;

const { ingestUploadedFiles, runRawSql } = await import(dist('duckdb.js'));
const { store } = await import(dist('store.js'));
const { spreadsheetToCsvSheets, assertPatchedSheetJs } = await import(dist('spreadsheetReader.js'));

let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

/** Build a workbook with exact date serials (numbers + date formats, like Excel stores them). */
function sampleWorkbook() {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['id', 'name', 'big_id', 'amount', 'day', 'ts', 'pct'],
    [1, 'Alpha', 12345678901234, 1234.5, 0, 0, 0.25],
    [2, 'Béta "q", inc', 98765432109876, -0.000123, 0, 0, 0.5]
  ]);
  const setDate = (addr, serial, z) => { ws[addr] = { t: 'n', v: serial, z }; };
  setDate('E2', 45306, 'm/d/yy');            // 2024-01-15, Excel's default short date format
  setDate('E3', 36525, 'dd/mm/yyyy');        // 1999-12-31
  setDate('F2', 45306.2708333333, 'm/d/yy h:mm'); // 2024-01-15 06:30
  setDate('F3', 36585 + 0.9999884259, 'yyyy-mm-dd hh:mm:ss'); // 2000-02-29 23:59:59
  ws.G2.z = '0%';
  ws.G3.z = '0%';
  XLSX.utils.book_append_sheet(wb, ws, 'Sales');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Empty');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['k', 'v'], ['a', 1], ['b', 2.25]]), 'Second Sheet');
  return wb;
}

try {
  console.log('\n=== 1. Patched parser version gate ===\n');
  check(`Installed SheetJS is a patched build (${XLSX.version})`, !throws(() => assertPatchedSheetJs()));
  check('Gate refuses the vulnerable 0.18.5 and 0.19.2 builds',
    throws(() => assertPatchedSheetJs('0.18.5')) && throws(() => assertPatchedSheetJs('0.19.2')) && !throws(() => assertPatchedSheetJs('0.20.2')));

  console.log('\n=== 2. Crafted workbooks: prototype-pollution bait ===\n');
  const protoKeysBefore = Object.getOwnPropertyNames(Object.prototype).sort().join(',');
  const crafted = XLSX.utils.book_new();
  const baitSheet = XLSX.utils.aoa_to_sheet([['__proto__', 'constructor', 'prototype'], ['{"polluted":1}', '__proto__[polluted]', 'x']]);
  baitSheet.A1.c = [{ a: '__proto__', t: 'constructor.prototype.polluted' }];
  XLSX.utils.book_append_sheet(crafted, baitSheet, '__proto__');
  XLSX.utils.book_append_sheet(crafted, XLSX.utils.aoa_to_sheet([['a'], [1]]), 'constructor');
  crafted.Workbook = { Names: [{ Name: '__proto__', Ref: "'__proto__'!$A$1" }, { Name: 'polluted', Ref: "'__proto__'!$A$2" }] };
  crafted.Props = { Title: '__proto__', Author: 'constructor' };
  crafted.Custprops = Object.defineProperty({ polluted: 'yes' }, '__proto__', { value: 'polluted', enumerable: true });
  const results = {};
  for (const bookType of ['xlsx', 'xlsb', 'xls', 'ods']) {
    try {
      const buf = XLSX.write(crafted, { type: 'buffer', bookType });
      const parsed = spreadsheetToCsvSheets(buf);
      results[bookType] = parsed.sheets.map((s) => s.sheetName).join('|');
    } catch (err) {
      results[bookType] = `error: ${err.message}`;
    }
  }
  // Raw XML variant: custom property named __proto__ injected straight into docProps/custom.xml.
  try {
    const base = XLSX.write({ ...crafted, Custprops: { bait: 'x' } }, { type: 'buffer', bookType: 'xlsx' });
    const cfb = XLSX.CFB.read(base, { type: 'buffer' });
    const entry = XLSX.CFB.find(cfb, '/docProps/custom.xml');
    if (entry) {
      entry.content = Buffer.from(Buffer.from(entry.content).toString('utf8').replace(/name="bait"/g, 'name="__proto__"'));
      const tampered = XLSX.CFB.write(cfb, { type: 'buffer', fileType: 'zip' });
      spreadsheetToCsvSheets(Buffer.from(tampered));
      results.rawCustomXml = 'parsed';
    } else {
      results.rawCustomXml = 'no custom.xml';
    }
  } catch (err) {
    results.rawCustomXml = `error: ${err.message}`;
  }
  const protoKeysAfter = Object.getOwnPropertyNames(Object.prototype).sort().join(',');
  check('Parsing crafted workbooks never pollutes Object.prototype',
    protoKeysAfter === protoKeysBefore && {}.polluted === undefined && Object.prototype.polluted === undefined, JSON.stringify(results));
  check('Crafted sheet names are kept as plain data (sheet "__proto__" read back by name)', results.xlsx === '__proto__|constructor', results.xlsx);

  console.log('\n=== 3. Data fidelity (reader) ===\n');
  const formats = ['xlsx', 'xls', 'xlsb', 'ods', 'fods'];
  const outputs = {};
  for (const bt of formats) outputs[bt] = spreadsheetToCsvSheets(XLSX.write(sampleWorkbook(), { type: 'buffer', bookType: bt }));
  const salesCsv = outputs.xlsx.sheets[0].csv.split('\n');
  check('Large numbers keep every digit (no 1.23457E+13)', salesCsv[1].includes('12345678901234') && !/E\+/.test(outputs.xlsx.sheets[0].csv), salesCsv[1]);
  check('Date cells become ISO dates regardless of their display format (m/d/yy, dd/mm/yyyy)',
    salesCsv[1].includes(',2024-01-15,') && salesCsv[2].includes(',1999-12-31,'), `${salesCsv[1]} / ${salesCsv[2]}`);
  check('Date-time cells keep the time of day (leap day 2000-02-29 23:59:59 included)',
    salesCsv[1].includes('2024-01-15 06:30:00') && salesCsv[2].includes('2000-02-29 23:59:59'));
  check('Percent cells export their stored value (0.25), not display text', salesCsv[1].endsWith(',0.25'), salesCsv[1]);
  check('Quotes and commas in text are CSV-escaped', salesCsv[2].includes('"Béta ""q"", inc"'));
  check('Empty sheets are skipped but still counted for table naming',
    outputs.xlsx.totalSheets === 3 && outputs.xlsx.sheets.map((s) => s.sheetName).join('|') === 'Sales|Second Sheet');
  const sameEverywhere = formats.every((bt) => JSON.stringify(outputs[bt]) === JSON.stringify(outputs.xlsx));
  check('xlsx, xls, xlsb, ods and fods give identical CSV', sameEverywhere,
    formats.filter((bt) => JSON.stringify(outputs[bt]) !== JSON.stringify(outputs.xlsx)).join(','));
  const wb1904 = sampleWorkbook();
  wb1904.Workbook = { WBProps: { date1904: true } };
  wb1904.Sheets.Sales.E2 = { t: 'n', v: 45306 - 1462, z: 'm/d/yy' };
  const csv1904 = spreadsheetToCsvSheets(XLSX.write(wb1904, { type: 'buffer', bookType: 'xlsx' })).sheets[0].csv.split('\n')[1];
  check('1904 date system (older Mac workbooks) is honoured', csv1904.includes(',2024-01-15,'), csv1904);

  console.log('\n=== 4. End to end: upload -> DuckDB types and values ===\n');
  const ws = `ws_sheet_${Date.now()}`;
  store.data.workspaces.push({ id: ws, name: ws, clientName: 'Test', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const tmpFile = path.join(TMP, 'quarterly report.xlsx');
  fs.writeFileSync(tmpFile, XLSX.write(sampleWorkbook(), { type: 'buffer', bookType: 'xlsx' }));
  const ingested = await ingestUploadedFiles(ws, [{ originalName: 'quarterly report.xlsx', tempPath: tmpFile }], 'separate');
  const names = ingested.tablesCreated.map((t) => t.name).sort();
  check('Multi-sheet workbook creates one table per non-empty sheet with sheet-suffixed names', names.length === 2 && names.some((n) => /sales/i.test(n)) && names.some((n) => /second/i.test(n)), names.join(','));
  const salesTable = ingested.tablesCreated.find((t) => /sales/i.test(t.name));
  const types = Object.fromEntries(salesTable.columns.map((c) => [c.name, String(c.type).toUpperCase()]));
  check('DuckDB types: day = DATE, ts = TIMESTAMP, big_id = integer (ingest renames reserved "day" to "_day")', types._day === 'DATE' && types.ts.startsWith('TIMESTAMP') && /INT/.test(types.big_id), JSON.stringify(types));
  const res = await runRawSql(ws, `SELECT CAST(big_id AS VARCHAR) AS b, CAST(_day AS VARCHAR) AS d, CAST(ts AS VARCHAR) AS t FROM "${salesTable.name}" ORDER BY id`);
  check('DuckDB values: exact big ids, real dates and times',
    res.rows[0].b === '12345678901234' && res.rows[1].b === '98765432109876' && res.rows[0].d === '2024-01-15' && res.rows[1].d === '1999-12-31' && res.rows[0].t === '2024-01-15 06:30:00',
    JSON.stringify(res.rows));
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n=== Spreadsheet Upload Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
