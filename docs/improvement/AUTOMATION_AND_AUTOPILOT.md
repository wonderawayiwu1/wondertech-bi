# WonderTech BI — Automation & Autopilot Pipeline Integration

**Last Updated:** 2026-12-08

---

## 1. Autopilot DAG Pipeline Generation (`POST /api/v1/workspaces/:workspaceId/prep/pipelines/from-autopilot`)
Autopilot no longer relies solely on ad-hoc linear cleaning steps. Given a target workspace table, `generateAutopilotPipeline` in `apps/api/src/pipelineEngine.ts`:
1. Runs `runTableDeepProfile` (exact/sampled distribution, duplicates, text padding, PII scan).
2. Runs `runWorkspaceHealthAudit` (6-dimension health score and anomaly findings).
3. Reads active workspace validation rules from `validationEngine.ts`.
4. Constructs a real, editable, validated `PipelineDefinition` (`origin: 'autopilot'`) consisting of `source_table` → `profile` → targeted cleaning nodes (`dedupe` flagged `destructive: true`, `normalize_text` for padded whitespace) → `validate` gate → `output_table`.
5. Captures `sourceSnapshots` (table checksum, row count, column names & types) at plan creation time.
6. Returns per-node plain-English explanations and destructive-operation flags for human review and approval before execution.

## 2. Stale-Plan Detection (`GET /api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/staleness`)
- Before executing a pipeline with recorded `sourceSnapshots`, `executePipeline` runs `checkPipelineStaleness`.
- Compares live `computeTableFingerprint(workspaceId, tableName)` against saved snapshots for missing tables, schema changes (column names/types), and data checksum changes.
- If the plan is stale, execution is **blocked** with a clear explanation until the analyst either revalidates/refreshes snapshots (`PUT .../pipelines/:pipelineId` with `refreshSnapshots: true`) or explicitly overrides with `allowStale: true`.
- In `PipelineCanvasPanel.tsx`, a prominent amber banner surfaces stale-plan reasons with one-click revalidation.

## 3. Phase 4 Governed Autopilot, Automation Levels 1–4 & Policy Engine (`autopilotPolicyEngine.ts`, `autopilotEngine.ts`)
- **Four Server-Side Enforced Automation Levels:**
  - **Level 1 (Assisted Analysis):** Read-only inspection, profiling, validation, and recommendations; all data-changing operations are prohibited from automatic execution.
  - **Level 2 (Supervised Automation):** Reversible ops require plan approval; destructive/output/join operations require explicit approval.
  - **Level 3 (Controlled Automation):** Policy-allowlisted non-destructive ops execute automatically within row/schema limits; destructive ops still require explicit approval.
  - **Level 4 (Advanced Governed Automation):** Full multi-step DAG workflow orchestration strictly governed by workspace policies (`restrictedOperations`, `maxAffectedRows`, `maxDatasetRows`, `allowSchemaChanges`, `allowDestructiveWithoutApproval`).
- **Conflict Resolution:** Active (enabled, non-expired) policies resolve using safest-wins precedence (`prohibited > explicit_approval > approval_required > automatic`).
- **Comprehensive Stale-Plan Detection:** Tracks dataset checksums, schema signatures, validation rule versions, and semantic metric/relationship signatures; blocks execution of stale plans until revalidated and reapproved.
- **Post-Execution Deterministic Verification:** Every completed run executes automated DuckDB verification checks (source immutability, output row-count reconciliation, post-dedupe duplicate count, post-imputation NULL count, post-cast schema check, post-filter row bound, post-join fan-out check) and emits an `AutopilotVerificationReport`.
