# Advanced Relationship Intelligence

## Root Cause Fixed
Previously, `autoDetectRelationships` in `apps/api/src/duckdb.ts` skipped any candidate key pair where neither column was unique (`if (uniques.length === 0) continue;`), silently dropping all `many-to-many` relationships and never detecting composite keys or bridge tables. Additionally, `apps/web/src/pages/ModelViewPage.tsx` displayed a hardcoded message (`"All valid many-to-one relationships are already mapped."`) even when `1:1`, `1:N`, or `N:M` relationships existed.

## Architecture (`apps/api/src/relationshipEngine.ts`)
- **`analyzeWorkspaceRelationships(workspaceId)`** profiles every workspace table in DuckDB and evaluates candidate key pairs across **all four cardinalities**:
  - `one-to-one` (`1:1`)
  - `one-to-many` (`1:N`)
  - `many-to-one` (`N:1`)
  - `many-to-many` (`N:M`) — detected and surfaced explicitly, marked `active: false` with a fan-out warning so it is never blindly used in aggregate SQL joins.
- **Composite Key Detection**: Identifies multi-column key combinations (e.g. `branch_id + product_id`) where individual columns are non-unique but the tuple is unique and overlapping.
- **Bridge Table Detection**: Identifies junction/bridge tables whose primary structure consists of foreign keys linking two or more entity tables (e.g. `student_courses`).
- **Deterministic Confidence & Evidence**: Every detected relationship includes a `0–100` confidence score and profiling evidence (row counts, distinct counts, NULL percentages, key overlap ratio, uniqueness flags).
- **Cardinality vs. SQL Join Type**: The UI (`ModelViewPage.tsx`) explicitly distinguishes **data grain cardinality** (`1:1`, `1:N`, `N:1`, `N:M`) from **SQL join type** (`INNER`, `LEFT`, `RIGHT`, `FULL`, `CROSS`) and provides cardinality filter pills.

## API Endpoints
- `GET /api/v1/workspaces/:workspaceId/relationships/intelligence` — returns all discovered relationships, grouped `tiers` (`strong`, `probable`, `possible`, `ambiguous`, `invalid`), unreviewed `candidates`, and `acceptedRelationships`.
- `POST /api/v1/workspaces/:workspaceId/model/auto-detect` — runs all-column discovery, auto-accepts only `strong` valid non-N:M relationships, and returns unreviewed `candidates` for interactive review.
- `POST /api/v1/workspaces/:workspaceId/relationships/accept` — accepts a candidate with user-selected SQL join type (`INNER`/`LEFT`/`RIGHT`/`FULL`) and explicit confirmation gate for `many-to-many`.
- `POST /api/v1/workspaces/:workspaceId/relationships/preview` — executes DuckDB join preview (`analyzeJoin`) returning expected output rows, matched/unmatched counts, fan-out ratio, and warnings.

## All-Column & Semantic Value Discovery (Enhancement)
- **Strategies A–E**: Inspects ALL eligible columns (not just `*_id` primary/foreign keys):
  - **A (`identifier`)**: PK/FK keys (`customer_id`, `product_id`, `branch_id`).
  - **B (`exact_name`)**: Exact matching categorical/text columns (`region ↔ region`, `category ↔ category`).
  - **C (`similar_name`)**: Token/stem + table-context matching (`payment_methods.method_name ↔ sales.payment_method`, `branches.branch_name ↔ sales.branch`, `sales_channels.channel_name ↔ sales.sales_channel`, `regions.region_name ↔ branches.region`).
  - **D (`value_overlap`)**: DuckDB pushdown `GROUP BY` distinct-value comparison (`<= 500` values, labeled `sampled` if higher) combining **exact raw overlap** AND **non-destructive normalized overlap** via `normalizeValuesForComparison` (`Cash` ↔ `CASH`, `Cash Payment`, `Cach`, `MoMo` ↔ `Mobile Money`) without modifying source tables.
  - **E (`semantic`)**: Concept-group matching (`payment`, `channel`, `region`, `branch`, `category`, `customer`, `product`, `representative`, `status`, `date`) + verified unique date-dimension joins (`dim_date.date_key ↔ sales.transaction_date`).
- **False-Positive Protection**: Blocks numeric measures (`customer_age ↔ product_age`, `quantity ↔ stock_quantity`), free-text descriptions/notes, generic binary/boolean columns (`Yes/No`, `True/False`, `0/1`), non-dimension date pairs, and NULL-to-NULL matches.
- **Verification**: `scripts/verify-all-column-relationships.mjs` — **14/14 PASS** covering Tests A–K + Akwaaba categorical & date-dimension joins.
