# WonderTech BI — Feature Capability Matrix (Phase 1)

**Legend:** `Complete` · `Partially implemented` · `UI only` · `Backend only` · `Not implemented` · `Unable to verify`

---

## 1. Core Platform & Ingestion

| Feature | Status | Frontend | Backend | Database | Tests | Evidence & Findings |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Multi-file Upload (CSV/TSV/Excel/Parquet/JSON/SQLite) | Complete | `DataSourcesPage.tsx` | `index.ts`, `duckdb.ts` | DuckDB tables | `verify-semantic.mjs` | Streaming upload to disk (`pipeline`), 1GB/file limit, separate or append mode. Excel uses `xlsx` in-memory buffer. |
| Zero-Copy Local / Glob Big-Data Attach | Complete | `DataSourcesPage.tsx` | `duckdb.ts` (`attachLocalBigDataFile`) | DuckDB VIEW/TABLE | `verify-security.mjs` | Guarded by `ATTACH_ALLOWED_DIRS` in production. Auto-materializes on prep mutation. |
| External Live SQL Connectors (PG/MySQL/SQLite) | Partially implemented | `DataSourcesPage.tsx` | `connectors.ts` | Imports snapshot into DuckDB | None | Imports tables into DuckDB; no scheduled incremental live federation or query pushdown. |
| Cloud & SaaS Connectors (Sheets/CSV/JSON/Parquet URL) | Partially implemented | `DataSourcesPage.tsx` | `enterpriseEngine.ts`, `netGuard.ts` | DuckDB tables | `verify-security.mjs` | SSRF-protected via `safeFetch`; manual sync only (no background cron scheduler). |
| Per-Workspace Isolated Analytical DB | Complete | `ProjectsHubPage.tsx` | `duckdb.ts`, `store.ts` | `data/workspaces/<id>.duckdb` | All `verify-*.mjs` | Clean workspace DB isolation; metadata still in single shared `metadata.json`. |

---

## 2. Data Preparation, Cleaning & Modeling (WonderPrep)

| Feature | Status | Frontend | Backend | Database | Tests | Evidence & Findings |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 6-Dimension Health Audit & 18+ Anomaly Detectors | Complete | `LiveAuditWorkbench.tsx`, `WonderPrepStudio.tsx` | `dataPrepEngine.ts` | DuckDB SQL | `verify-wonderprep.mjs` (28/28), `verify-dataprep.mjs` | Exact/key/fuzzy duplicates, disguised nulls, sentinels, IQR/MAD outliers, negatives, mixed dates, booleans, emails, case drift, typos, chronological inversions, orphan FKs. |
| Live Affected-Rows Inspector | Complete | `LiveAuditWorkbench.tsx` | `dataPrepEngine.ts` (`inspectFindingRows`) | DuckDB SQL | `verify-wonderprep.mjs` | Inline expandable table showing exact offending rows per finding. |
| Dry-Run Before → After Preview & Action Receipts | Complete | `LiveAuditWorkbench.tsx` | `dataPrepEngine.ts` (`previewPrepTransform`), `queryEngine.ts` | `_wt_preview` schema | `verify-wonderprep.mjs`, `verify-security.mjs` | Staging-table diff, new-NULL warnings, removed-row sample, plain-English action receipts. |
| 35+ Type-Safe Cleaning & Reshaping Transforms | Complete | `WonderPrepStudio.tsx`, `DataSourcesPage.tsx` | `dataPrepEngine.ts`, `queryEngine.ts` | DuckDB tables | `verify-wonderprep.mjs`, `verify-dataprep.mjs` | Dedupe (exact/key/flag), impute (mean/median/mode/ffill/bfill), outlier flag/cap/remove, smart date parse, boolean cast, text clean, pivot/unpivot, bin, scale, window, safe merge. |
| Quarantine Table Protection (`*_quarantine`) | Complete | `LiveAuditWorkbench.tsx`, `WonderPrepStudio.tsx` | `dataPrepEngine.ts`, `duckdb.ts` | `<table>_quarantine` | `verify-wonderprep.mjs` | Isolated from `listTables` so Autopilot/dashboards ignore archived rows; inspectable via receipts. |
| Reversible Stages (Undo / Redo / Time-Travel) | Complete | `WonderPrepStudio.tsx`, `LiveAuditWorkbench.tsx` | `queryEngine.ts` | `_wt_hist` schema + `store.ts` | `verify-security.mjs`, `verify-wonderprep.mjs` | Persisted across restarts; multi-table rollback supported; 2M-row snapshot guardrail. |
| Smart Power BI Enrichments (`dim_date`, Calc Cols, Measures, CLV, Bridge, Unpivot, Subtotals) | Complete | `SmartEnrichmentWorkbench.tsx`, `AgentAutopilotPage.tsx` | `enrichmentEngine.ts`, `aiAnalyst.ts` | DuckDB + `store.ts` | `verify-enrichment.mjs` (19/19) | Auto-detects and previews/applies Calendar table (+ auto-link), lead-time, commercial formulas, banding, canonical measures, CLV, bridge tables, unpivot, subtotal removal. |
| Visual DAG Pipeline Canvas (Matillion-style) | Not implemented | — | — | — | — | Currently linear step list (`prepSteps`) + linear timeline; no visual branching DAG node editor. |
| Inline Column Quality Mini-Histograms (Dataprep-style) | Partially implemented | `DataSourcesPage.tsx` | `duckdb.ts` (`profileTable`) | DuckDB `SUMMARIZE` | None | Basic valid/null quality bar exists in Power Query preview; lacks inline per-column distribution sparkbars + right-rail contextual suggestion cards like Dataprep. |

---

## 3. Semantic Layer, AI Analyst & Autopilot

| Feature | Status | Frontend | Backend | Database | Tests | Evidence & Findings |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Deterministic Semantic Metric Engine | Complete | `DashboardPage.tsx`, `ModelViewPage.tsx` | `semanticEngine.ts` | DuckDB | `verify-semantic.mjs` (16/16 benchmark) | Infers fact roles, mandatory status filters, grain-safe base/derived metrics, cross-metric validation. |
| 5-Stage Agentic Autopilot (HITL) | Partially implemented | `AgentAutopilotPage.tsx` | `aiAnalyst.ts`, `semanticEngine.ts` | DuckDB + `store.ts` | `verify-semantic.mjs` (offline pass; mock-LLM path needs non-sandbox run) | Stages 1–5 work end-to-end; Stage 1 now includes Smart Enrichments. Mock-LLM verification in sandbox fell back to offline planner (see Reliability Audit). |
| WonderBot Chat (NL-to-SQL + Audit + Prep) | Complete | `WonderBotSidecar.tsx`, `WonderBotCanvasPage.tsx` | `aiAnalyst.ts` | DuckDB | `verify-wonderprep.mjs`, `verify-enrichment.mjs` | Handles analytical SQL, auto-repair, live WonderPrep audit, smart enrichments, and chat-driven transforms. |
| Per-Visual AI Insight Callout + Anomaly Confidence + Contributing Factors (Nexora-style) | Partially implemented | `DashboardPage.tsx`, `VisualRenderer.tsx` | `aiAnalyst.ts` (`summarizeQueryResult`), `queryEngine.ts` (`explainSpikeOrDrop`) | DuckDB | `verify-semantic.mjs` | Basic 1-click summary and Explain Spike/Drop exist, but dashboards lack an inline per-visual **AI Insight & Anomaly Confidence Panel** with top contributing factors directly beside charts. |
| Senior Analyst Intelligence Report | Complete | `SeniorAnalystReportModal.tsx` | `aiAnalyst.ts` (`generateSeniorAnalystReport`) | DuckDB | None | Grounded DuckDB totals + OLS monthly trend regression + scenario projections. |
| SQL & DAX Studio | Complete | `SqlDaxWorkbenchPage.tsx` | `daxEngine.ts`, `duckdb.ts` | DuckDB | None | Full SQL editor + subset DAX-to-SQL transpiler. |

---

## 4. Statistical, Financial & Advanced Analytics

| Feature | Status | Frontend | Backend | Database | Tests | Evidence & Findings |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Descriptive Statistics (Mean, Median, Min, Max, Stddev, Quartiles, IQR, MAD) | Complete | `ExploreStudioPage.tsx`, `WonderPrepStudio.tsx` | `duckdb.ts`, `dataPrepEngine.ts` | DuckDB native | `verify-wonderprep.mjs` | Computed deterministically in DuckDB SQL. |
| Time-Series Trend, Linear Forecast & Z-Score Anomalies | Partially implemented | `VisualRenderer.tsx`, `ExploreStudioPage.tsx` | `aiAnalyst.ts` | DuckDB + JS | None | OLS linear trend + simple Z-score spike overlays exist; no ARIMA/Prophet/ETS, seasonality decomposition, or prediction intervals. |
| Cohort Retention & Key Influencers | Partially implemented | `EnterpriseAutomationPage.tsx`, `VisualRenderer.tsx` | `enterpriseEngine.ts` | DuckDB | None | Basic cohort matrix and segment lift drivers implemented; no formal multivariate regression or p-value testing. |
| Inferential Statistics (t-test, ANOVA, Chi-Square, p-values, Confidence Intervals, Correlation Matrix, Multiple Regression) | Not implemented | — | — | — | — | Not implemented in backend or UI. Required for research, university, statistical institute, and banking personas. |
| Financial / Economic Analysis (Financial Statements, Credit Risk, Liquidity, Macro Indicators) | Not implemented | — | — | — | — | Only generic commercial/retail KPIs exist; no dedicated financial statement or econometric engines. |

---

## 5. Exports, Sharing, Security & Enterprise Governance

| Feature | Status | Frontend | Backend | Database | Tests | Evidence & Findings |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Dashboard Exports (Offline HTML w/ AES-256, Excel `.xlsx`, PPTX, `.wtbi.json`) | Complete | `DashboardPage.tsx` | `exporters.ts`, `enterpriseEngine.ts` | DuckDB | `qa-verify.mjs` | Rich self-contained HTML with inline ECharts + GeoJSON maps; multi-sheet Excel; PPTX decks. |
| Individual Query Exports (HTML, PDF-Print, Multi-Sheet Excel, Live Share URL) | Complete | `QueryExportShareBar.tsx`, `PublicSharePage.tsx` | `exporters.ts`, `index.ts` | DuckDB + `store.ts` | Direct exporter test | Includes full AI insight, methodology steps, summary stats, visual, verified data table, and SQL. |
| Auth, Roles (`admin`/`editor`/`viewer`), Workspace Isolation & RLS | Partially implemented | `LoginPage.tsx`, `GovernanceAndEmbedPage.tsx` | `auth.ts`, `duckdb.ts`, `index.ts` | `store.ts` | `verify-security.mjs` | Strong single-instance security (JWT, bcrypt, RLS TEMP VIEWs, SSRF guard, rate limits). Missing: multi-tenant Organizations, SSO/SAML/OAuth, password reset, MFA. |
| Observability & Audit Logging | Partially implemented | `GovernanceAndEmbedPage.tsx` | `aiAnalyst.ts`, `index.ts` | `store.ts` (`aiAuditLogs`) | None | AI audit logs + `/api/v1/health` exist; lacks structured JSON request/query logging, OpenTelemetry metrics, and persistent external audit sink. |
