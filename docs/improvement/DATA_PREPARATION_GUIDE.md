# WonderTech BI — Data Preparation & Pipeline Guide

**Last Updated:** 2026-12-08

---

## 1. Deep Profiling & PII Protection (`profilingEngine.ts`)
- **Exact vs. Sampled Transparency:** Tables up to 250,000 rows are profiled in `EXACT` mode by default; larger tables automatically switch to a labeled `SAMPLED` mode (100,000 rows) with a one-click override to force a full exact scan.
- **Metrics Computed:** Numeric distributions (min, max, mean, median, p05/p25/p75/p95, IQR, stddev, variance, zero/negative/positive counts, Tukey outliers, equi-width histograms), categorical Top-N frequencies, text lengths & whitespace padding, date periodicity & missing date gaps, and PII detection (`email`, `phone`, `ssn_national_id`, `credit_card`, `ip_address`, `iban`) with automatic sample masking.

## 2. User-Defined Validation Rules (`validationEngine.ts`)
- Supported rule types: `not_null`, `unique`, `range`, `allowed_values`, `regex`, `cross_column`, `row_expression`, `referential_integrity`.
- Each rule carries severity (`error` or `warning`), returns exact pass/fail counts and up to 25 failing sample rows, and logs execution history.

## 3. Safe AST Expression Language (`expressionEngine.ts`)
- **Arithmetic:** `+`, `-`, `*`, `/`, `%`, `()`, unary `-`/`+`. Division and modulo automatically guard against zero via `NULLIF(divisor, 0)`.
- **Comparisons & Logic:** `=`, `!=`, `<>`, `>`, `<`, `>=`, `<=`, `AND`, `OR`, `NOT`, `IS NULL`, `IS NOT NULL`.
- **Conditionals & Nulls:** `IF(cond, a, b)`, `CASE WHEN ... THEN ... ELSE ... END`, `COALESCE(...)`, `NULLIF(a, b)`.
- **Numeric Functions:** `ABS`, `ROUND`, `FLOOR`, `CEIL`, `POWER`, `SQRT`, `LOG`, `EXP`.
- **String Functions:** `TRIM`, `LOWER`, `UPPER`, `LENGTH`, `CONCAT`, `SUBSTRING`, `REPLACE`, `LEFT`, `RIGHT`.
- **Date Functions:** `YEAR`, `MONTH`, `DAY`, `DATE_DIFF`, `DATE_ADD`, `DATE_TRUNC`, `EXTRACT`.
- **Explicit Casting:** `CAST(expr AS STRING | INTEGER | DECIMAL | FLOAT | BOOLEAN | DATE | TIMESTAMP)`.

## 4. Join Intelligence (`joinEngine.ts`)
- Supports `INNER`, `LEFT`, `RIGHT`, `FULL`, and `CROSS` joins with single or composite keys.
- Profiles individual and composite key uniqueness, null counts, matched/unmatched counts, cardinality (`1:1`, `1:N`, `N:1`, `N:M`, `CROSS`), and expected output row expansion.
- Requires explicit confirmation (`confirmFanOut: true`) before executing CROSS joins or high/critical fan-out joins.

## 5. Executable Visual DAG Pipelines & SourceVault Lineage (`pipelineEngine.ts`, `sourceVault.ts`)
- Supports 21 registered node types across Source, Inspection, Cleaning, Transformation, Combination (`join`, `union`), and Output categories.
- Every pipeline save creates an immutable version snapshot supporting version history and revert.
- Every run preserves original source tables in `sourceVault.ts` (ZSTD Parquet + SHA-256 checksum + version), executes in an isolated staging schema, promotes outputs atomically only on full success, and records a full `DatasetLineageRecord`.
