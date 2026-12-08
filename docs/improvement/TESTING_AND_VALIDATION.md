# WonderTech BI — Testing & Validation Registry

**Last Updated:** 2026-12-08

---

## Automated Verification Suites

| Suite | Script | Coverage |
|---|---|---|
| Phase 1 Security | `node scripts/verify-phase1-security.mjs` | AES-256-GCM encryption, atomic migration, prod bootstrap, workspace isolation, DuckDB path containment (39/39) |
| Phase 2 Profiling & Rules | `node scripts/verify-phase2-profiling.mjs` | Key rotation (5/5), exact/sampled deep profiling, histograms, date gaps, PII masking, all 8 validation rule types (33/33) |
| Phase 3A Expressions | `node scripts/verify-phase3-expressions.mjs` | Precedence, nested IF/CASE, nulls, div-by-zero, numeric/string/date functions, type mismatches, cycle detection, malicious input blocking, 100k-row preview (**21/21 PASS**) |
| Phase 3B Joins | `node scripts/verify-phase3-joins.mjs` | 1:1, N:1, N:M, NULL keys, composite keys, type mismatches + cast, empty tables, CROSS JOIN gate, fan-out metric inflation proof (**13/13 PASS**) |
| Phase 3C Pipelines | `node scripts/verify-phase3-pipelines.mjs` | Cycle/missing-input rejection, branching+merging DAG execution, intermediate node preview, failure isolation, cancellation, versioning & revert (**9/9 PASS**) |
| Phase 3D/E Lineage & Autopilot | `node scripts/verify-phase3-lineage.mjs` | SourceVault SHA-256 preservation, immutable originals, DatasetLineageRecord, deterministic reproducibility, Autopilot DAG generation, stale-plan blocking (**11/11 PASS**) |
| Phase 4 Governed Autopilot | `node scripts/verify-phase4-autopilot.mjs` | Policy engine (Levels 1–4, conflicts, expiration, isolation), real-data planning & clarification, plan editing/versioning, approval gates, stale-plan detection, DAG execution, idempotency, cancellation, deterministic post-execution verification (**30/30 PASS**) |
| Visual Intelligence & Unified Exports | `node scripts/verify-visual-intelligence.mjs` | Centralized asset library & MIT license manifest, secure PNG/SVG upload & sanitization, workspace isolation, semantic icon registry, 8 themes, schema-driven context detection across 14 domains, offline single-file HTML (zero CDNs), PKZIP package, Print/PDF, styled Excel (**28/28 PASS**) |
| WonderPrep Audit | `node scripts/verify-wonderprep.mjs` | 18+ anomaly detectors, dry-run previews, quarantine, undo/redo, SQL recipe export (28/28) |
| Smart Enrichment | `node scripts/verify-enrichment.mjs` | `dim_date`, calculated columns, canonical measures, CLV, UNPIVOT, Autopilot/Chat integration (19/19) |
| DataPrep Transforms | `node scripts/verify-dataprep.mjs` | Every transform preview == apply, exact undo, source vault replay, 6M-row sampled audit (99/99) |
