# Visual Intelligence — Phase 2 Progress

**Last updated:** 2026-12-08
Findings F1–F13 are defined in `VISUAL_INTELLIGENCE_PHASE2_BASELINE.md`.

## Done and verified

| Finding | Fix | Verified by |
|---|---|---|
| F1 IDOR | `auth.ts` `targetWorkspaceId` now resolves `:dashboardId` to its workspace, so the normal workspace-access and row-level-security gates apply. An unknown id gets 404. | verify-security: design PUT and the three export kinds return 404 for another editor; the owner still gets 200. |
| F2 SVG bypass | The regex sanitizer was replaced by an allowlist tokenizer that rebuilds the SVG. It rejects DOCTYPE and ENTITY, requires an `<svg>` root, drops disallowed elements together with their children, allows only `#` hrefs and local `url(#…)`, and re-escapes every attribute. | verify-visual-assets: 19-payload corpus. No payload survives, and the built-in SVGs are unchanged. |
| F3 Upload dims | Real dimensions are now read from PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X and SVG width/height/viewBox. A non-SVG upload whose dimensions cannot be read is refused, and images over 40 MP are refused. | verify-visual-assets (320×120 PNG read correctly; pixel bomb and bad signature refused). verify-visual-intelligence now uploads a real 1×1 PNG and checks the dimensions. The old 12-byte fake was rightly rejected, so that fixture was replaced; the test is stronger, not weaker. |
| F4 Injection | New `visualValidation.ts` adds strict grammars for colors, fonts, lengths, shadows, ids, enums and numeric ranges. The checks run in three places. **Theme save:** rejects with 400, and an edit no longer uses a raw `Object.assign`. **Design save:** rejects with 400. **Export render:** `safeThemeForRender` and `clampNumber` replace unsafe stored values with the built-in defaults, which covers legacy data saved before validation existed. | verify-visual-intelligence §6. verify-security: 5 payloads are rejected and the saved design is unchanged. 8 themes, 12 templates and 120 server-generated design configs (recommend × modes × 9 styling prompts) all pass, so legitimate designs are unaffected. |
| F5 Bypass | The generic dashboard update now drops `designHistory`. It validates `designConfig` whenever the value differs from the stored one; the UI echoing the stored design back unchanged still works. | verify-security: generic PUT with a payload returns 400. |
| F6 Truncation | Each exported visual now knows how many rows its query really returns (a `COUNT(*)` runs only when the result was trimmed). HTML shows "Showing N of M rows. Export to Excel for the full data." under any trimmed chart or table. Excel writes up to `VISUAL_EXCEL_MAX_ROWS` rows per visual (default 100,000; Excel's limit is 1,048,575). The summary sheet has the columns Row Count (true total), Rows Exported and Complete (Yes / NO – capped / ERROR). | verify-visual-intelligence §7: 1,000-row table and chart. |
| F7 Dates | DATE and TIMESTAMP columns are written as real Excel date serials (UTC, so there is no timezone drift), formatted `yyyy-mm-dd` or `yyyy-mm-dd hh:mm:ss`. | §7: 2024-01-01 is serial 45292, and 06:30 is kept. |
| F8 Empty | Data sheets are built from the column list, so a result with no rows still has its header row. | §7 |
| F10 Excel styling | The dashboard Excel export now uses `exceljs` 4.4.0 (MIT) instead of SheetJS CE. Header rows use the theme color as a solid fill with contrasting bold text, and are frozen with an autofilter. Decimal columns get `#,##0.00`; DATE gets `yyyy-mm-dd` and TIMESTAMP `yyyy-mm-dd hh:mm:ss` as real dates. Column widths follow the content. The summary sheet has a title band, zebra rows, colored status (green complete, amber capped, red error) and the org footer. A raster org logo (PNG/JPEG/GIF) is embedded as a real image; Excel cannot embed SVG. A capped sheet carries a cell note "Showing N of M rows". Formula-looking text stays plain text, so there is no formula injection. BIGINT values beyond 2^53 are kept exactly as text. Sheet names are unique case-insensitively and follow Excel's rules. | verify-visual-intelligence §7 reads the file back with exceljs (styles, freeze, filter, formats, logo image, status colors), compares all 1,000 rows cell by cell, and checks the tricky values. The SheetJS reader still checks dates, row counts, empty headers and errors independently. |
| F9 Errors | A visual whose query fails says so in HTML ("could not be computed at export time …"), and the Excel summary marks it as ERROR. | §7 |

The 6 baseline failures in verify-security came from the single-owner policy. Those tests were rewritten for the new policy, and the properties they guard were kept or strengthened:
- An unowned workspace is admin-only.
- An admin can assign an owner.
- A non-admin cannot assign an owner, and ownership stays unchanged after the attempt.
- A viewer is still read-only in a workspace they own.
- Cross-workspace dashboard delete is still refused.

## Regression run after these changes

Build: OK (api, shared, web).

| Suite | Result |
|---|---|
| verify-spreadsheet-upload (new) | 15/15 |
| verify-visual-assets (new) | 16/16 |
| verify-visual-intelligence | 51/51 (was 28/28) |
| verify-security | 94/94 (was 81/87) |
| verify-phase1-security | 39/39 |
| verify-dataprep | 99/99 |
| verify-wonderprep | 28/28 |
| verify-enrichment | 19/19 |
| verify-semantic | 96/96 |
| verify-phase2-profiling | 33/33 |
| verify-phase3 (expressions / joins / lineage / pipelines) | 21/21, 13/13, 11/11, 9/9 |
| verify-phase4-autopilot | 30/30 |

**Checked by hand, not by a suite:** the Excel row cap. Running the suite with `VISUAL_EXCEL_MAX_ROWS=300` gave a sheet of 300 rows, a summary of `1000 / 300 / NO - capped at 300 rows`, and the amber status. The only checks that failed were the four that expect the full 1,000 rows, which is the intended behaviour.

**Not done: native Excel charts.** exceljs cannot write charts. Every visual's full data is in the workbook, but the charts themselves appear only in the HTML/PDF exports. Adding chart images to Excel would need a server-side renderer, for example ECharts SSR to SVG plus `@resvg/resvg-js` to PNG — another dependency.

## Spreadsheet upload parser (follow-up to F10)

**Problem.** User-uploaded `.xlsx/.xls/.xlsb/.ods/.fods` files were parsed with SheetJS CE 0.18.5. That version has public advisories for crafted files: CVE-2023-30533 (prototype pollution) and CVE-2024-22363 (ReDoS). Comparing the old and new parsers on the same files also showed two data-accuracy bugs in the old path:
- **Numbers lost digits.** The CSV was built from Excel's *display* text, so `12345678901234` became `1.23457E+13`. Account numbers, phone numbers and IDs were silently corrupted.
- **Dates came out as display text.** The result was `1/15/24`, with a two-digit year and US month/day order. The code passed `dateNF: 'yyyy-mm-dd'`, but SheetJS ignores it for cells that have their own format, which is nearly all real date cells. On 0.18.5, `.xlsx` date cells could also read one day early, because of a fraction-of-a-day rounding quirk with historical timezones.

**Fix.**
- `xlsx` is upgraded to **0.20.3** in `apps/api` and `apps/web`, from the vendor's official CDN tarball; SheetJS no longer publishes to npm. The lockfile pins it with an integrity hash, and `npm audit` no longer lists xlsx.
- The new module `apps/api/src/spreadsheetReader.ts` does the parsing:
  - It refuses to run on a SheetJS build older than 0.20.2.
  - Numbers come from the stored value, so every digit is kept. Percent and currency cells now give their stored value (`0.25`, `1234`) instead of display text (`25%`, `$1,234.00`). This is intended: the values become numeric in DuckDB.
  - Date cells become ISO `yyyy-mm-dd`, or `yyyy-mm-dd hh:mm:ss` when any cell in that column has a time. The conversion is pure UTC arithmetic from the serial, so the server's timezone cannot shift a date. It honours the 1904 date system and Excel's fictitious 1900-02-29.
- Unchanged behaviour: text, booleans, error codes, CSV quoting, the supported extensions, skipping empty sheets, and table naming (sheet suffix whenever the workbook has more than one sheet, empty ones included).

**Verified by** `scripts/verify-spreadsheet-upload.mjs` (15/15):
- The version gate passes on the installed build and refuses 0.18.5 and 0.19.2.
- Crafted workbooks with `__proto__`/`constructor` bait in sheet names, defined names, document and custom properties, comments, cell text, and a raw tampered `docProps/custom.xml`, in xlsx, xlsb, xls and ods: `Object.prototype` is unchanged afterwards.
- All five formats give identical CSV, and exact digits, ISO dates, times and 1904 dates all check out.
- End to end through `ingestUploadedFiles` into DuckDB: `DATE`/`TIMESTAMP`/`BIGINT` column types, exact values, and correct table names.

The exact proof-of-concept files for the two CVEs are not available here. The protection is therefore the patched version, enforced by the gate, plus the bait tests; there is no replay of the original exploits.

The web app only *writes* xlsx (result downloads) and builds fine on 0.20.3. The writers in `exporters.ts` (data pack and single-query workbook) were smoke-tested on 0.20.3 and are not covered by a suite. One side effect: SheetJS 0.20.3 applies a cell's number format to text, so the dashboard Excel export now gives header cells the text format `@`. Without it, a date-formatted column made a reader show the header `day` as "Invalid Date".

**Dependency note:** `npm audit` lists advisories in exceljs's dependencies: `unzipper` zip-slip (when *extracting* archives), `archiver`/`glob`, and `uuid` (the v3/v5/v6 `buf` argument). The export only *writes* a workbook to memory with `writeBuffer()`. It never loads or unzips files with exceljs, and never passes a `buf` to uuid, so none of these paths are reachable from the app. Pre-existing and unrelated: `@fastify/static` (high), `echarts` < 6.1 (moderate XSS), `image-size` via `pptxgenjs` (high, DoS).

## Not started yet (remaining Phase 2 stages)

- **Stage 1:** expand the asset library from 16 to 60–100 curated, licensed assets (F13).
- **Stage 2:** Design Studio drag-and-drop, resize, undo/redo and per-breakpoint layouts (F12).
- **Stage 3:** multi-domain detection with confidence scores.
- **Stage 4:** responsive pass across the whole app.
- **Stage 5 (rest):** native Excel charts (see above), a PDF engine, and an offline check with the network blocked in a browser.
- **Stages 6, 8, 9 and 10:** report design, performance, browser tests and the final documentation set.
- **Product decision for the owner (F11):** workspace membership, meaning several users with roles in one workspace.
