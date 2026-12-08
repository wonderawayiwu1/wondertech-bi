# WonderTech BI — Phase 0 Baseline Assessment

**Generated:** 2026-12-08  
**Repository:** `c:\Ai_Data_Analysis` (npm workspaces: `@wondertech/shared`, `@wondertech/api`, `@wondertech/web`)  
**Programme:** Complete Engineering Improvement, Automation, Accuracy and Production-Readiness Programme (Phases 0–11)

---

## 1. Inspected Components & Verified Stack

- **Runtime & Build:** Node 22, TypeScript 5.7, npm workspaces (`packages/shared`, `apps/api`, `apps/web`).
- **Backend (`apps/api`):** Fastify 5.2.1, `@duckdb/node-api` 2.0.1-r.1, `pg` 8.13.3, `mysql2` 3.12.0, `bcryptjs`, `jsonwebtoken`, `pptxgenjs`, `echarts` 5.6.0, `xlsx` `^0.18.5` (flagged for replacement in Phase 9), `zod` 3.24.2.
- **Frontend (`apps/web`):** React 19, Vite 6, Tailwind CSS 4, ECharts 5.6.0, `@tanstack/react-table`, `@uiw/react-codemirror`, `lucide-react`, `sweetalert2`, `xlsx` `^0.18.5`.
- **Existing Audit Docs (`docs/audit/`):** All 6 architecture, capability, analytical reliability, scalability, roadmap, and risk documents verified against current source code.

---

## 2. Confirmed Findings vs. Already-Fixed Findings vs. Nuances

### Confirmed Findings (Open / Active Priorities)
1. **Basic Profiling Only (`apps/api/src/duckdb.ts#profileTable`):** Returns only basic `SUMMARIZE` fields (`min`, `max`, `mean`, `approx_unique`, `nullPercent`, 5 sample values). Lacks histograms, variance/stddev/IQR/percentiles, zero/negative counts, categorical frequency tables, text-length distributions, PII detection, date coverage/periodicity/gaps, explicit `exact` vs `sampled` vs `estimated` metadata, and user-defined validation rules.
2. **No Deterministic Statistical or Forecasting Engine:** No dedicated statistical inference module (Pearson/Spearman/Kendall correlation + p-values, t-tests, Welch, ANOVA, Chi-square, proportion tests, OLS/multiple/logistic regression with R²/CIs, survey weights) and no time-series forecasting/backtesting engine (ETS, Holt-Winters, ARIMA, seasonal decomposition, MAE/RMSE/MAPE/sMAPE).
3. **No Visual DAG Pipeline Canvas & Join Pre-Check:** `prepSteps` is a linear step list; no executable multi-branch DAG canvas, no pre-join fan-out/unmatched-key diagnostic modal, and custom formula builder relies on raw SQL expression validation rather than a safe AST expression engine.
4. **Autopilot Automation Policies & Stale-Plan Detection:** Autopilot Stage 1–5 works well, but lacks auto-inspection on upload, Level 1–4 configurable automation policies, stale-plan detection when underlying tables change, and event-driven/scheduled triggers.
5. **Semantic & DAX Coverage:** `semanticEngine.ts` (944 lines) is strong for certified retail metrics, but Explore Studio does not yet warn/propagate mandatory metric filters uniformly, and `daxEngine.ts` falls back to AI transpilation without an explicit DAX compatibility registry that rejects unsupported functions deterministically.
6. **Per-Visual AI Insights:** Individual query exports/shares are complete, but dashboards/visuals lack a structured per-visual AI insight drawer with deterministic anomaly detection, confidence scoring, and contributing-factor decomposition.
7. **Infrastructure & Scalability:** `data/metadata.json` is still a single flat JSON file (needs transactional SQLite/Postgres metadata store migration in Phase 9); `xlsx ^0.18.5` has known CVEs and buffers entire workbooks in RAM; no durable background job queue; no distributed rate limiter; no formal Vitest + Playwright CI suite.
8. **Oversized Monolith Files:** `aiAnalyst.ts` (3,944 lines), `dataPrepEngine.ts` (3,066 lines), `VisualRenderer.tsx` (2,499 lines), `DataSourcesPage.tsx` (2,356 lines), `exporters.ts` (2,294 lines), `index.ts` (2,108 lines), `DashboardPage.tsx` (2,024 lines).

### Already-Fixed Findings (Verified in Current Codebase)
1. **Credential Encryption at Rest (`apps/api/src/secrets.ts`):** AES-256-GCM versioned envelopes (`enc:v1:...`), external 256-bit `SECRETS_ENCRYPTION_KEY`, atomic idempotent migration (`migrateMetadataFileSecrets` + `scripts/migrate-secrets.mjs`), write-boundary encryption (`index.ts`), outbound decryption (`aiProviders.ts`, `webSearch.ts`, `connectors.ts`, `enterpriseEngine.ts`), and log/error redaction (`redactSecrets`) are **already implemented and verified (39/39 PASS)**.
2. **Insecure Default Admin Credentials (`apps/api/src/store.ts`, `apps/api/src/index.ts`):** Production never seeds `admin@wondertech.bi` / `admin123`; supports `BOOTSTRAP_ADMIN_EMAIL`/`BOOTSTRAP_ADMIN_PASSWORD` and single-use constant-time `POST /api/v1/auth/bootstrap`; blocks `admin123` login in production with safe rotation guidance.
3. **Workspace Isolation & DuckDB Path Containment (`apps/api/src/auth.ts`, `apps/api/src/store.ts`, `apps/api/src/duckdb.ts`):** Strict ownership enforcement (`canAccessWorkspace` denies unowned legacy workspaces to non-admins; admin-only owner reassignment; `assertValidWorkspaceId` and `getWorkspaceDbPath` prevent path traversal).
4. **Immutable Source Preservation (`apps/api/src/sourceVault.ts`):** Already preserves untouched originals as ZSTD Parquet files (or zero-copy view definitions) outside `_wt_hist` snapshots with full restore support.
5. **WonderPrep 6-Dimension Audit, Quarantine & Enrichment (`dataPrepEngine.ts`, `enrichmentEngine.ts`):** 18+ detectors, 35+ transforms, dry-run staging previews, quarantine tables excluded from `listTables`, `_wt_hist` undo/redo, and Power BI-style smart enrichments (`dim_date`, calculated columns, canonical measures, derived tables, `UNPIVOT`, subtotal removal) are implemented and verified.
6. **Individual Query Exports & Live Shareable URLs (`exporters.ts`, `QueryExportShareBar.tsx`, `PublicSharePage.tsx`):** Standalone interactive HTML, PDF-Print, multi-sheet Excel, and live share URLs for individual queries are implemented.
7. **Core Engine Security (`duckdb.ts`, `netGuard.ts`):** Read-only SQL AST guard, RLS `TEMP VIEW` enforcement, attach allowlist, and SSRF `netGuard.ts` verified (48/48 engine checks PASS).

### Clarifications & Environmental Notes
- **Local `data/metadata.json`:** Contains 3 legacy plaintext credentials on developer disk (warned at startup until `SECRETS_ENCRYPTION_KEY` is set in `.env`). Real user data in `data/` must never be deleted or overwritten.
- **Sandbox Loopback Constraint:** Inside the Windows execution sandbox, cross-process `fetch()` to a child-process `localhost:<port>` server is blocked by the sandbox network boundary. Consequently, live-HTTP sections (`verify-semantic.mjs` Section D mock LLM loopback and `verify-security.mjs` Part 2 HTTP API) cannot reach child ports inside the sandbox; this is distinct from application failures and is tracked explicitly.

---

## 3. Subsystem Classification Matrix

| Subsystem | Primary Files | Classification | Rationale / Action |
|---|---|---|---|
| Secret Management & Auth | `secrets.ts`, `auth.ts`, `store.ts` | **IMPROVE** | Phase 1 core done (39/39). Add key-rotation helper, plaintext-save guard when key configured, and org/workspace membership model. |
| DuckDB Engine & SQL Guards | `duckdb.ts`, `netGuard.ts` | **KEEP / IMPROVE** | Solid AST guard, RLS temp views, streaming reads. Add streaming Excel ingestion (Phase 9) and exact/sampled profiling helpers (Phase 2). |
| Source Vault & Undo History | `sourceVault.ts`, `queryEngine.ts` | **KEEP / IMPROVE** | Immutable Parquet vault + `_wt_hist` already work; extend with lineage metadata for DAG canvas (Phase 3). |
| WonderPrep Audit & Cleaning | `dataPrepEngine.ts`, `WonderPrepStudio.tsx`, `LiveAuditWorkbench.tsx` | **IMPROVE / REFACTOR** | Strong 6-dimension audit (28/28). Add deep `profilingEngine.ts` + `validationEngine.ts` (Phase 2); modularize monolith gradually. |
| Smart Enrichment Engine | `enrichmentEngine.ts`, `SmartEnrichmentWorkbench.tsx` | **KEEP / IMPROVE** | Verified (19/19). Integrate with Autopilot automation policies & stale-plan checks (Phase 4). |
| Transformation Pipeline & Formula Builder | `queryEngine.ts`, `dataPrepEngine.ts` | **REENGINEER (incremental)** | Upgrade linear `prepSteps` to safe AST expression engine, join pre-check, and executable DAG visual pipeline canvas (Phase 3). |
| Autopilot & Automation | `aiAnalyst.ts`, `AgentAutopilotPage.tsx`, `enterpriseEngine.ts` | **IMPROVE / IMPLEMENT** | Add upload auto-inspection, Level 1–4 policies, stale-plan checks, event/schedule triggers (Phase 4). |
| Semantic Layer & Explore Studio | `semanticEngine.ts`, `ExploreStudioPage.tsx` | **IMPROVE** | Propagate mandatory metric filters & warnings into Explore Studio; formal certified metric registry (Phase 5). |
| DAX Engine | `daxEngine.ts` | **IMPROVE** | Add explicit DAX compatibility registry; fail explicitly on unsupported functions instead of silent AI guesses (Phase 5). |
| Statistical Engine | *(new `statsEngine.ts`)* | **IMPLEMENT** | Deterministic descriptive, correlation, hypothesis tests, OLS/multiple/logistic regression, survey weights (Phase 6). |
| Forecasting & Financial/Economic Analytics | *(new `forecastEngine.ts`, `financeEngine.ts`)* | **IMPLEMENT** | Deterministic time-series forecasting, backtesting, prediction intervals, financial ratios & economic indicators (Phase 7). |
| Per-Visual AI Insights | `aiAnalyst.ts`, `VisualRenderer.tsx`, `DashboardPage.tsx` | **IMPLEMENT** | Deterministic anomaly/driver analysis + evidence-grounded per-visual AI insight drawer (Phase 8). |
| Exports & Sharing | `exporters.ts`, `QueryExportShareBar.tsx`, `PublicSharePage.tsx` | **KEEP** | Dashboard + individual query HTML/PDF/Excel/PPTX/live-share already working. |
| Metadata Persistence & Job Queue | `store.ts`, `index.ts` | **REENGINEER (Phase 9)** | Migrate from flat `metadata.json` to transactional DB (SQLite/Postgres), add durable background job queue, replace `xlsx ^0.18.5`. |
| Connectors & Sync | `connectors.ts`, `enterpriseEngine.ts` | **IMPROVE (Phase 10)** | Add live-pushdown vs snapshot vs hybrid modes, incremental sync, extensible warehouse connector interface. |
| Test & CI Infrastructure | `scripts/verify-*.mjs` | **IMPROVE / IMPLEMENT (Phase 11)** | Keep existing verify scripts; add Vitest unit/integration suite, Playwright E2E, benchmarks, and deployment runbooks. |

---

## 4. Baseline Verification Results (2026-12-08)

| Check | Command | Result | Notes |
|---|---|---|---|
| TypeScript Typecheck | `npm run typecheck` | **PASS (exit 0)** | `@wondertech/shared`, `@wondertech/api`, `@wondertech/web` all clean |
| Full Production Build | `npm run build` | **PASS (exit 0)** | All 3 workspaces + Vite production bundle built cleanly |
| Phase 1 Security Suite | `node scripts/verify-phase1-security.mjs` | **39/39 PASS** | Encryption, migration, prod bootstrap, isolation, DuckDB containment |
| WonderPrep Audit Suite | `node scripts/verify-wonderprep.mjs` | **28/28 PASS** | 18+ detectors, dry-run, quarantine, undo/redo, SQL recipe |
| Smart Enrichment Suite | `node scripts/verify-enrichment.mjs` | **19/19 PASS** | `dim_date`, calculated cols, measures, CLV, UNPIVOT, Autopilot/Chat |
| DataPrep Transform Suite | `node scripts/verify-dataprep.mjs` | **99/99 PASS** | Full parser + transform + preview == apply + exact undo + 6M-row sampled audit (20.2s) |
| Semantic Suite (prior) | `node scripts/verify-semantic.mjs` | **81/96 PASS (15 sandbox loopback blocked)** | 16/16 exact retail benchmark metrics pass; Section D blocked by sandbox child-port restriction |
| Legacy Security Suite (prior) | `node scripts/verify-security.mjs` | **48/48 Part 1 PASS (Part 2 sandbox loopback blocked)** | All engine SQLi/RLS/SSRF/rate-limit checks pass |

---

## 5. Implementation Dependencies & Sequence

1. **Phase 0 (Complete):** Baseline verification + `BASELINE_ASSESSMENT.md` + `IMPLEMENTATION_PROGRESS.md`.
2. **Phase 1 Completion:** Key rotation utility (`rotateMetadataSecrets`), `store.save()` plaintext-prevention guard when key is configured, and workspace membership/role readiness.
3. **Phase 2 (Immediate Next):** `profilingEngine.ts` (exact vs sampled deep column profiles, histograms, quantiles/IQR/stddev, frequency tables, text lengths, PII detection, date gaps) + `validationEngine.ts` (user-defined validation rules with severity, failed-row inspection, run history) + API + `WonderPrepStudio.tsx` UI + automated verification suite.
4. **Phase 3:** Safe AST expression engine, Join Intelligence pre-check, executable DAG Visual Pipeline Canvas, and lineage tracking over `sourceVault.ts`.
5. **Phase 4:** Autopilot upload auto-inspection, stale-plan detection, Level 1–4 automation policies, scheduled/event triggers.
6. **Phase 5:** Certified metric registry, Explore Studio mandatory filter propagation/warnings, DAX compatibility registry.
7. **Phase 6:** Deterministic Statistical Engine (`statsEngine.ts`) with reference-validated unit tests.
8. **Phase 7:** Deterministic Forecasting & Financial/Economic Analytics (`forecastEngine.ts`, `financeEngine.ts`).
9. **Phase 8:** Per-Visual AI Insight Drawer with deterministic anomaly/driver scoring & evidence grounding.
10. **Phase 9:** Durable background job queue, safe streaming Excel ingestion replacing `xlsx ^0.18.5`, transactional metadata DB migration, distributed rate limiting, structured logging.
11. **Phase 10:** Live pushdown vs snapshot vs hybrid connectors, incremental cloud sync, warehouse interface.
12. **Phase 11:** Vitest + Playwright CI, end-to-end workflows A–E, large-dataset benchmarks, production runbooks.
