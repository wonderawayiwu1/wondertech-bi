# WonderTech BI — Phase 0 Assessment (verified against code and tests, 2026-12-08)

This assessment re-checks the earlier `docs/audit/` findings against the current code. Every claim below was
confirmed by reading the implementation and/or running the verification suites; where the earlier audit was
wrong or out of date, it says so.

## 1. Architecture (verified)

| Layer | Implementation | Notes |
|---|---|---|
| Monorepo | npm workspaces: `packages/shared`, `apps/api`, `apps/web` | TypeScript everywhere |
| API | Fastify 5, `apps/api/src/*.ts` | `index.ts` holds all routes (~2.3k lines) |
| Analytical store | Embedded DuckDB per workspace (`data/workspaces/<id>.duckdb`) | `@duckdb/node-api` 2.0.1-r.1 (was unpinned `latest` — **now pinned**) |
| Metadata | Single `data/metadata.json` (users, workspaces, dashboards, history, vault manifest…) | atomic temp-file rename, but whole-file synchronous rewrites |
| Web | React 19 + Vite + Tailwind 4, ECharts, CodeMirror | lazy-loaded pages, vendor chunks |
| AI | OpenAI-compatible providers with fallback (`aiProviders.ts`, `aiAnalyst.ts`) | deterministic semantic engine computes certified numbers |

## 2. Baseline test results (re-run, not copied)

| Suite | Result (start of session) | Notes |
|---|---|---|
| `npm run typecheck` | pass | |
| `verify-wonderprep.mjs` | 28/28 | |
| `verify-enrichment.mjs` | 19/19 | |
| `verify-dataprep.mjs` | 86/86 | |
| `verify-semantic.mjs` | **96/96** | The audit's 81/96 was a sandbox loopback restriction; with loopback allowed every mock-LLM check passes. |
| `verify-security.mjs` | 87/87 (Parts 1 and 2) | Part 2 (live HTTP) runs fully here. |

## 3. Module classification

| Module | Decision | Why |
|---|---|---|
| Transform builders (`dataPrepEngine.ts` `buildWonderPrepSql`) | **FIX** (done in part) | Typed op union + one SQL compiler is a sound design worth keeping. Defects: 7 ops reordered rows; row-wise ops could intermittently swap row groups; see §5. |
| Health audit / detectors | **IMPROVE** | Accurate and tested; missing: timeliness/date-gap detectors, user-defined rules, near-duplicate records. |
| Dry-run preview (`previewPrepTransform`) | **KEEP / IMPROVE** | Isolated `_wt_preview` staging works and never mutates live data (tested). Before/after pairing now trustworthy because row order is guaranteed. |
| History / undo (`queryEngine.ts`) | **REFACTOR** (done) | Was snapshot-only: >2M-row tables purged history; 50-entry cap deleted old steps. Now: source vault + replayable entries (§5). |
| Source preservation | **MISSING → built** (`sourceVault.ts`) | No immutable original existed. |
| Profiling (`duckdb.ts` `profileTable`) | **IMPROVE** | Basic per-column stats only; no histograms, quartiles, frequency tables, text-pattern or date-gap profiles; no exact/sampled labelling at column level. Next task. |
| Joins (`merge_tables`) | **IMPROVE** | Fan-out warning exists in preview; missing match statistics, unmatched counts, type-compatibility check, multi-column keys, row-count prediction. |
| Calculated columns / measures | **REFACTOR** | Calculated columns accept raw SQL expressions (guarded by single-statement check). Measures are stored SQL strings; certified metrics live in `semanticEngine.ts`. Needs one validated expression engine with dependency tracking (no `eval` exists today — good). |
| Enrichment engine (`enrichmentEngine.ts`, uncommitted) | **KEEP, review later** | Recent user work; 19/19 tests pass. Not modified in this session. |
| Autopilot prep (Stage 1) | **IMPROVE** | Human approval exists for the cleaning list, but there is no editable/re-orderable plan, no stale-plan detection, no post-run validation report. |
| Pipeline (`prepSteps`) | **IMPROVE** | Linear list; replay works with all op types. A DAG is only justified once multi-input steps (joins/appends) are first-class in the pipeline. |
| Semantic engine | **KEEP** | 16/16 benchmark, grain-safe; Explore still allows raw uncertified aggregates (warns in Explain only). |
| Security | **FIX** | See §6. |
| Metadata store | **REFACTOR (planned)** | JSON file is fine for single-user desktop; multi-user servers need transactional storage (SQLite first, PostgreSQL option). Requires a migration with backup. |

## 4. Data preparation lifecycle (traced)

1. **Entry**: upload (`POST /upload` → `ingestUploadedFiles`), paste (`/data/enter`), zero-copy attach (`/data/attach-path`), connectors, cloud sources.
2. **Schema detection**: DuckDB readers (`read_csv`/`read_parquet`/`read_json_auto`, SheetJS for Excel).
3. **Profiling**: `profileTable` (cached per schema version).
4. **Quality**: `auditTableHealth` (6 dimensions, 20+ detectors; >2M rows audited on a labelled sample).
5. **Recommendations**: findings carry `recommendedOp` + `alternativeFixes` (typed ops).
6. **Configuration**: Prep Studio / Live Audit / Power Query ribbon build typed ops.
7. **Preview**: `previewPrepTransform` → `_wt_preview` staging, before/after rows, new-NULL and fan-out warnings.
8. **Execution**: `applyDataPrepTransform` (single-statement guard, quarantine option, view materialisation).
9. **Validation**: row counts, action receipt, audit re-run in the UI.
10. **Original preservation**: **was missing** → source vault (this session).
11. **History**: `_wt_hist` snapshots + `prepHistory` entries (now with SQL, schema, replayability).
12. **Undo/recovery**: multi-table time travel; **now** large tables and pruned stages rebuild by replay.
13. **Multiple datasets**: merge/append/orphan ops; Autopilot audits all tables.
14. **Semantic model**: semantic engine re-infers on schema fingerprint change; relationships revalidated after every prep call.

## 5. Defects found and fixed in this session (Phase 1, step 1)

| # | Defect | Evidence | Fix |
|---|---|---|---|
| 1 | Undo history for tables > 2M rows was **purged** on every step | `purgeTableHistory` on snapshot failure | Steps are kept; state rebuilt from the vault original + replay of recorded SQL |
| 2 | No immutable original anywhere | — | `sourceVault.ts`: Parquet (ZSTD) original before first transform; views kept by reference |
| 3 | 50-entry cap **deleted** history | `MAX_HISTORY_ENTRIES = 50` with `shift()` | 500 entries kept; only snapshot tables capped (50); pruned stages rebuilt by replay |
| 4 | 7 transforms **reordered rows** (dedupe, dedupe-by-key, flag duplicates, standardize spelling, window columns, quantile bins, drop orphans) — up to 133k of 300k rows | new order test | original row number carried through, explicit `ORDER BY` |
| 5 | Row-wise transforms intermittently swapped DuckDB row groups (3 of 6 runs) on file-backed DBs | repro script | central wrapper writes every row-wise result with `ORDER BY` source row number (0/12 after) |
| 6 | Undo after rename lost the original | vault keyed by name only | vault entry kept under both names (same file) |
| 7 | Restore of a table aborted its transaction | `DROP VIEW` on a table inside a transaction | drop by actual object type |
| 8 | `@duckdb/node-api: "latest"` silently upgraded and **broke Title Case** (arrow-lambda syntax removed) | Title Case crashed | pinned `2.0.1-r.1` in package.json + lockfile |

## 6. Security (verified state)

| Item | State |
|---|---|
| Read-only SQL guard, RLS, workspace isolation, MCP auth, SSRF, rate limits | Done in earlier sessions; 87/87 security checks |
| Secrets at rest | `secrets.ts` (uncommitted user work) adds encryption — **review & test pending** |
| Default admin `admin123` | still seeded; production warns at startup. **Planned**: env-based bootstrap (`ADMIN_EMAIL`/`ADMIN_PASSWORD`) |
| Unowned legacy workspaces visible to all users | by design for backward compatibility; **planned**: explicit membership + migration that assigns owners |
| `xlsx` 0.18.5 (prototype pollution / ReDoS advisories) | **open** — patched releases are distributed from the SheetJS CDN, not npm; needs a decision (CDN tarball vs `exceljs`) |

## 7. Scalability (verified)

- 6M-row audit: 14 s (sampled); 3M-row trim + cast: ~4 s; preview 4 s.
- Uploads, audits and Autopilot run inside HTTP requests (no job queue) — **planned**.
- Undo for large tables now costs a replay (proportional to the number of steps since the nearest base).

## 8. UI/UX (data preparation)

- Strengths: preview-first flows, affected-row inspector, action receipts, history timeline.
- Gaps: no single prep workspace (Data Hub, Prep Studio, Live Audit and Smart Enrichment are separate panels);
  no per-column profile drawer with histograms; actions are not filtered by column type; no editable Autopilot plan.

## 9. Roadmap (refined)

| Order | Task | Status |
|---|---|---|
| 1 | Source vault, replayable history, row-order guarantees, dependency pin | **done** |
| 2 | Column profiling engine (exact vs sampled; numeric/categorical/date/text/boolean; histograms) + API + profile drawer | next |
| 3 | Join analysis (match stats, unmatched counts, type compatibility, multi-column keys, predicted rows) before merge | next |
| 4 | Editable, re-orderable, stale-checked Autopilot prep plan with post-run validation report | planned |
| 5 | Expression engine for calculated columns/measures (parse, validate refs/types, dependency graph) | planned |
| 6 | Timeliness / date-gap detectors, user-defined validation rules, near-duplicate detection | planned |
| 7 | Admin bootstrap, workspace membership, secrets review, xlsx replacement | planned (Phase 3) |
| 8 | Metadata store migration (SQLite/PostgreSQL) with backup + verified recovery | planned (Phase 8) |
| 9 | Statistics engine (tests, regression, ARIMA/ETS) validated against reference datasets | planned (Phase 6) |
