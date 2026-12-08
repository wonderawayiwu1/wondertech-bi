# WonderTech BI — Current Architecture Audit (Phase 1)

**Audit Date:** 2026-12-08  
**Scope:** Evidence-based inspection of the entire repository (`packages/shared`, `apps/api`, `apps/web`, `scripts`, `Dockerfile`, `.env.example`).  
**Mode:** Read-only investigation. No application code, schemas, prompts, or dependencies were modified.

---

## 1. Verified Technology Stack

Verified directly from [package.json](file:///c:/Ai_Data_Analysis/package.json), [apps/api/package.json](file:///c:/Ai_Data_Analysis/apps/api/package.json), [apps/web/package.json](file:///c:/Ai_Data_Analysis/apps/web/package.json), and [Dockerfile](file:///c:/Ai_Data_Analysis/Dockerfile):

| Layer | Verified Technology | Version / Notes | Evidence |
| :--- | :--- | :--- | :--- |
| **Monorepo** | npm workspaces | `packages/shared`, `apps/api`, `apps/web` | `package.json` |
| **Language** | TypeScript (ESM) | `^5.7.3` | `tsconfig.base.json`, `package.json` |
| **Runtime** | Node.js | `node:22-slim` in Docker (`@types/node ^22.13.4`) | `Dockerfile`, `apps/api/package.json` |
| **Backend Web Framework** | Fastify | `^5.2.1` (`@fastify/cors`, `@fastify/multipart`, `@fastify/static`) | `apps/api/src/index.ts` |
| **Analytical Engine** | DuckDB (`@duckdb/node-api`) | `"latest"` (**unpinned — risk**) | `apps/api/src/duckdb.ts` |
| **Metadata Persistence** | Local JSON file (`data/metadata.json`) | Atomic temp-file write + rename (`MetadataStore`) | `apps/api/src/store.ts` |
| **Auth** | JWT (`jsonwebtoken ^9.0.2`) + `bcryptjs ^2.4.3` | HS256, 32+ char secret enforced in prod | `apps/api/src/auth.ts` |
| **Frontend** | React `^19.0.0` + Vite `^6.1.1` + Tailwind CSS `^4.0.9` | Code-split Vite production bundle | `apps/web/package.json`, `vite.config.ts` |
| **Charting & Visuals** | Apache ECharts `^5.6.0` | Used in web UI + inlined in offline HTML exports | `VisualRenderer.tsx`, `exporters.ts` |
| **SQL/DAX Editor** | CodeMirror 6 (`@uiw/react-codemirror`, `@codemirror/lang-sql`) | Used in `SqlDaxWorkbenchPage.tsx` | `apps/web/package.json` |
| **Spreadsheets & Decks** | SheetJS (`xlsx ^0.18.5`), `pptxgenjs ^4.0.1` | Excel ingestion/export + PPTX export | `duckdb.ts`, `exporters.ts`, `enterpriseEngine.ts` |
| **External DB Connectors** | `pg ^8.13.3`, `mysql2 ^3.12.0`, DuckDB SQLite attach | Live SQL import connectors | `apps/api/src/connectors.ts` |
| **AI Integration** | OpenAI-compatible HTTP client (`fetch`) | Groq, NVIDIA NIM, OpenRouter, Gemini, OpenAI, Ollama, Custom + Deterministic Offline fallback | `apps/api/src/aiProviders.ts`, `aiAnalyst.ts` |
| **Testing** | Custom Node ESM verification scripts (`scripts/verify-*.mjs`) | **No formal test runner (Vitest/Jest/Playwright)** | `scripts/` |

### Dependency Hygiene Findings (Verified)
- **Installed but UNUSED packages (0 imports across codebase):**
  - `zod` (`apps/api/package.json`) — 0 hits. Request validation is hand-written in `index.ts`.
  - `react-router-dom` (`apps/web/package.json`) — 0 hits. Routing is managed via React state (`nav` in `App.tsx`) and `window.location.pathname` checks for `/share/:token`.
  - `react-grid-layout` (`apps/web/package.json`) — 0 hits.
- **Unpinned critical native dependency:** `@duckdb/node-api: "latest"` in `apps/api/package.json` risks breaking builds on upstream major releases.
- **Security advisory exposure:** `xlsx ^0.18.5` (installed in both `apps/api` and `apps/web`) carries known prototype-pollution/ReDoS CVEs on untrusted spreadsheets.

---

## 2. Repository Structure & Module Responsibilities

| Module | Size | Responsibility |
| :--- | :---: | :--- |
| `packages/shared/src/index.ts` | 995 lines | Shared TypeScript domain contracts (Auth, Workspaces, Schemas, AST, Charts, Dashboards, Autopilot, WonderPrep Audit, Enrichments, ShareLinks, Governance). |
| `apps/api/src/index.ts` | 2,108 lines | Fastify HTTP server, static SPA hosting, security headers, rate limiters, auth, uploads, prep/enrichment routes, query routes, AI routes, exports, public shares, MCP endpoints. |
| `apps/api/src/duckdb.ts` | 1,305 lines | Per-workspace DuckDB instance pool, per-query connection isolation (`withConnection`), read-only SQL guard, RLS TEMP VIEW enforcement, file ingestion, zero-copy attach, profiling, relationship detection/validation. |
| `apps/api/src/semanticEngine.ts` | 944 lines | Deterministic Semantic Metric Engine: infers table roles (`order_fact`, `returns_fact`, `marketing_fact`, `inventory_snapshot`, `dimension`), mandatory status rules, grain-safe base & derived metrics, SQL guards, and cross-metric validation. |
| `apps/api/src/dataPrepEngine.ts` | 2,866 lines | WonderPrep 6-dimension health audit (18+ anomaly/inconsistency detectors), 35+ type-safe DuckDB transforms, dry-run staging preview (`_wt_preview`), live affected-rows inspector, plain-English action descriptions, SQL recipe export. |
| `apps/api/src/enrichmentEngine.ts` | 1,049 lines | Power BI Smart Enrichment & Modeling Engine: `dim_date` calendar generation + auto-linking, lead-time/SLA/commercial/banding calculated columns, canonical measures, CLV/dim/bridge/append derived tables, wide-table unpivot, Excel Grand Total removal. |
| `apps/api/src/queryEngine.ts` | 1,051 lines | Visual Query AST compiler, dashboard slicer SQL rewriter (`runDashboardFilteredSql`), Explain Spike/Drop driver decomposition, persisted `_wt_hist` time-travel undo/redo snapshots, `applyDataPrepTransform`, `runGuidedAutoClean`. |
| `apps/api/src/aiAnalyst.ts` | 3,944 lines | 5-Stage Agentic Autopilot, WonderBot Chat (`askAnythingAI`), Senior Analyst Intelligence Reports, natural-language transforms, semantic search, SQL debugger/repair, instant summaries. |
| `apps/api/src/exporters.ts` | 2,294 lines | Standalone offline interactive HTML (dashboard & single-query, optional AES-256-GCM encryption), multi-sheet Excel `.xlsx` (dashboard & single-query), portable `.wtbi.json` project archive export/import. |
| `apps/api/src/enterpriseEngine.ts` | 1,394 lines | Replayable prep steps, PowerPoint `.pptx` executive deck generator, Key Influencers & Cohort analysis, Alert rules, Cloud connectors (`safeFetch`), RLS helpers. |
| `apps/api/src/daxEngine.ts` | 491 lines | DAX-to-DuckDB SQL transpiler (`CALCULATE`, `SUMX`, `DIVIDE`, `DISTINCTCOUNT`, `TOTALYTD`, etc.). |
| `apps/api/src/connectors.ts` | 190 lines | PostgreSQL, MySQL, and SQLite table discovery & import. |
| `apps/api/src/auth.ts` & `netGuard.ts` | 210 / 63 lines | JWT auth, workspace isolation, RLS gate (`RLS_SAFE_ROUTES`), SSRF private-IP/redirect guard. |
| `apps/api/src/store.ts` | 794 lines | JSON file store (`data/metadata.json`) holding users, workspaces, relationships, measures, dashboards, questions, shares, prep steps, history, alerts, RLS rules, audit logs. |
| `apps/web/src/` | 14 pages + 7 components + `VisualRenderer.tsx` (2,499 lines) | Full React SPA: Projects Hub, Data Hub + WonderPrep Studio, Model View, Explore Studio, Dashboards, AI Autopilot, WonderBot Canvas + Sidecar, SQL/DAX Studio, Enterprise Automation, Governance & Embed, Settings, Public Share. |

---

## 3. Actual Application Architecture

**Verified Classification:** **Modular Monolith** (single Node.js/Fastify process serving both REST API and built React SPA static assets, backed by per-workspace embedded DuckDB files + a single JSON metadata file).

### End-to-End Data Flow (Verified)

```mermaid
flowchart LR
    U[User / Browser SPA] --> API[Fastify API index.ts]
    API --> AUTH[Auth + Workspace + RLS Gate auth.ts]
    AUTH --> ING[Ingestion duckdb.ts / connectors.ts]
    ING --> DDB[(Per-Workspace DuckDB .duckdb)]
    API --> META[(metadata.json store.ts)]
    DDB --> PROF[Profiler & Relationship Validator]
    PROF --> PREP[WonderPrep Audit & Enrichments]
    PREP --> DDB
    DDB --> SEM[Semantic Metric Engine semanticEngine.ts]
    SEM --> AI[AI Analyst & 5-Stage Autopilot aiAnalyst.ts]
    SEM --> QE[Query & Slicer Engine queryEngine.ts]
    AI --> QE
    QE --> DDB
    QE --> VIS[VisualRenderer ECharts / Tables]
    QE --> EXP[Exporters: HTML / PDF / XLSX / PPTX / Live Share]
```

### Architectural Strengths
1. **Per-query DuckDB connection isolation (`withConnection`):** Eliminates concurrent connection crashes while sharing one `DuckDBInstance` per workspace.
2. **Deterministic Semantic Metric Engine (`semanticEngine.ts`):** Separates metric math from LLM planning, preventing fact-to-fact fan-out and enforcing mandatory status filters.
3. **Staging-table Dry-Run Previews (`_wt_preview`), Quarantine Tables (`*_quarantine`), and Reversible Snapshots (`_wt_hist`):** Protects live user data during preparation.
4. **Zero-copy Big-Data Views (`attachLocalBigDataFile`):** Queries external Parquet/CSV globs directly with auto-materialization guard before mutation.
5. **Real SSRF, RLS, and Production Security Controls:** `netGuard.ts`, `RLS_SAFE_ROUTES`, JWT prod secret enforcement, and rate limiting are genuinely implemented.

### Architectural Weaknesses
1. **Oversized Monolithic Source Files:** `aiAnalyst.ts` (3,944 lines), `dataPrepEngine.ts` (2,866 lines), `VisualRenderer.tsx` (2,499 lines), `DataSourcesPage.tsx` (2,356 lines), `exporters.ts` (2,294 lines), `index.ts` (2,108 lines), and `DashboardPage.tsx` (2,024 lines) reduce maintainability and increase regression risk.
2. **Single-File JSON Metadata Store (`data/metadata.json`):** Synchronous full-file rewrite (`fs.writeFileSync` + rename) on every mutation does not scale to multi-instance horizontal deployment or high-concurrency enterprise teams.
3. **No Background Job Queue:** Long-running ingestion, large audits, Autopilot planning, and PPTX/HTML exports execute inline within HTTP request handlers.
4. **No Formal Automated Test Framework / CI:** Verification relies on ad-hoc `scripts/verify-*.mjs` scripts rather than Vitest/Playwright with CI enforcement.
