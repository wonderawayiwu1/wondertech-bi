/**
 * Reads user-uploaded spreadsheets (.xlsx, .xls, .xlsb, .ods, .fods) into one CSV text per sheet.
 *
 * Uses SheetJS >= 0.20.3 (vendor CDN build). 0.18.5 had public advisories for crafted files
 * (CVE-2023-30533 prototype pollution, CVE-2024-22363 ReDoS); `assertPatchedSheetJs` refuses to parse with an older build.
 *
 * Values come from what the cell STORES, not from Excel's display text:
 * - numbers are written in full (display text turned 12345678901234 into "1.23457E+13", losing digits);
 * - date cells become ISO `yyyy-mm-dd`, or `yyyy-mm-dd hh:mm:ss` when any cell in that column has a time,
 *   computed from the serial with pure UTC arithmetic, so the server's timezone can never shift a date;
 * - text, booleans (TRUE/FALSE) and error codes (#DIV/0!) are kept as before.
 */
import fs from 'node:fs/promises';
import * as XLSXNamespace from 'xlsx';
// The ESM build's named exports are complete (its `default` object lacks `version`); fall back to `default` for CJS interop.
const XLSX = typeof XLSXNamespace.read === 'function' ? XLSXNamespace : (XLSXNamespace as unknown as { default: typeof XLSXNamespace }).default;

type Cell = XLSXNamespace.CellObject;
type Sheet = XLSXNamespace.WorkSheet;

const MIN_SAFE_VERSION = [0, 20, 2];

export function assertPatchedSheetJs(version: string = XLSX.version): void {
  const parts = version.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if (parts[i] > MIN_SAFE_VERSION[i]) return;
    if (parts[i] < MIN_SAFE_VERSION[i]) {
      throw new Error(`Spreadsheet parser xlsx ${version} has known security advisories; ${MIN_SAFE_VERSION.join('.')} or later is required.`);
    }
  }
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Excel serial -> { date: 'yyyy-mm-dd', time: 'hh:mm:ss' | null } in pure UTC arithmetic. */
function serialToParts(serial: number, date1904: boolean): { date: string; time: string | null; dateless: boolean } | null {
  if (!Number.isFinite(serial)) return null;
  let s = date1904 ? serial + 1462 : serial;
  // Excel's fictitious 1900-02-29 (serial 60): serials 1..60 are one day "ahead" of the real calendar.
  if (!date1904 && s < 61) s += 1;
  const totalSeconds = Math.round(s * 86400);
  const days = Math.floor(totalSeconds / 86400);
  const secs = totalSeconds - days * 86400;
  const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
  if (Number.isNaN(d.getTime())) return null;
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = secs === 0 ? null : `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
  return { date, time, dateless: Math.floor(serial) === 0 && serial >= 0 };
}

function forEachCell(ws: Sheet, fn: (cell: Cell, col: number) => void): void {
  const dense = (ws as unknown as { '!data'?: (Cell | undefined)[][] })['!data'];
  if (Array.isArray(dense)) {
    for (const row of dense) {
      if (!row) continue;
      for (let c = 0; c < row.length; c++) if (row[c]) fn(row[c] as Cell, c);
    }
    return;
  }
  for (const key of Object.keys(ws)) {
    if (key[0] === '!') continue;
    fn(ws[key] as Cell, XLSX.utils.decode_cell(key).c);
  }
}

const isDateCell = (cell: Cell): boolean =>
  cell.t === 'n' && typeof cell.z === 'string' && XLSX.SSF.is_date(cell.z) && typeof cell.v === 'number';

/** Overwrite each cell's display text with its stored value, then let SheetJS do the CSV quoting. */
function normalizeSheetForCsv(ws: Sheet, date1904: boolean): void {
  // Pass 1: columns where any date cell carries a time of day are written as timestamps throughout.
  const timeCols = new Set<number>();
  forEachCell(ws, (cell, col) => {
    if (!isDateCell(cell)) return;
    const p = serialToParts(cell.v as number, date1904);
    if (p?.time) timeCols.add(col);
  });
  // Pass 2: replace display text.
  forEachCell(ws, (cell, col) => {
    if (cell.t === 'n' && typeof cell.v === 'number') {
      if (isDateCell(cell)) {
        const p = serialToParts(cell.v, date1904);
        if (p) {
          cell.w = p.dateless ? (p.time ?? '00:00:00') : timeCols.has(col) ? `${p.date} ${p.time ?? '00:00:00'}` : p.date;
          return;
        }
      }
      cell.w = String(cell.v);
    } else if (cell.t === 'd' && cell.v instanceof Date) {
      // Only produced with cellDates; kept for safety. Dates here are already UTC instants.
      const iso = cell.v.toISOString();
      cell.w = iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
    } else if (cell.t === 's' && typeof cell.v === 'string') {
      cell.w = cell.v;
    }
  });
}

const isBlankCell = (cell: Cell | undefined): boolean =>
  !cell || cell.v === undefined || cell.v === null || (typeof cell.v === 'string' && cell.v.trim() === '');

/**
 * Shrink the sheet's range to the cells that hold a value.
 *
 * Excel's recorded used range (`!ref`) also covers cells that were only formatted, resized or cleared, so a
 * sheet with data in A:H can report A:AN. Exporting that range invented one empty "columnNN" per phantom
 * column (and empty rows at the bottom). Only the outer edges are trimmed: an empty row or column INSIDE the
 * data is part of the sheet's layout and is kept exactly as it is.
 */
function trimToUsedCells(ws: Sheet): boolean {
  let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
  const dense = (ws as unknown as { '!data'?: (Cell | undefined)[][] })['!data'];
  const visit = (cell: Cell | undefined, r: number, c: number) => {
    if (isBlankCell(cell)) return;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  };
  if (Array.isArray(dense)) {
    dense.forEach((row, r) => row?.forEach((cell, c) => visit(cell, r, c)));
  } else {
    for (const key of Object.keys(ws)) {
      if (key[0] === '!') continue;
      const { r, c } = XLSX.utils.decode_cell(key);
      visit(ws[key] as Cell, r, c);
    }
  }
  if (maxR < 0) return false;
  // A column with no header and no value in any row (a spacer between blocks) is not a column of the data:
  // remove it, shifting the cells on its right, so it does not become an empty "columnN".
  if (Array.isArray(dense)) {
    const emptyCols: number[] = [];
    for (let c = minC; c <= maxC; c++) {
      let used = false;
      for (let r = minR; r <= maxR && !used; r++) used = !isBlankCell(dense[r]?.[c]);
      if (!used) emptyCols.push(c);
    }
    if (emptyCols.length) {
      for (let r = minR; r <= maxR; r++) {
        const row = dense[r];
        if (!row) continue;
        for (let i = emptyCols.length - 1; i >= 0; i--) if (emptyCols[i] < row.length) row.splice(emptyCols[i], 1);
      }
      maxC -= emptyCols.length;
    }
  }
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: minR, c: minC }, e: { r: maxR, c: maxC } });
  return true;
}

/**
 * Parse a spreadsheet buffer into one CSV text per non-empty sheet, in workbook order.
 * `totalSheets` counts every sheet, empty ones included (upload table naming depends on it).
 */
export function spreadsheetToCsvSheets(buffer: Buffer): { sheets: { sheetName: string; csv: string }[]; totalSheets: number } {
  assertPatchedSheetJs();
  const wb = XLSX.read(buffer, { type: 'buffer', dense: true, cellNF: true, cellDates: false, cellHTML: false, cellFormula: false });
  const date1904 = Boolean(wb.Workbook?.WBProps?.date1904);
  const out: { sheetName: string; csv: string }[] = [];
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    if (!trimToUsedCells(ws)) continue;
    normalizeSheetForCsv(ws, date1904);
    const csv = XLSX.utils.sheet_to_csv(ws);
    if (csv.trim()) out.push({ sheetName, csv });
  }
  return { sheets: out, totalSheets: wb.SheetNames.length };
}

export async function spreadsheetToCsvSheetsFile(filePath: string): Promise<{ sheets: { sheetName: string; csv: string }[]; totalSheets: number }> {
  const buffer = await fs.readFile(filePath);
  return spreadsheetToCsvSheets(buffer);
}
