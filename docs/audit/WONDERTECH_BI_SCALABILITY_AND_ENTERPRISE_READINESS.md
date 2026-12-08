# WonderTech BI — Scalability & Enterprise Readiness Audit (Phase 1)

## 1. Large Dataset & Performance Readiness

### What Currently Scales Well (Verified)
- **DuckDB Embedded OLAP Engine (`apps/api/src/duckdb.ts`):** Uses per-workspace `.duckdb` files with dynamic `memory_limit` (up to 65% RAM, capped at 32GB), multi-threading (up to 16 cores), out-of-core `temp_directory` spilling, and `streamAndReadUntil(sql, maxRows + 1)` so Node.js never materializes multi-million-row query results in V8 heap memory.
- **Zero-Copy File Attach (`attachLocalBigDataFile`):** Reads local Parquet/CSV globs (`*.parquet`) via DuckDB `VIEW`s with predicate pushdown and column pruning.
- **Sampling & Snapshot Guardrails (`.env.example`, `queryEngine.ts`):**
  - Audits full-scan up to `AUDIT_FULL_SCAN_ROWS` (default 2M rows), then sample (`AUDIT_SAMPLE_ROWS = 500k`).
  - Undo snapshots (`_wt_hist`) skip tables > 2M rows to avoid disk exhaustion.
  - Server-side `LIMIT/OFFSET` pagination in Explore Studio and Power Query preview.
  - Configurable `QUERY_TIMEOUT_MS` (default 120s).

### Bottlenecks Blocking 100M+ / Multi-User Enterprise Scale (Verified)
1. **Excel Ingestion Loads Entire Workbook Into Node RAM (`duckdb.ts`):** `XLSX.read(fs.readFileSync(...))` buffers large `.xlsx` files completely in Node memory before writing temp CSVs. Multi-100MB Excel files can OOM the API process.
2. **Single-File JSON Metadata Store (`apps/api/src/store.ts`):** `metadata.json` is serialized via `JSON.stringify` and rewritten synchronously on disk on every mutation (`store.save()`). Under concurrent enterprise users or multi-replica deployments, this causes write contention, lock errors, and prevents horizontal scaling.
3. **Inline Synchronous HTTP Execution:** Long-running operations (5-Stage Autopilot, large file ingestion, multi-million-row audits, PPTX/HTML bundle exports) run inside HTTP request handlers rather than a background job worker queue with progress streaming and cancellation.
4. **In-Memory Rate Limiters & Caches:** Rate limiters (`index.ts`), `schemaCache`, `cleaningCache`, and `modelCache` (`semanticEngine.ts`) are process-local `Map`s — incompatible with multi-node load balancing.
5. **No External Warehouse Pushdown:** PostgreSQL and MySQL connectors (`connectors.ts`) pull snapshots into DuckDB rather than supporting live federated pushdown for billion-row enterprise warehouses (Snowflake, BigQuery, Databricks, ClickHouse, Trino).

### Recommended Scale Evolution Path (When Justified)
- **Stage 1 (1–50 users, up to ~50M rows):** Replace `metadata.json` with PostgreSQL/SQLite transactional metadata store; add an async job runner for ingestion/Autopilot/exports; add DuckDB connection/memory quotas per workspace.
- **Stage 2 (Enterprise / 100M–1B+ rows):** Add pluggable execution adapters (DuckDB for local/Parquet/S3 + live SQL pushdown to PostgreSQL/BigQuery/Snowflake/ClickHouse) behind the existing `semanticEngine.ts` + `queryEngine.ts` abstraction.

---

## 2. Security, Multi-Tenancy & Enterprise Governance Audit

### Verified Security Controls Already in Place (`verify-security.mjs` Part 1: 48/48 Passed)
- **Authentication (`auth.ts`):** `bcrypt` password hashing (cost 10), HS256 JWT tokens, **enforced `JWT_SECRET >= 32 chars` in `NODE_ENV=production`**, self-registration disabled by default in production.
- **SQL Injection & Read-Only Guard (`duckdb.ts`):** AST/token validation blocks multi-statements, comments-in-strings, `COPY`, `ATTACH`, `read_csv()`, `glob()`, `getenv()`, `READ_TEXT`, and dollar-quoted smuggling on read-only endpoints.
- **Row-Level Security (`auth.ts`, `duckdb.ts`):** Engine-level `TEMP VIEW` filters enforce RLS across CTEs, joins, and aggregations, block `_wt_hist` and catalog-qualified bypasses, and gate non-RLS routes via `RLS_SAFE_ROUTES` (returning 403).
- **SSRF & Path-Traversal Defense (`netGuard.ts`, `duckdb.ts`):** Blocks private RFC1918/loopback/cloud-metadata IPs across redirect hops; `ATTACH_ALLOWED_DIRS` allowlist required in production.
- **Encrypted Offline Exports & Password-Protected Shares:** AES-256-GCM offline HTML encryption (`exporters.ts`), rate-limited share password unlock (`shareUnlockLimiter`).
- **Container Hardening (`Dockerfile`):** Multi-stage `node:22-slim` build running as unprivileged `USER node` with built-in `/api/v1/health` `HEALTHCHECK`.

### Confirmed Enterprise & Multi-Tenancy Gaps
1. **No Organization / Tenant Entity:** `auth.ts` checks `user.role === 'admin'` (global!) or `!ws.ownerId || ws.ownerId === user.id`. Legacy workspaces with no `ownerId` are visible to every logged-in user. True B2B / government multi-tenancy requires `Organization` isolation, team memberships, and workspace-scoped RBAC.
2. **No Enterprise Identity (SSO / SAML / OIDC / MFA) or Password Reset:** Only local email/password login exists; default seed admin (`admin@wondertech.bi / admin123` in `store.ts`) must be forced-changed or disabled in production.
3. **Sensitive Secrets in Plaintext JSON (`data/metadata.json`):** External DB passwords, AI API keys, and Web Search keys are stored in `metadata.json` on disk without envelope encryption (KMS / `APP_ENCRYPTION_KEY`).
4. **Auditability & Observability Gaps:** `aiAuditLogs` tracks AI calls in `metadata.json`, but there is no immutable security/data-access audit trail, no structured JSON request/query telemetry, no Prometheus/OpenTelemetry metrics, and no automated backup/restore workflow for `.duckdb` + metadata.
5. **Known CVE Exposure in `xlsx ^0.18.5`:** Untrusted Excel uploads should be parsed with a patched/maintained alternative or isolated worker process.
