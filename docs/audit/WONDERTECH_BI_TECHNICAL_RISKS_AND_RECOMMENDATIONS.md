# WonderTech BI — Technical Risks & Recommendations (Phase 1)

Findings are prioritized strictly by **P0 (Critical)**, **P1 (High)**, **P2 (Medium)**, and **P3 (Low)**, distinguishing confirmed defects from architectural risks.

---

## P0 — Critical Risks (Must Address Before Broad Enterprise / Production Rollout)

| # | Risk / Defect | Evidence | Impact & Likelihood | Recommended Solution | Blocks Future Dev? |
| :-: | :--- | :--- | :--- | :--- | :---: |
| **1** | **Plaintext Secrets in `data/metadata.json`** | `apps/api/src/store.ts` writes AI API keys, Web Search keys, and external DB passwords as unencrypted JSON to disk. | **High Impact / High Likelihood** if host disk or backup is exposed. | Encrypt all secret fields at rest with AES-256-GCM using an env-supplied `APP_ENCRYPTION_KEY` (or external KMS). | No (Immediate) |
| **2** | **Default Admin Seed (`admin@wondertech.bi / admin123`) & Weak Multi-Tenancy** | `apps/api/src/store.ts` seeds `admin123`; `auth.ts` (`canAccessWorkspace`) exposes unowned (`!ws.ownerId`) workspaces to every authenticated user and gives `admin` global visibility. | **Critical Impact / High Likelihood** in multi-customer SaaS or enterprise deployments. | Require initial admin bootstrap via env/CLI in production; introduce `organizationId` tenant isolation and explicit workspace membership ACLs. | Yes (Enterprise) |
| **3** | **Single-File JSON Metadata Concurrency & Horizontal Scaling Limit** | `apps/api/src/store.ts` synchronously rewrites the entire `metadata.json` on every state change. | **High Impact / High Likelihood** under concurrent users or multi-container deployment (lost updates / corruption). | Migrate metadata persistence to PostgreSQL (with SQLite option for single-user local mode). | Yes (Enterprise) |
| **4** | **Unpinned `@duckdb/node-api: "latest"` & Vulnerable `xlsx ^0.18.5`** | `apps/api/package.json` line 12 & line 25; `apps/web/package.json` line 24. | **High Impact / Medium Likelihood** — upstream DuckDB breaking release or malicious `.xlsx` prototype pollution/ReDoS. | Pin exact `@duckdb/node-api` semver; replace `xlsx ^0.18.5` with a patched/streaming spreadsheet library (`exceljs` or SheetJS CDN tarball). | No (Immediate) |

---

## P1 — High-Priority Risks

| # | Risk / Defect | Evidence | Impact & Likelihood | Recommended Solution |
| :-: | :--- | :--- | :--- | :--- |
| **5** | **Autopilot Controlled-LLM Regression Path Needs Verified CI Run** | `scripts/verify-semantic.mjs` passed 81/96 in sandbox (16/16 retail benchmark + all offline/grain/filter/analyst checks passed), while 15/96 mock-LLM checks failed because loopback HTTP to the local mock server was blocked in sandbox. | **High Impact / Medium Likelihood** — LLM-path guardrails must be continuously verified outside sandbox. | Run `verify-semantic.mjs` and `verify-security.mjs` Part 2 in CI (GitHub Actions) on every PR. |
| **6** | **No Formal Test Runner or CI Pipeline** | `package.json` has no `test` script; only manual `scripts/verify-*.mjs` scripts exist, and zero frontend component/E2E tests exist. | **High Impact / High Likelihood** — regressions in UI or API routes go undetected. | Add Vitest + Playwright and wire all existing `verify-*.mjs` assertions into `npm test` + CI. |
| **7** | **Synchronous HTTP Execution for Heavy Workloads** | File uploads (`index.ts`), Autopilot stages (`aiAnalyst.ts`), large audits (`dataPrepEngine.ts`), and PPTX/HTML exports (`exporters.ts`) run inline inside HTTP requests. | **High Impact / Medium Likelihood** — HTTP timeouts and event-loop stalls under large files or concurrent users. | Introduce an async job queue with status polling / SSE progress and cancellation. |
| **8** | **Zero Inferential Statistics & Limited Forecasting** | Verified across `apps/api/src/*.ts`: only descriptive stats, IQR/MAD outliers, and simple OLS linear trend exist; no hypothesis tests, p-values, correlation matrices, or ARIMA/ETS forecasting. | **High Impact** for research, banking, and statistical institute users. | Build dedicated deterministic `statsEngine.ts` and time-series forecasting module in Phase D. |
| **9** | **No Permanent Untouched Raw-Source Archive Layer** | `queryEngine.ts` trims `_wt_hist` snapshots at 50 entries and skips tables > 2M rows. | **Medium-High Impact** — after 50+ transforms or on >2M-row tables, original raw data cannot be rolled back without re-uploading. | Store immutable raw snapshots (or original file references) in a dedicated `_wt_raw` layer / object store. |

---

## P2 — Medium-Priority Risks & Gaps

| # | Risk / Gap | Evidence | Recommended Solution |
| :-: | :--- | :--- | :--- |
| **10** | **Oversized Monolithic Files** | `aiAnalyst.ts` (3,944 lines), `dataPrepEngine.ts` (2,866 lines), `VisualRenderer.tsx` (2,499 lines), `DataSourcesPage.tsx` (2,356 lines), `exporters.ts` (2,294 lines), `index.ts` (2,108 lines), `DashboardPage.tsx` (2,024 lines). | Split incrementally by domain without changing public contracts (Phase C). |
| **11** | **Explore Studio Ad-Hoc Charts Can Diverge from Certified Metrics** | `ExploreStudioPage.tsx` allows raw column aggregation without auto-surfacing `semanticEngine.ts` mandatory filters (e.g., `order_status = 'Completed'`). | Display a subtle "Apply Certified Filter" banner or certified-metric picker inside Explore Studio. |
| **12** | **Per-Visual AI Insights & Inline Column Histograms** | Dashboards lack inline per-chart Anomaly Confidence + Top Contributing Factors cards (Nexora pattern) and Power Query lacks inline mini-histograms (Dataprep pattern). | Implement deterministic `computeVisualInsight` + inline profile histograms (Phases A & B). |
| **13** | **Structured Observability & Telemetry** | Only `console.log`/`console.warn` + `aiAuditLogs` in JSON exist; no structured request/query duration logs or OpenTelemetry metrics. | Enable Fastify Pino structured JSON logging + query latency/error metrics. |

---

## P3 — Low-Priority Improvements

| # | Improvement | Evidence | Recommended Solution |
| :-: | :--- | :--- | :--- |
| **14** | **Remove Unused Dependencies** | `zod` (0 hits), `react-router-dom` (0 hits), `react-grid-layout` (0 hits) verified via repo-wide search. | Remove unused packages from `package.json` (or adopt `zod` for API request validation). |
| **15** | **Remove Stray IDE Workspace File in `apps/api/src/`** | Untracked `apps/api/src/Ai_DataAnalysis.code-workspace` sits inside backend source folder. | Delete or add `*.code-workspace` to `.gitignore`. |
| **16** | **Visual DAG Pipeline Editor** | Currently linear step list (`prepSteps`); complex multi-branch enterprise ETL benefits from a visual DAG view. | Add interactive visual DAG lineage view in Phase B. |
