# Visual Intelligence — Phase 2 Baseline Audit

**Date:** 2026-12-08
**Scope:** independent check of the Phase 1 visual intelligence work (`visualAssetService.ts`, `visualSystem.ts`,
`visualIntelligenceEngine.ts`, `visualExportEngine.ts`, `MetricIcon.tsx`, `DashboardDesignStudio.tsx`) before any
Phase 2 changes. The Phase 1 documents (`VISUAL_INTELLIGENCE_*.md`) were treated as claims to check, not as facts.

## 1. Test baseline (before Phase 2 changes)

| Suite | Result | Note |
|---|---|---|
| verify-visual-intelligence | 28/28 | Phase 1's own suite. It did not test injection, truncation, dates or empty results. |
| verify-security | **81/87** | 6 failures. All came from the stricter single-owner workspace policy (another agent's uncommitted `auth.ts` change) that the tests had not been updated for. |
| verify-phase1-security | 39/39 | |
| verify-dataprep | 99/99 | |
| verify-wonderprep | 28/28 | |
| verify-enrichment | 19/19 | |
| verify-semantic | 96/96 | |
| verify-phase2-profiling | 33/33 | |
| verify-phase3-expressions / joins / lineage / pipelines | 21/21, 13/13, 11/11, 9/9 | |
| verify-phase4-autopilot | 30/30 | |

## 2. Findings

Severity: **Critical** = exploitable data or account exposure; **High** = a wrong or unsafe result shown to users;
**Medium** = missing a capability that was claimed; **Info** = limitation to document.

| # | Severity | Finding | Evidence |
|---|---|---|---|
| F1 | Critical | **IDOR on dashboard-scoped routes.** `/api/v1/dashboards/:dashboardId/{design, design/restore, export/*}` carry no workspace in the path, and `requireAuth` did not resolve one. Any editor could overwrite or export any dashboard in any workspace by its id. | New security test: editor B got 200 on editor A's dashboard. |
| F2 | Critical | **The SVG sanitizer could be bypassed.** It was regex-based. 8 of the 19 attack payloads in the new corpus came through unchanged, including nested `<scr<script>ipt>` reassembly, an unclosed `<script`, `<svg/onload=…>`, entity-encoded `javascript:`, protocol-relative and `data:` hrefs, `style` `@import`, and `<set onmouseover>`. | `scripts/verify-visual-assets.mjs` corpus run against the old code. |
| F3 | High | **Upload dimensions were not real.** Uploaded images were stored as 0×0 or as a guess. There was no pixel-bomb limit. Any file with a valid 8-byte signature was accepted as an image. | Code review plus test: a 12-byte "PNG" was accepted. |
| F4 | Critical | **CSS/HTML injection in exported reports.** `saveCustomTheme` stored input as submitted (`Object.assign`). `PUT …/design` stored `designConfig` as submitted. The export engine interpolates theme colors, fonts, radius, shadow, `customColors`, `coverHeightPx` and `coverOpacity` straight into `<style>`. A color such as `red}</style><script>…` therefore ran script in every exported HTML report, and those reports are opened outside the app. | Test: a legacy malicious theme produced `alert(1)` in the exported HTML. |
| F5 | High | **Generic dashboard update bypassed the design route.** `PUT /workspaces/:ws/dashboards/:id` spreads the whole body, so it accepted `designConfig` and `designHistory` with no checks. | Code review. |
| F6 | High | **Exports truncated silently.** Every card ran with `maxRows: 500`. HTML charts plotted 200 rows and tables showed 25 rows, with no note. The Excel "styled workbook" wrote at most 500 rows per visual, and its summary "Row Count" reported the truncated count as if it were the total. | Test with a 1,000-row query: Excel had 500 rows and the summary said 500. |
| F7 | High | **Excel dates were exported as text.** DATE and TIMESTAMP values were written as strings, so Excel could not sort, filter or compute on them as dates. | Test: cell type `s`. |
| F8 | Medium | **Empty results produced a blank sheet.** `json_to_sheet([])` writes no header row, so the reader could not tell which columns the visual had. | Test. |
| F9 | Medium | **Failed visuals looked like empty data.** A query error at export time was swallowed, and the visual was rendered as if it had no rows. | Code review. |
| F10 | Info | **"Styled" Excel is not styled.** SheetJS Community Edition (`xlsx` 0.18.5) cannot write cell styles, images or native charts. The Phase 1 claim of a "styled Excel" workbook is overstated: the workbook has correct values and sheets, but no fills, fonts, logo or charts. `xlsx` 0.18.5 also has known advisories (prototype pollution and ReDoS on *reading* untrusted files). **Correction:** the app does read untrusted files with it — user-uploaded spreadsheets are parsed in `duckdb.ts` (`XLSX.read` on upload) — so that advisory is reachable through file upload. The fixed SheetJS versions are published only on the SheetJS CDN, not on npm. *(Fixed in Phase 2: upgraded to 0.20.3 with a version gate; see the progress doc.)* | Library documentation; `npm audit`. |
| F11 | Info | **There is no workspace membership model.** Access is admin, or the single `ownerId` of the workspace. A viewer can reach only the workspaces an admin assigns them as owner, and a team cannot share one workspace. This is a product decision for the owner, not a bug. | `auth.ts` `canAccessWorkspace`. |
| F12 | Medium | **The Design Studio is a form-based editor.** It has templates, theme and asset pickers, a responsive preview and version restore. It does **not** have drag-and-drop layout, resize, undo/redo or per-breakpoint layouts, all of which the Phase 2 brief asks for (Stage 2). | Code review of `DashboardDesignStudio.tsx`. |
| F13 | Medium | **The asset library is small.** It holds 16 assets in 13 categories. The Phase 2 target is 60–100 curated, licensed assets. | Manifest. |

## 3. What was verified as working

- The 16 built-in assets exist on disk, and each has license and alt-text metadata.
- Workspace asset isolation works for reads and deletes.
- The 8 built-in themes and 12 templates are internally consistent. All of them pass the new strict validators unchanged.
- Offline HTML inlines ECharts and has no CDN references. The ZIP package has the expected file layout.
- Numeric values stay numeric in Excel.
