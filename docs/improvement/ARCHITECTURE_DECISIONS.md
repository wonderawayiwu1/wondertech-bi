# WonderTech BI — Architecture Decisions Record (ADR)

**Last Updated:** 2026-12-08

---

## ADR-001: Dedicated Zero-Dependency AST Expression Engine (`apps/api/src/expressionEngine.ts`)
- **Context:** Calculated columns, conditional columns, and row filters previously relied on raw SQL string validation. Raw SQL interpolation cannot guarantee static type safety, operator precedence checks, or clean protection against division-by-zero and disallowed functions.
- **Decision:** Implement a dedicated recursive-descent lexer, parser, typed AST, static type checker, dependency graph analyzer (Kahn's topological sort), and DuckDB SQL compiler with zero third-party expression-parser dependencies.
- **Rationale:** Avoids JS-evaluator prototype-pollution / semantic-mismatch risks, keeps the allowed function set strictly allowlisted, compiles directly to DuckDB SQL with automatic `NULLIF(divisor, 0)` division guards, and enforces AST node count (250) and depth (32) limits.

## ADR-002: Frequency-Product Join Output Prediction (`apps/api/src/joinEngine.ts`)
- **Context:** Naive join previews that materialize a full join to count output rows can exhaust memory on many-to-many or CROSS joins.
- **Decision:** Compute exact composite-key frequency tables (`_lc`, `_rc`) in DuckDB and predict matched output rows via `SUM(_lc.cnt * _rc.cnt)` in O(N) time without materializing the exploded join. Above 500,000 rows per side, switch explicitly to bounded proportional sampling (`mode: 'estimated'`).
- **Rationale:** Guarantees exact cardinality detection (`1:1`, `1:N`, `N:1`, `N:M`, `CROSS`), exact fan-out multipliers, and safe confirmation gates (`confirmFanOut: true`) before any potentially explosive join executes.

## ADR-003: Isolated Staging-Schema DAG Execution & Atomic Promotion (`apps/api/src/pipelineEngine.ts`)
- **Context:** Multi-step transformations must never corrupt original source tables or leave partially written production outputs on node failure or cancellation.
- **Decision:** Execute validated DAG pipelines in topological order inside an ephemeral DuckDB staging schema (`_wt_pipe_<runId>`), check cooperative cancellation between nodes, promote `output_table` nodes to `main.*` only after all nodes succeed, and always `DROP SCHEMA ... CASCADE` in `finally`.
- **Rationale:** Guarantees atomic publication, zero partial output pollution, clean node-level preview (`_wt_pipe_prev_*`), and full source immutability backed by `sourceVault.ts` SHA-256 Parquet snapshots.

## ADR-004: Zero-Dependency Interactive HTML+SVG DAG Canvas (`apps/web/src/components/PipelineCanvasPanel.tsx`)
- **Context:** The React 19 frontend had no existing graph library installed.
- **Decision:** Build a lightweight, strongly-typed HTML+SVG interactive DAG canvas supporting node addition, port linking (including `left`/`right` join ports), branching/merging, zoom, auto-layout, node config inspection, intermediate previews, version history/revert, and lineage inspection without adding heavy graph dependencies.
- **Rationale:** Zero React 19 peer-dependency friction, zero extra bundle bloat, and direct integration with WonderTech BI's Tailwind styling and Fastify API contracts.

## ADR-005: Separation of Row-Level Calculated Columns vs. Analytical Measures
- **Context:** Row-level expressions and filter-context-aware BI measures have fundamentally different evaluation semantics.
- **Decision:** Keep row-level calculated columns in the AST expression & DAG pipeline engine while keeping analytical measures exclusively in `semanticEngine.ts`. Never introduce a competing measure engine.
