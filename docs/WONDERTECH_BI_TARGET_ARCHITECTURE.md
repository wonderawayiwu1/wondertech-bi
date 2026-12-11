# WonderTech BI — Target Architecture and Roadmap

**Status:** Proposal (Phase 0). Grounded in `WONDERTECH_BI_MASTER_AUDIT.md`. External technology research (spec Part 3) is still to be done and may revise the choices marked *provisional*.

## 1. Principles

1. **Extend, don't replace.** Keep Fastify + DuckDB + React. No new infrastructure (Spark, vector DB servers, orchestration frameworks) unless a measured limit requires it.
2. **The LLM orchestrates; engines compute.** Every number shown to a user comes from DuckDB or deterministic TypeScript, never from model text.
3. **One evidence model.** Every result, relationship, transformation and visual carries the same `Evidence` + `VerificationStatus` record.
4. **Semantic engine = single source of metric truth.** Chat, Explore, dashboards, exports and DAX all resolve metrics through `semanticEngine.ts`.

## 2. Target shape

```
                    ┌──────────── WonderBot workspace (new page) ───────────┐
                    │ conversations │ messages + rich blocks │ context panel  │
                    └───────────────────────────┬───────────────────────────┘
                                                │
                          Orchestrator (new, thin) — plan → tools → verify → narrate
                                                │
                     Tool Registry (new): typed zod in/out, class = read | preview | write,
                     permission check, approval gate, audit log, row/size limits
                                                │
   ┌──────────┬──────────┬───────────┬──────────┼──────────┬───────────┬────────────┐
 profiling  dataPrep  relationship  join     semantic   stats (new)  validation  pipeline
 Engine     Engine    Engine        Engine   Engine     forecasting  (contracts) (lineage)
   └──────────┴──────────┴───────────┴──────────┴──────────┴───────────┴────────────┘
                                                │
                     DuckDB per workspace  +  metadata store (behind a repository interface)
```

### New shared contracts (`packages/shared`)

```ts
type VerificationStatus = 'verified' | 'verified_with_limitations' | 'provisional'
                        | 'needs_review' | 'failed' | 'unsupported';
type Provenance = 'confirmed' | 'user_assumption' | 'ai_inferred' | 'hypothesis' | 'rejected' | 'superseded';

interface Evidence { checks: { name: string; passed: boolean; detail: string; metric?: number }[];
                     sql?: string[]; sourceTables: string[]; datasetVersion?: string; computedAt: string; engineVersion: string; }

interface ToolSpec<I, O> { name: string; class: 'read' | 'preview' | 'write'; input: ZodType<I>; output: ZodType<O>;
                           requiresApproval: (i: I, ctx) => boolean; run: (i: I, ctx) => Promise<O>; }
```

## 3. Key decisions

| Decision | Choice | Reason |
|---|---|---|
| Tool calling | Use provider-native tool calling where `aiProviders.ts` supports it, else JSON-mode with zod validation. Same registry either way | Keeps the BYOK/multi-provider design; zod is already a dependency |
| Orchestration | Small, explicit state machine in TypeScript, not LangGraph | Single process, no Python, auditable; *provisional* pending research |
| Retrieval | Metadata + profile + glossary search in DuckDB (FTS extension or simple scoring), no vector server initially | Schema-grounded retrieval matters more than embeddings at current scale |
| Statistics | DuckDB aggregates + a small vetted TS module (t/χ²/F distributions, OLS with diagnostics, ETS/seasonal-naive baselines, rolling-origin backtests) | No Python runtime today; every routine tested against published reference values |
| Metadata | Introduce a `MetadataRepository` interface over `store.ts`; keep JSON as default, add an optional per-workspace SQLite/DuckDB metadata table later | Unblocks concurrency/versioning without a migration flag day |
| Tests | Add Vitest (unit + engine integration against in-process DuckDB) and keep `verify-*.mjs` as end-to-end checks | The one dependency justified on day one: every later phase depends on it |

## 4. Roadmap (dependency-ordered)

| Phase | Deliverable | Depends on | Done when |
|---|---|---|---|
| **1a** Test foundation ✅ *done 2026-12-11 — see `docs/BENCHMARK_AND_TESTING_GUIDE.md`; Autopilot mock-LLM section not yet ported* | Vitest in `apps/api`; in-process DuckDB fixtures; port the semantic benchmark and keyboard checks; `npm test` at root | — | Benchmark runs without a live server and is reproducible |
| **1b** Evidence + verification contracts | `VerificationStatus`, `Evidence`, `Provenance` in shared; semantic metrics and dashboard visuals carry them; UI badge that cannot show "verified" for failed checks | 1a | A failed fan-out check renders as Failed on the dashboard (test) |
| **1c** Tool registry | Wrap existing engine functions as tools (`inspect_table`, `profile_dataset`, `run_readonly_sql`, `discover_relationships`, `validate_join`, `preview_transformation`, `execute_transformation`, `rollback_transformation`, `compute_metric`) with class, permission and approval; audit every call | 1a | Write-class tools refuse without approval (test) |
| **2** WonderBot workspace | New page: conversation list, rich message blocks, context panel; orchestrator loop over the registry; project memory with `Provenance` and an editable memory view | 1b, 1c | E2E: ask a question, see the evidence SQL and verified status, correct a memory item |
| **3** Benchmark expansion | Retail benchmark with injected problems + clean control set; ground truth computed independently (Python or hand-verified SQL) and committed; precision/recall for findings and relationships | 1a | Scores published in `docs/BENCHMARK_AND_TESTING_GUIDE.md` |
| **4** Business problem analyser | Requirement matrix + business→data dependency graph from `problemStatementEngine` / `requirementsCompiler`; explicit "unsupported" outcomes | 2 | A CLV request without customer history returns Unsupported with the missing data listed |
| **5** Preparation dependency planner + versioned datasets | Transformation DAG, dataset version ids, column-level lineage hooks | 1b | Rollback restores the exact prior version hash |
| **6** Statistics & forecasting | Hypothesis tests, CIs, correlation, regression diagnostics; forecasting with baselines, rolling-origin backtest, intervals; refuses unsuitable series | 1a, 3 | Matches reference outputs within tolerance |
| **7** Reconciliation + entity resolution | Record-level matching with tolerances; candidate matches Confirmed/Probable/Ambiguous/Rejected | 5 | Benchmark reconciliation report matches ground truth |
| **8** Governance | Column permissions + masking; PII gates AI context; provider data policies | 1c | Masked column never appears in an LLM request (test on the outgoing payload) |
| **9** Observability & contracts | Data contracts from `validationEngine`; schema drift; impact analysis over lineage | 5 | Dropping a source column lists affected measures/visuals |
| **10** Release verification | Performance measurements at 3 dataset sizes, security tests, docs set from spec Part 32 | all | Final report with real numbers |

Research deliverables (`docs/research/*`, spec Part 3) run alongside Phases 1–2 and must be finished before the choices marked *provisional* are locked.
