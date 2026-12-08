import type {
  AutopilotAutomationLevel,
  AutopilotOperationDecision,
  AutopilotPolicy,
  AutopilotPolicyEvaluation,
  PipelineNodeType
} from '@wondertech/shared';
import { newId, store } from './store.js';

// ============================================================================
// WonderTech BI — Phase 4: Deterministic Automation Policy Engine
// ============================================================================

const READ_ONLY_OPS = new Set<PipelineNodeType>(['source_table', 'profile', 'validate']);
const DESTRUCTIVE_OPS = new Set<PipelineNodeType>(['dedupe', 'filter_rows']);
const SCHEMA_CHANGING_OPS = new Set<PipelineNodeType>([
  'cast_type',
  'rename_columns',
  'calculated_column',
  'conditional_column',
  'split_column',
  'merge_columns',
  'date_transform',
  'pivot',
  'unpivot',
  'aggregate',
  'join'
]);

const DECISION_RANK: Record<AutopilotOperationDecision, number> = {
  automatic: 0,
  approval_required: 1,
  explicit_approval: 2,
  prohibited: 3
};

function stricterDecision(
  a: AutopilotOperationDecision,
  b: AutopilotOperationDecision
): AutopilotOperationDecision {
  return DECISION_RANK[b] > DECISION_RANK[a] ? b : a;
}

export function buildDefaultWorkspacePolicy(workspaceId: string): AutopilotPolicy {
  const now = new Date().toISOString();
  return {
    id: `pol_default_${workspaceId}`,
    workspaceId,
    name: 'Default Workspace Governance Policy',
    description:
      'Allows automatic read-only profiling/validation; requires approval for data cleaning, type casts, and output publication; blocks cross-workspace operations.',
    enabled: true,
    automationLevel: 2,
    allowedOperations: [
      'source_table',
      'profile',
      'validate',
      'normalize_text',
      'calculated_column',
      'conditional_column',
      'rename_columns',
      'date_transform',
      'numeric_transform',
      'aggregate'
    ],
    restrictedOperations: [],
    approvalRequiredOperations: ['dedupe', 'fill_null', 'cast_type', 'filter_rows', 'join', 'union', 'output_table'],
    maxAffectedRows: 500_000,
    maxDatasetRows: 5_000_000,
    maxExecutionSeconds: 300,
    allowSchemaChanges: true,
    allowDestructiveWithoutApproval: false,
    requireRollbackVault: true,
    requirePostVerification: true,
    version: 1,
    createdBy: 'system',
    updatedBy: 'system',
    createdAt: now,
    updatedAt: now
  };
}

export function listPolicies(workspaceId: string): AutopilotPolicy[] {
  const existing = (store.data.autopilotPolicies || []).filter((p) => p.workspaceId === workspaceId);
  if (existing.length === 0) {
    return [buildDefaultWorkspacePolicy(workspaceId)];
  }
  return existing;
}

export function getActivePolicies(workspaceId: string, nowMs = Date.now()): AutopilotPolicy[] {
  const all = listPolicies(workspaceId);
  const active = all.filter((p) => {
    if (!p.enabled) return false;
    if (p.expiresAt) {
      const exp = Date.parse(p.expiresAt);
      if (Number.isFinite(exp) && exp <= nowMs) return false;
    }
    return true;
  });
  return active.length > 0 ? active : [buildDefaultWorkspacePolicy(workspaceId)];
}

export function createPolicy(
  workspaceId: string,
  input: Omit<AutopilotPolicy, 'id' | 'workspaceId' | 'version' | 'createdAt' | 'updatedAt'>,
  actor = 'admin'
): AutopilotPolicy {
  if (!input.name?.trim()) throw new Error('Policy name is required.');
  if (![1, 2, 3, 4].includes(input.automationLevel)) {
    throw new Error('automationLevel must be 1, 2, 3, or 4.');
  }
  const now = new Date().toISOString();
  const policy: AutopilotPolicy = {
    ...input,
    id: newId('pol'),
    workspaceId,
    name: input.name.trim(),
    enabled: input.enabled !== false,
    allowedOperations: Array.isArray(input.allowedOperations) ? input.allowedOperations : [],
    restrictedOperations: Array.isArray(input.restrictedOperations) ? input.restrictedOperations : [],
    approvalRequiredOperations: Array.isArray(input.approvalRequiredOperations) ? input.approvalRequiredOperations : [],
    allowSchemaChanges: input.allowSchemaChanges !== false,
    allowDestructiveWithoutApproval: Boolean(input.allowDestructiveWithoutApproval),
    requireRollbackVault: input.requireRollbackVault !== false,
    requirePostVerification: input.requirePostVerification !== false,
    version: 1,
    createdBy: actor,
    updatedBy: actor,
    createdAt: now,
    updatedAt: now
  };
  if (!Array.isArray(store.data.autopilotPolicies)) store.data.autopilotPolicies = [];
  store.data.autopilotPolicies.unshift(policy);
  store.data.aiAuditLogs.unshift({
    id: newId('audit'),
    workspaceId,
    userEmail: actor,
    source: 'autopilot',
    prompt: `Created policy "${policy.name}" (Level ${policy.automationLevel})`,
    provider: 'policy_engine',
    tokensEstimate: 0,
    latencyMs: 0,
    status: 'ok',
    createdAt: now
  });
  store.save();
  return policy;
}

export function updatePolicy(
  workspaceId: string,
  policyId: string,
  patch: Partial<Omit<AutopilotPolicy, 'id' | 'workspaceId' | 'version' | 'createdAt' | 'updatedAt'>>,
  actor = 'admin'
): AutopilotPolicy | null {
  if (!Array.isArray(store.data.autopilotPolicies)) store.data.autopilotPolicies = [];
  let policy = store.data.autopilotPolicies.find((p) => p.workspaceId === workspaceId && p.id === policyId);
  if (!policy && policyId === `pol_default_${workspaceId}`) {
    policy = buildDefaultWorkspacePolicy(workspaceId);
    store.data.autopilotPolicies.unshift(policy);
  }
  if (!policy) return null;

  if (patch.name !== undefined && patch.name.trim()) policy.name = patch.name.trim();
  if (patch.description !== undefined) policy.description = patch.description;
  if (patch.enabled !== undefined) policy.enabled = Boolean(patch.enabled);
  if (patch.automationLevel !== undefined && [1, 2, 3, 4].includes(patch.automationLevel)) {
    policy.automationLevel = patch.automationLevel;
  }
  if (patch.allowedOperations !== undefined) policy.allowedOperations = patch.allowedOperations;
  if (patch.restrictedOperations !== undefined) policy.restrictedOperations = patch.restrictedOperations;
  if (patch.approvalRequiredOperations !== undefined) policy.approvalRequiredOperations = patch.approvalRequiredOperations;
  if (patch.maxAffectedRows !== undefined) policy.maxAffectedRows = patch.maxAffectedRows;
  if (patch.maxDatasetRows !== undefined) policy.maxDatasetRows = patch.maxDatasetRows;
  if (patch.maxExecutionSeconds !== undefined) policy.maxExecutionSeconds = patch.maxExecutionSeconds;
  if (patch.allowSchemaChanges !== undefined) policy.allowSchemaChanges = Boolean(patch.allowSchemaChanges);
  if (patch.allowDestructiveWithoutApproval !== undefined) {
    policy.allowDestructiveWithoutApproval = Boolean(patch.allowDestructiveWithoutApproval);
  }
  if (patch.requireRollbackVault !== undefined) policy.requireRollbackVault = Boolean(patch.requireRollbackVault);
  if (patch.requirePostVerification !== undefined) policy.requirePostVerification = Boolean(patch.requirePostVerification);
  if (patch.expiresAt !== undefined) policy.expiresAt = patch.expiresAt;

  policy.version += 1;
  policy.updatedBy = actor;
  policy.updatedAt = new Date().toISOString();

  store.data.aiAuditLogs.unshift({
    id: newId('audit'),
    workspaceId,
    userEmail: actor,
    source: 'autopilot',
    prompt: `Updated policy "${policy.name}" to v${policy.version} (Level ${policy.automationLevel}, enabled=${policy.enabled})`,
    provider: 'policy_engine',
    tokensEstimate: 0,
    latencyMs: 0,
    status: 'ok',
    createdAt: policy.updatedAt
  });
  store.save();
  return policy;
}

export interface PolicyEvaluationContext {
  workspaceId: string;
  operation: PipelineNodeType;
  requestedLevel: AutopilotAutomationLevel;
  estimatedRows?: number;
  datasetRows?: number;
  destructive?: boolean;
  schemaChanging?: boolean;
  crossWorkspace?: boolean;
  nowMs?: number;
}

/**
 * Deterministically evaluate an operation against all active workspace policies
 * and the requested automation level. Conflicting policies resolve using
 * safest-wins precedence: prohibited > explicit_approval > approval_required > automatic.
 */
export function evaluateOperationPolicy(ctx: PolicyEvaluationContext): AutopilotPolicyEvaluation {
  const reasons: string[] = [];
  const matchedPolicyIds: string[] = [];

  if (ctx.crossWorkspace) {
    return {
      operation: ctx.operation,
      decision: 'prohibited',
      allowed: false,
      requiresApproval: false,
      matchedPolicyIds: ['system_workspace_isolation'],
      reasons: ['Cross-workspace operations are strictly prohibited by workspace isolation policy.']
    };
  }

  const isReadOnly = READ_ONLY_OPS.has(ctx.operation);
  const isDestructive = Boolean(ctx.destructive) || DESTRUCTIVE_OPS.has(ctx.operation);
  const isSchemaChanging = Boolean(ctx.schemaChanging) || SCHEMA_CHANGING_OPS.has(ctx.operation);
  const policies = getActivePolicies(ctx.workspaceId, ctx.nowMs);

  // Determine effective automation level capped by the strictest active policy
  const maxPolicyLevel = Math.min(...policies.map((p) => p.automationLevel)) as AutopilotAutomationLevel;
  const effectiveLevel = Math.min(ctx.requestedLevel, maxPolicyLevel) as AutopilotAutomationLevel;

  let decision: AutopilotOperationDecision = 'automatic';

  // Baseline level rules
  if (effectiveLevel === 1) {
    if (!isReadOnly) {
      decision = stricterDecision(decision, 'prohibited');
      reasons.push(`Level 1 (Assisted Analysis) blocks automatic execution of data-changing operation "${ctx.operation}".`);
    }
  } else if (effectiveLevel === 2) {
    if (isDestructive || ctx.operation === 'output_table' || ctx.operation === 'join') {
      decision = stricterDecision(decision, 'explicit_approval');
      reasons.push(`Level 2 (Supervised Automation) requires explicit approval for "${ctx.operation}".`);
    } else if (!isReadOnly) {
      decision = stricterDecision(decision, 'approval_required');
      reasons.push(`Level 2 requires plan approval before executing "${ctx.operation}".`);
    }
  } else if (effectiveLevel === 3) {
    if (isDestructive) {
      decision = stricterDecision(decision, 'explicit_approval');
      reasons.push(`Level 3 (Controlled Automation) still requires explicit approval for destructive operation "${ctx.operation}".`);
    }
  } else if (effectiveLevel === 4) {
    // Level 4 remains governed by all active server-side policies below
    if (isDestructive && policies.some((p) => !p.allowDestructiveWithoutApproval)) {
      decision = stricterDecision(decision, 'explicit_approval');
      reasons.push(`Level 4 policy requires explicit approval for destructive operation "${ctx.operation}".`);
    }
  }

  // Evaluate every active policy with safest-wins conflict resolution
  for (const pol of policies) {
    matchedPolicyIds.push(pol.id);

    if (pol.restrictedOperations.includes(ctx.operation)) {
      decision = stricterDecision(decision, 'prohibited');
      reasons.push(`Policy "${pol.name}" restricts operation "${ctx.operation}".`);
    }

    if (pol.approvalRequiredOperations.includes(ctx.operation)) {
      decision = stricterDecision(decision, isDestructive ? 'explicit_approval' : 'approval_required');
      reasons.push(`Policy "${pol.name}" requires approval for "${ctx.operation}".`);
    }

    if (
      !isReadOnly &&
      pol.allowedOperations.length > 0 &&
      !pol.allowedOperations.includes(ctx.operation) &&
      !pol.approvalRequiredOperations.includes(ctx.operation) &&
      !pol.restrictedOperations.includes(ctx.operation)
    ) {
      decision = stricterDecision(decision, 'approval_required');
      reasons.push(`Operation "${ctx.operation}" is not in "${pol.name}" automatic allowlist; approval required.`);
    }

    if (isSchemaChanging && !pol.allowSchemaChanges) {
      decision = stricterDecision(decision, 'prohibited');
      reasons.push(`Policy "${pol.name}" prohibits schema-changing operations ("${ctx.operation}").`);
    }

    if (
      typeof pol.maxAffectedRows === 'number' &&
      pol.maxAffectedRows > 0 &&
      typeof ctx.estimatedRows === 'number' &&
      ctx.estimatedRows > pol.maxAffectedRows &&
      !isReadOnly
    ) {
      decision = stricterDecision(decision, 'explicit_approval');
      reasons.push(
        `Estimated affected rows (${ctx.estimatedRows.toLocaleString()}) exceed "${pol.name}" limit (${pol.maxAffectedRows.toLocaleString()}); explicit approval required.`
      );
    }

    if (
      typeof pol.maxDatasetRows === 'number' &&
      pol.maxDatasetRows > 0 &&
      typeof ctx.datasetRows === 'number' &&
      ctx.datasetRows > pol.maxDatasetRows
    ) {
      decision = stricterDecision(decision, 'prohibited');
      reasons.push(
        `Dataset size (${ctx.datasetRows.toLocaleString()} rows) exceeds "${pol.name}" maximum (${pol.maxDatasetRows.toLocaleString()} rows).`
      );
    }
  }

  return {
    operation: ctx.operation,
    decision,
    allowed: decision !== 'prohibited',
    requiresApproval: decision === 'approval_required' || decision === 'explicit_approval',
    matchedPolicyIds,
    reasons: reasons.length > 0 ? Array.from(new Set(reasons)) : [`Allowed automatically under Level ${effectiveLevel} policy.`]
  };
}
