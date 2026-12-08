# WonderTech BI — Phase 4 Architecture & Design
## Intelligent Autopilot, Editable Execution Plans, Automation Policies, Approval Workflows & Post-Execution Verification

**Date:** 2026-12-08  
**Status:** Implementing

---

## 1. Existing State & Identified Gaps

### Already Available (Phases 1–3 Foundation)
- **Phase 1 Security:** AES-256-GCM secret encryption, workspace ownership enforcement, RBAC (`admin`, `editor`, `viewer`), DuckDB path containment, `aiAuditLogs`.
- **Phase 2 Profiling & Rules:** `profilingEngine.ts` (exact/sampled deep profiles, histograms, PII masking, date gaps) and `validationEngine.ts` (8 rule types + history).
- **Phase 3 Preparation & DAG Engine:** `expressionEngine.ts` (safe AST parser/type-checker/compiler), `joinEngine.ts` (cardinality & fan-out prediction), `pipelineEngine.ts` (21-node DAG validator, isolated staging execution, atomic promotion, cooperative cancellation, versioning/revert), `sourceVault.ts` (SHA-256 Parquet/view originals + `computeTableFingerprint`).
- **Existing 5-Stage Dashboard Autopilot:** `AgentAutopilotPage.tsx` + `/agent/*` routes generate dashboard sessions (`AgentSession`) and cleaning/enrichment plans.

### Gaps Addressed in Phase 4
1. **No Server-Side Automation Policy Engine:** No Level 1–4 governance model or policy evaluation engine enforcing allowed/restricted/approval-gated operations, row limits, schema-change limits, expiration, or conflict resolution.
2. **No Governed Editable Execution Plans with Approval Workflows:** `AgentSession` lacks immutable plan versioning, step-level dependency editing, policy-driven risk assessment, explicit approval/rejection records, and idempotency-guarded execution.
3. **No Comprehensive Stale-Plan Detection Across Data + Schema + Validation + Semantic Definitions:** Phase 3 checked table checksums only; Phase 4 fingerprints datasets, schemas, validation rule versions, and certified semantic metrics together and identifies affected steps.
4. **No Post-Execution Deterministic Verification Suite:** Successful DAG runs did not previously run automated post-operation verification checks (duplicate re-check, missing-value reduction, type conversion null-loss check, filter reconciliation, join fan-out reconciliation, aggregate total reconciliation, source immutability check).

---

## 2. Phase 4 Architecture

```
Natural-Language Objective + Dataset Selection
                │
                ▼
  ┌──────────────────────────────────────────┐
  │ Stage 1: Objective Parser & Ambiguity    │  (Deterministic NLP + optional LLM grounding;
  │          Clarification Gate              │   zero PII or credentials sent to AI)
  └──────────────────────────────────────────┘
                │
                ▼
  ┌──────────────────────────────────────────┐
  │ Stage 2: Real Dataset Inspection         │  profilingEngine + dataPrepEngine +
  │          (Exact vs. Sampled Labeled)     │  validationEngine + semanticEngine + sourceVault
  └──────────────────────────────────────────┘
                │
                ▼
  ┌──────────────────────────────────────────┐
  │ Stage 3: Structured Plan Generation      │  Produces AutopilotPlan (maps 1:1 to Phase 3
  │          + Policy Engine Evaluation      │  PipelineNode DAG) + RiskAssessment +
  │          (Levels 1–4, Conflict-Safe)     │  AutopilotPlanFingerprint + Approval Requirements
  └──────────────────────────────────────────┘
                │
                ▼  (Editable DAG Steps + Immutable AutopilotPlanVersion + Stale-Plan Check)
                │  (Explicit Backend Approval Workflow: approve / reject)
                ▼
  ┌──────────────────────────────────────────┐
  │ Stage 4: Authoritative DAG Execution     │  Idempotency key + concurrency lock +
  │          via Phase 3 pipelineEngine.ts   │  isolated staging schema + atomic promotion
  └──────────────────────────────────────────┘
                │
                ▼
  ┌──────────────────────────────────────────┐
  │ Stage 5: Deterministic Post-Execution    │  Verifies source immutability, row counts,
  │          Verification Report             │  dupes, nulls, types, joins, aggregates, rules
  └──────────────────────────────────────────┘
```

## 3. Automation Levels & Policy Conflict Resolution
- **Level 1 (Assisted Analysis):** Read-only inspection, profiling, planning, and recommendations only. All data-changing operations are blocked from automatic execution.
- **Level 2 (Supervised Automation):** Low-risk reversible operations (profile, validate, calculated column, normalize text) may execute after overall plan approval; destructive/persistent modifications require explicit approval.
- **Level 3 (Controlled Automation):** Policy-allowlisted transformations may execute automatically within configured row/schema limits; high-risk/destructive operations still require explicit approval.
- **Level 4 (Advanced Governed Automation):** Full multi-step workflow orchestration within configured server-side policies, with intermediate/final verification and lineage. Never bypasses auth, workspace isolation, approval gates, or AST/SQL safety.
- **Conflict Resolution Precedence (Safest-Wins):** `prohibited/deny` > `explicit_approval` > `approval_required` > `automatic`. Disabled or expired policies are excluded before evaluation.
