# WonderTech BI — Phased Implementation Roadmap (Phase 1)

This roadmap is dependency-ordered based on the **actual verified state** of the repository. Rather than rebuilding existing working systems (`semanticEngine.ts`, `dataPrepEngine.ts`, `enrichmentEngine.ts`, `duckdb.ts`), each phase strengthens and extends them.

---

## Phase A: Analytical & Per-Visual Insight Foundation (Immediate Priority)
- **Objective:** Close remaining analytical gaps, verify LLM-path Autopilot guardrails, and add **per-visual AI Insights with Anomaly Confidence & Contributing Factors** (Nexora-style executive cards).
- **Reuse:** `semanticEngine.ts`, `queryEngine.ts` (`explainSpikeOrDrop`), `aiAnalyst.ts` (`summarizeQueryResult`), `VisualRenderer.tsx`.
- **Improve / New:**
  - Verify and harden Section D of `verify-semantic.mjs` (controlled mock-LLM Autopilot path) in CI.
  - Add a deterministic **Per-Visual Insight & Anomaly Card Engine** (`computeVisualInsight`) that computes anomaly detection (Z-score / IQR / expected baseline), confidence score, and top contributing dimension drivers directly from DuckDB — rendered inline beside dashboard visuals and individual query cards.
  - Surface mandatory semantic filters (`order_status = 'Completed'`) inside `ExploreStudioPage.tsx` so ad-hoc visuals match certified Autopilot KPIs.
- **Acceptance Criteria:** 96/96 `verify-semantic.mjs` passing in CI; every dashboard visual & individual query card can render a verified, DuckDB-grounded AI Insight & Driver panel with zero hallucinated numbers.

## Phase B: Data Preparation UX Upgrade (Inline Column Profiles & Visual Lineage)
- **Objective:** Elevate WonderPrep UX to Google Dataprep + Matillion clarity while reusing the proven DuckDB engine.
- **Reuse:** `dataPrepEngine.ts`, `enrichmentEngine.ts`, `LiveAuditWorkbench.tsx`, `SmartEnrichmentWorkbench.tsx`, `WonderPrepStudio.tsx`.
- **Improve / New:**
  - Add **inline column quality & distribution mini-histograms** directly inside table headers (Dataprep pattern: valid/null/mismatch bar + frequency histogram + right-rail contextual suggestions with Preview/Apply).
  - Add a **Visual Transformation DAG / Lineage View** (Matillion-style read-only/interactive pipeline graph showing Source Tables → Cleaning Steps → Enrichments → Derived Tables → Semantic Model).
  - Add **immutable raw-source layer** (`_wt_raw` schema) so original uploaded tables are preserved permanently even beyond the 50-step `_wt_hist` undo window.
- **Acceptance Criteria:** Users can inspect column distributions inline, trace lineage from raw source to final chart, and revert to untouched raw source at any time.

## Phase C: Codebase Modularization & Formal Test Harness
- **Objective:** Break up oversized monoliths and establish automated CI quality gates.
- **Improve:**
  - Decompose `aiAnalyst.ts` (3,944 lines), `dataPrepEngine.ts` (2,866 lines), `VisualRenderer.tsx` (2,499 lines), `DataSourcesPage.tsx` (2,356 lines), `exporters.ts` (2,294 lines), and `index.ts` (2,108 lines) into focused feature modules.
  - Pin `@duckdb/node-api` version; remove unused `zod`, `react-router-dom`, `react-grid-layout` (or adopt `zod` for request schema validation).
  - Adopt **Vitest** (unit + integration) and **Playwright** (critical UI E2E flows) wired into `npm test`.
- **Acceptance Criteria:** `npm test` runs all unit, semantic benchmark, security, data prep, enrichment, and E2E suites automatically with zero manual scripts.

## Phase D: Statistical, Financial & Predictive Intelligence Engine
- **Objective:** Support researchers, universities, statistical institutes, banks, and financial analysts.
- **New Modules:**
  - **Inferential Statistics Engine (`statsEngine.ts`):** Correlation matrices (`CORR`), Multiple Linear & Logistic Regression (coefficients, R², p-values, residuals), t-tests, ANOVA, Chi-Square, Confidence Intervals, Normality/Skewness/Kurtosis, and Survey Weighting.
  - **Time-Series Forecasting Engine:** Seasonality decomposition, Holt-Winters / ETS / ARIMA, backtest accuracy metrics (MAPE/RMSE), and shaded 80%/95% prediction intervals.
  - **Financial & Economic Templates:** P&L / Balance Sheet / Cash Flow ratios, Credit Risk / Delinquency cohorts, Macro Time-Series indexing (CPI/GDP YoY/QoQ).
- **Acceptance Criteria:** Every statistical method has deterministic benchmark unit tests (verified against R/SciPy ground truth), assumption warnings (sample size, missing values), and UI visualizers.

## Phase E: Enterprise Storage, Async Jobs & Large-Scale Execution
- **Objective:** Scale safely to concurrent enterprise teams and 100M+ row workloads.
- **Improve / New:**
  - Migrate `store.ts` from `data/metadata.json` to transactional **PostgreSQL** (with SQLite fallback for single-user desktop installs).
  - Introduce an **async background job queue** for large uploads, Autopilot runs, scheduled cloud/DB syncs, and heavy exports with real-time progress events (SSE/WebSocket).
  - Replace `xlsx ^0.18.5` with a streaming/patched spreadsheet parser (`exceljs` or isolated worker).
  - Add pluggable **External Warehouse Pushdown** (PostgreSQL/BigQuery/Snowflake/ClickHouse) behind `queryEngine.ts`.
- **Acceptance Criteria:** Multi-replica API deployment passes concurrent load tests with zero metadata corruption and zero OOM on 500MB+ uploads.

## Phase F: Multi-Tenancy, Enterprise Security & Observability
- **Objective:** Meet banking, government, and regulated enterprise compliance requirements.
- **New / Improve:**
  - Add **Organization / Tenant isolation**, workspace-scoped RBAC, SSO (OIDC/SAML), MFA, and password reset; disable default `admin123` seed in production.
  - Encrypt stored secrets (API keys, DB credentials) at rest using AES-256-GCM envelope encryption (`APP_ENCRYPTION_KEY`).
  - Add structured JSON logging (Pino), OpenTelemetry tracing, query execution audit trails, and automated backup/restore tooling.
- **Acceptance Criteria:** Full cross-tenant isolation tests pass; zero plaintext credentials on disk; complete audit logs for every login, query, transform, and export.
