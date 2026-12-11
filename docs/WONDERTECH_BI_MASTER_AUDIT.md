# WonderTech BI — Master Audit (Phase 0)

**Date:** 2026-12-11
**Scope:** Phase 0 of the Master Engineering Specification — inspect the existing repository, verify prior claims against source, and record gaps.
**Method:** Source inspection (exports, routes, guards, data model), the TypeScript typecheck, and direct unit checks. Earlier reports in `docs/audit/`, `docs/improvement/` and `WONDERTECH_BI_CORRECTION_MILESTONE_FINAL_REPORT.md` were **treated as claims to verify, not as facts.** Where this audit relies on a claim it has not re-run, it says so.

---

## 1. Repository state at audit time

| Item | Finding |
|---|---|
| Branch | `main`, 62 commits |
| Uncommitted work | 23 modified files + 4 untracked (`FullName.tsx`, `build-city-geo.mjs`, `public/geo/cities.json`, license). **Preserved; not reverted.** |
| Monorepo | npm workspaces: `packages/shared`, `apps/api`, `apps/web` |
| Size | ~62,000 lines of TypeScript across the engines, pages and components listed below |
| Typecheck | `npm run typecheck` passes for all three packages (run 2026-12-11) |
| Test framework | **None.** No Jest/Vitest/Playwright. Tests are 25 hand-written `scripts/verify-*.mjs` scripts, most of which need a running API — *Phase 1a (same day) added Vitest: `npm test`, 64 tests* |

## 2. Architecture as built

```
apps/web (React 19 + Vite + Tailwind 4 + ECharts + react-grid-layout + duckdb-wasm offline)
   │  REST (208 Fastify routes in apps/api/src/index.ts, one 3,575-line file)
apps/api (Fastify 5 + @duckdb/node-api + zod + exceljs/xlsx + pg/mysql2)
   ├─ data/workspaces/<id>.duckdb   one analytical DB per workspace (good isolation)
   └─ data/metadata.json           ALL metadata for ALL workspaces in one JSON file
packages/shared                     shared types (2,106 lines) + visual system
```

**Metadata store (`store.ts`).** A single in-memory object written atomically to `metadata.json` (tmp file + rename). It has 40+ collections: users, workspaces, relationships, measures, glossary, dashboards, prepSteps, chatSessions, validationRules/Runs, pipelines/versions/runs, datasetLineage, autopilot policies/plans/approvals/executions, standardization dictionaries, savedChatInsights, rlsRules, aiAuditLogs. Credentials are encrypted with AES-256-GCM when `SECRETS_ENCRYPTION_KEY` is set.

## 3. Engine inventory (verified by reading exports)

| Spec system | Existing engine(s) | What exists in source | Verdict |
|---|---|---|---|
| Ingestion | `duckdb.ts`, `spreadsheetReader.ts`, `connectors.ts`, `enterpriseEngine.ts`, `netGuard.ts` | CSV/TSV/Excel/Parquet/JSON/SQLite upload; PG/MySQL snapshot import; URL sources with SSRF guard; zero-copy attach behind `ATTACH_ALLOWED_DIRS` | **Reuse.** No XML/Avro, no encoding/delimiter override UI verified |
| Profiling & quality | `profilingEngine.ts` (`runTableDeepProfile`), `dataPrepEngine.ts` (3,484 lines) | Deep profile, PII heuristic, health audit, duplicate/outlier/disguised-null/typo detectors, affected-row inspector | **Reuse, extend.** No configurable quality policy; score weighting not shown to user |
| Preparation | `dataPrepEngine.ts`, `queryEngine.ts`, `standardizationEngine.ts`, `expressionEngine.ts` | Preview (`_wt_preview`), undo/redo snapshots (`_wt_hist`), quarantine tables, Levenshtein + Jaro-Winkler standardization with dictionaries | **Reuse.** No transformation dependency graph; history is per-step, not a versioned dataset model |
| Pipelines & lineage | `pipelineEngine.ts` | Node registry, graph validation, versions, runs, cancel, table-level `datasetLineage` | **Reuse.** Lineage is table-level only; not linked to measures/visuals |
| Relationships | `relationshipEngine.ts` (`analyzeWorkspaceRelationships`), `joinEngine.ts` (`analyzeJoin`, `executeIntelligentJoin`) | Value-overlap based discovery, cardinality, composite keys, bridge detection, join preview | **Reuse, extend.** Needs an evidence-calibrated confidence and a benchmark with false-positive measurement |
| Semantic / metrics | `semanticEngine.ts` (1,279 lines) | Fact-role inference, mandatory status filters, grain-safe metrics, `detectJoinFanout`, `reconcileFinancialMetrics`, `findUnsupportedNumbers`, `certifyPlanItem` | **Strongest engine. Make it the single source of metric truth** |
| SQL / DAX | `duckdb.ts` read-only guard, `daxEngine.ts` | Read-only guard uses both keyword deny-list **and** DuckDB statement-type check (good). DAX is a regex transpiler subset | Reuse SQL guard; DAX is a known accuracy risk |
| Business problem | `problemStatementEngine.ts`, `requirementsCompiler.ts` | Generates a problem statement from data; compiles a brief into a plan | **Partial.** No requirement matrix, no business→data dependency graph, no "unsupported request" contract |
| AI orchestration | `aiAnalyst.ts` (4,705 lines), `aiProviders.ts`, `autopilotEngine.ts`, `autopilotPolicyEngine.ts` | OpenAI-compatible calls with provider fallback (Groq↔NVIDIA etc.), `askAnythingAI`, `guardAnalystSql`, 5-stage autopilot with policies and approvals | **Refactor.** No tool registry: the LLM is prompted to emit SQL/JSON inside one large module. No native tool-calling |
| Chat | `WonderBotSidecar.tsx`, `AskAIPage.tsx`, `WonderBotCanvasPage.tsx`, `chatSessions` store, `chatInsightsService.ts` | Persisted chat sessions per workspace, chat → dashboard promote (live/snapshot) | **Partial.** No dedicated three-pane WonderBot workspace, no project memory with fact/assumption status |
| Validation | `validationEngine.ts` | User validation rules + runs | **Reuse** as the base for data contracts |
| Statistics / forecasting | `aiAnalyst.ts` (OLS trend), `enterpriseEngine.ts` (cohorts, segment lift) | Descriptive stats in SQL, OLS linear trend | **Missing:** no t-test/ANOVA/χ²/CIs/correlation matrix/regression diagnostics; no backtesting, baselines, MAE/RMSE, prediction intervals (grep for these returned nothing in `apps/api`) |
| Reconciliation | `semanticEngine.reconcileFinancialMetrics` | Metric-to-metric reconciliation inside one workspace | **Missing:** record-level cross-source reconciliation |
| Entity resolution | — | — | **Missing** |
| Dashboards / exports | `DashboardPage.tsx`, `DashboardDesignStudio.tsx`, `exporters.ts`, `visualExportEngine.ts`, `visualValidation.ts` | Grid dashboards, HTML/Excel/PPTX exports, visual validation | Reuse. Verification status is not a first-class, enforced attribute of every visual |
| Security | `auth.ts`, `secrets.ts`, `netGuard.ts`, RLS rules, rate limits | JWT + bcrypt, roles admin/editor/viewer, RLS via TEMP VIEWs, SSRF guard, AI audit log | Good single-instance base. No column-level permissions or masking policy; PII detection exists but does not gate AI context |

## 4. Defects found and fixed during this audit

### 4.1 Shift+Enter in chat composers (Part 26.3)

The earlier milestone report says this was "Tested & Passed". **Source showed a regression:** `apps/web/src/lib/chatKeyboard.ts` called `preventDefault()` on Shift+Enter, and both callers re-inserted the newline by hand, then set the caret before React re-rendered — so the caret jumped to the end of the text. The project's own check in `scripts/verify-correction-milestone.mjs` asserts that Shift+Enter must **not** call `preventDefault`; the shipped code would have failed it.

Three single-line inputs also ran their action on Shift+Enter and during IME composition: Autopilot "describe an issue" (`AgentAutopilotPage.tsx`), Power Query AI transform (`DataSourcesPage.tsx`), and SQL "Generate SQL" (`SqlDaxWorkbenchPage.tsx`).

**Fix:**
- Shift+Enter now leaves the event to the browser, so the textarea inserts the newline itself (caret, undo and selection replacement stay correct). Manual insertion removed from `WonderBotSidecar.tsx` and `AskAIPage.tsx`.
- IME detection also reads `nativeEvent.isComposing` (React's synthetic event does not expose `isComposing`).
- New `isPlainEnter()` guards the three single-line inputs. Autopilot and SQL generation also no longer fire while already busy.

**Evidence:** typecheck passes for all three packages; 6/6 direct unit checks pass (Shift+Enter → newline with no submit and no `preventDefault`; Enter submits; busy blocks duplicate send; empty not sent; IME ignored; `isPlainEnter` cases). Not yet exercised in a live browser.

## 5. Risks ranked by impact on analytical correctness

1. **No real test harness.** Checks are ad-hoc scripts, most need a live server and some need loopback LLM mocks (the earlier audit recorded 15/96 failures from that). Nothing runs in CI. Every later phase depends on fixing this first.
2. **LLM is prompted, not tool-orchestrated.** `aiAnalyst.ts` mixes prompting, SQL generation, guards and narrative in 4,705 lines. Guards (`guardAnalystSql`, `findUnsupportedNumbers`) help, but there is no typed tool registry with per-tool permissions, read/write classes or approval gates.
3. **Single `metadata.json` for all tenants.** Whole-file rewrite on every change: fine for one user, but it limits concurrency, versioning and audit at enterprise scale, and one corrupt write affects every workspace (there is a backup-on-parse-failure path).
4. **Verification is not a universal attribute.** Semantic metrics can be certified, but ad-hoc chat SQL, Explore builder charts and DAX results do not carry an enforced `Verified / Provisional / Failed` status to the dashboard.
5. **Lineage stops at tables.** No path from visual → measure → query → transformation → source file hash.
6. **Statistics and forecasting are thin.** Only an OLS trend line; any "forecast" today has no backtest or baseline.
7. **DAX transpiler is regex-based.** Unsupported filter context can silently approximate.
8. **PII does not gate AI context.** Detection exists in profiling but is not applied when building prompts.

## 6. What is not yet verified by this audit

- The benchmark numbers in `docs/audit/WONDERTECH_BI_ANALYTICAL_RELIABILITY_AUDIT.md` (16/16) and the milestone report (48/48, 51/51) were **not re-run** here: they need a running API. Re-running them is the first item in Phase 1.
- Large-dataset performance limits: no measurements exist in the repo.
- Part 3 external technology research: not yet done (see roadmap).
