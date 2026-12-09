import crypto from 'node:crypto';
import type {
  AutopilotApproval,
  AutopilotAutomationLevel,
  AutopilotDatasetInspection,
  AutopilotExecution,
  AutopilotExecutionStep,
  AutopilotPlan,
  AutopilotPlanFingerprint,
  AutopilotPlanStep,
  AutopilotPlanVersion,
  AutopilotRiskAssessment,
  AutopilotStalenessReport,
  AutopilotVerificationCheck,
  AutopilotVerificationReport,
  PipelineEdge,
  PipelineNode,
  PipelineNodeType
} from '@wondertech/shared';
import { listTables, quoteIdent, runRawSql } from './duckdb.js';
import { runWorkspaceHealthAudit } from './dataPrepEngine.js';
import { runTableDeepProfile } from './profilingEngine.js';
import { listValidationRules } from './validationEngine.js';
import { computeTableFingerprint } from './sourceVault.js';
import {
  cancelPipelineRun,
  createPipeline,
  executePipeline,
  listDatasetLineage,
  PIPELINE_NODE_REGISTRY,
  validatePipelineGraph
} from './pipelineEngine.js';
import { evaluateOperationPolicy, getActivePolicies } from './autopilotPolicyEngine.js';
import { analyzeWorkspaceRelationships } from './relationshipEngine.js';
import { analyzeColumnStandardization } from './standardizationEngine.js';
import { newId, store } from './store.js';

// ============================================================================
// WonderTech BI — Phase 4: Intelligent Governed Autopilot Engine
// ============================================================================

const activePlanLocks = new Set<string>();

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function computeValidationRulesSignature(workspaceId: string, tables: string[]): string {
  const tSet = new Set(tables);
  const rules = listValidationRules(workspaceId)
    .filter((r) => tSet.has(r.tableName))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => `${r.id}:${r.updatedAt}:${r.enabled}:${r.severity}:${r.ruleType}:${JSON.stringify(r.config)}`);
  return sha256Text(rules.join('|'));
}

function computeSemanticSignature(workspaceId: string): string {
  const measures = (store.data.measures || [])
    .filter((m) => m.workspaceId === workspaceId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((m) => `${m.id}:${m.name}:${m.expression}`);
  const rels = (store.data.relationships || [])
    .filter((r) => r.workspaceId === workspaceId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => `${r.id}:${r.fromTable}.${r.fromColumn}=${r.toTable}.${r.toColumn}`);
  return sha256Text([...measures, ...rels].join('|'));
}

async function capturePlanFingerprint(
  workspaceId: string,
  tables: string[],
  pipelineVersion?: number
): Promise<AutopilotPlanFingerprint> {
  const datasets: AutopilotPlanFingerprint['datasets'] = [];
  for (const t of Array.from(new Set(tables))) {
    const fp = await computeTableFingerprint(workspaceId, t);
    if (fp.exists) {
      datasets.push({
        tableName: t,
        checksum: fp.checksum,
        rowCount: fp.rowCount,
        schemaSignature: fp.columns.map((c) => `${c.name}:${c.type}`).join(',')
      });
    }
  }
  return {
    capturedAt: new Date().toISOString(),
    datasets,
    validationRulesSignature: computeValidationRulesSignature(workspaceId, tables),
    semanticMetricsSignature: computeSemanticSignature(workspaceId),
    pipelineVersion
  };
}

// ----------------------------------------------------------------------------
// Stage 1: Objective Understanding & Clarification Gate
// ----------------------------------------------------------------------------

interface ParsedObjective {
  domain: string;
  wantsDedupe: boolean;
  wantsMissingTreatment: boolean;
  wantsTextClean: boolean;
  wantsAggregation: boolean;
  wantsJoin: boolean;
  wantsValidation: boolean;
  ambiguous: boolean;
  clarificationQuestions: string[];
}

function parseObjectiveIntent(objective: string, availableTables: string[], requestedTables: string[]): ParsedObjective {
  const q = (objective || '').trim();
  const lower = q.toLowerCase();
  const clarificationQuestions: string[] = [];

  if (availableTables.length === 0) {
    clarificationQuestions.push('This workspace has no datasets yet. Upload or connect at least one table before running Autopilot.');
    return {
      domain: 'uninitialized',
      wantsDedupe: false,
      wantsMissingTreatment: false,
      wantsTextClean: false,
      wantsAggregation: false,
      wantsJoin: false,
      wantsValidation: false,
      ambiguous: true,
      clarificationQuestions
    };
  }

  if (q.length < 6 || /^(help|do something|analyze|fix|run|test)$/i.test(q)) {
    clarificationQuestions.push(
      'Please specify your analytical goal (for example: "Clean duplicate transactions and fill missing amounts", "Prepare customer table for regression", or "Compare monthly revenue by region").'
    );
    if (requestedTables.length === 0 && availableTables.length > 1) {
      clarificationQuestions.push(
        `Which dataset(s) should Autopilot target? Available: ${availableTables.slice(0, 6).join(', ')}.`
      );
    }
    return {
      domain: 'ambiguous',
      wantsDedupe: false,
      wantsMissingTreatment: false,
      wantsTextClean: false,
      wantsAggregation: false,
      wantsJoin: false,
      wantsValidation: false,
      ambiguous: true,
      clarificationQuestions
    };
  }

  let domain = 'data_preparation';
  if (/(revenue|sales|margin|profit|monthly|region|performance|kpi)/i.test(lower)) domain = 'business_performance';
  else if (/(duplicate|fraud|suspicious|anomal|audit|quality)/i.test(lower)) domain = 'quality_audit';
  else if (/(churn|retention|cohort|customer)/i.test(lower)) domain = 'customer_analytics';
  else if (/(survey|regression|statistic|correlat|model)/i.test(lower)) domain = 'statistical_prep';

  return {
    domain,
    wantsDedupe: /(clean|dedup|duplicate|prepare|audit|suspicious|quality)/i.test(lower),
    wantsMissingTreatment: /(clean|missing|null|impute|prepare|regression|survey)/i.test(lower),
    wantsTextClean: /(clean|normaliz|trim|standardiz|prepare|customer)/i.test(lower),
    wantsAggregation: /(monthly|compare|by region|summary|aggregate|total|performance|revenue)/i.test(lower),
    wantsJoin: /(join|merge|combine|enrich|across tables)/i.test(lower),
    wantsValidation: true,
    ambiguous: false,
    clarificationQuestions: []
  };
}

// ----------------------------------------------------------------------------
// Plan <-> Phase 3 DAG Conversion & Policy Risk Assessment
// ----------------------------------------------------------------------------

export function planStepsToPipelineGraph(steps: AutopilotPlanStep[]): { nodes: PipelineNode[]; edges: PipelineEdge[] } {
  const enabledSteps = steps.filter((s) => s.enabled);
  const nodes: PipelineNode[] = enabledSteps.map((s, idx) => ({
    id: s.id,
    type: s.nodeType,
    label: s.label,
    description: s.description,
    config: s.config,
    destructive: s.destructive,
    position: { x: 40 + (idx % 4) * 230, y: 60 + Math.floor(idx / 4) * 130 }
  }));

  const enabledIds = new Set(enabledSteps.map((s) => s.id));
  const edges: PipelineEdge[] = [];
  for (const s of enabledSteps) {
    const deps = (s.dependsOn || []).filter((d) => enabledIds.has(d));
    deps.forEach((depId, idx) => {
      const targetPort = s.nodeType === 'join' ? (idx === 0 ? 'left' : 'right') : 'in';
      edges.push({
        id: `e_${depId}_${s.id}`,
        source: depId,
        target: s.id,
        targetPort
      });
    });
  }

  return { nodes, edges };
}

function evaluatePlanPoliciesAndRisk(
  workspaceId: string,
  steps: AutopilotPlanStep[],
  automationLevel: AutopilotAutomationLevel,
  maxDatasetRows: number
): { steps: AutopilotPlanStep[]; riskAssessment: AutopilotRiskAssessment } {
  let destructiveStepCount = 0;
  let schemaChangingStepCount = 0;
  let requiresApproval = false;
  let blockedByPolicy = false;
  const riskFactors: string[] = [];

  const evaluatedSteps = steps.map((step) => {
    if (!step.enabled) return step;
    const polEval = evaluateOperationPolicy({
      workspaceId,
      operation: step.nodeType,
      requestedLevel: automationLevel,
      estimatedRows: maxDatasetRows,
      datasetRows: maxDatasetRows,
      destructive: step.destructive,
      schemaChanging: step.schemaChanging
    });

    if (step.destructive) destructiveStepCount++;
    if (step.schemaChanging) schemaChangingStepCount++;
    if (polEval.requiresApproval) requiresApproval = true;
    if (!polEval.allowed) {
      blockedByPolicy = true;
      riskFactors.push(`Blocked by policy: ${step.label} (${polEval.reasons[0] || 'restricted'})`);
    } else if (polEval.requiresApproval) {
      riskFactors.push(`Approval required: ${step.label} (${polEval.reasons[0] || 'policy gate'})`);
    }

    return { ...step, policyEvaluation: polEval };
  });

  const overallRisk: AutopilotRiskAssessment['overallRisk'] = blockedByPolicy
    ? 'critical'
    : destructiveStepCount >= 2 || maxDatasetRows > 500_000
    ? 'high'
    : destructiveStepCount >= 1 || schemaChangingStepCount >= 2
    ? 'medium'
    : 'low';

  return {
    steps: evaluatedSteps,
    riskAssessment: {
      overallRisk,
      destructiveStepCount,
      schemaChangingStepCount,
      estimatedRowsAffected: maxDatasetRows,
      requiresApproval,
      blockedByPolicy,
      riskFactors: Array.from(new Set(riskFactors))
    }
  };
}

// ----------------------------------------------------------------------------
// Stage 2 & 3: Real Dataset Inspection & Structured Plan Generation
// ----------------------------------------------------------------------------

export async function analyzeAndCreateAutopilotPlan(
  workspaceId: string,
  input: {
    objective: string;
    datasets?: string[];
    automationLevel?: AutopilotAutomationLevel;
    outputTable?: string;
    user?: string;
  }
): Promise<AutopilotPlan> {
  const availableTables = await listTables(workspaceId);
  const requestedTables = (input.datasets || []).filter((t) => availableTables.includes(t));
  const automationLevel: AutopilotAutomationLevel =
    input.automationLevel && [1, 2, 3, 4].includes(input.automationLevel) ? input.automationLevel : 2;

  const parsed = parseObjectiveIntent(input.objective, availableTables, requestedTables);

  // Select target datasets (explicitly requested, or matched by name in objective, or primary table)
  let targetDatasets = requestedTables;
  if (targetDatasets.length === 0 && availableTables.length > 0) {
    const lowerObj = (input.objective || '').toLowerCase();
    const mentioned = availableTables.filter((t) => lowerObj.includes(t.toLowerCase()));
    targetDatasets = mentioned.length > 0 ? mentioned : [availableTables[0]];
  }

  const now = new Date().toISOString();

  // If clarification is required, return a draft plan with questions and zero mutation steps
  if (parsed.ambiguous) {
    const emptyFp = await capturePlanFingerprint(workspaceId, targetDatasets);
    const plan: AutopilotPlan = {
      id: newId('aplan'),
      workspaceId,
      version: 1,
      objective: (input.objective || '').trim(),
      domain: parsed.domain,
      automationLevel,
      status: 'draft',
      clarificationNeeded: true,
      clarificationQuestions: parsed.clarificationQuestions,
      targetDatasets,
      inspections: [],
      steps: [],
      deliverables: [],
      fingerprint: emptyFp,
      riskAssessment: {
        overallRisk: 'low',
        destructiveStepCount: 0,
        schemaChangingStepCount: 0,
        estimatedRowsAffected: 0,
        requiresApproval: false,
        blockedByPolicy: false,
        riskFactors: ['Clarification needed before generating executable plan.']
      },
      providerUsed: 'deterministic_planner_v4',
      createdBy: input.user,
      createdAt: now,
      updatedAt: now
    };
    if (!Array.isArray(store.data.autopilotPlans)) store.data.autopilotPlans = [];
    store.data.autopilotPlans.unshift(plan);
    store.save();
    return plan;
  }

  // Stage 2: Inspect real datasets via profilingEngine + dataPrepEngine + validationEngine
  const inspections: AutopilotDatasetInspection[] = [];
  let maxRows = 0;

  for (const tableName of targetDatasets) {
    const [prof, audit] = await Promise.all([
      runTableDeepProfile(workspaceId, tableName, { mode: 'auto' }),
      runWorkspaceHealthAudit(workspaceId, tableName)
    ]);
    const rules = listValidationRules(workspaceId, tableName).filter((r) => r.enabled);
    maxRows = Math.max(maxRows, prof.totalRows);

    inspections.push({
      tableName,
      rowCount: prof.totalRows,
      columnCount: prof.columnCount,
      profileMode: prof.mode,
      completenessPct: prof.completenessPct,
      duplicateRowCount: prof.duplicateRowCount,
      piiColumnCount: prof.piiColumns.length,
      auditScore: audit.overallScore,
      findingCount: audit.totalFindings,
      activeValidationRules: rules.length,
      columns: prof.columns.map((c) => ({
        name: c.name,
        type: c.type,
        nullPercent: c.nullPercent,
        distinctCount: c.distinctCount
      }))
    });
  }

  // Stage 2b: Multi-table relationship intelligence & categorical semantic standardization scan
  const relationshipSummaryNotes: string[] = [];
  const standardizationFindings: { column: string; suggestionCount: number; affectedRows: number; dictionaryName?: string }[] = [];
  if (availableTables.length > 1) {
    try {
      const relReport = await analyzeWorkspaceRelationships(workspaceId);
      const c = relReport.summary;
      if (relReport.relationships.length > 0) {
        relationshipSummaryNotes.push(
          `Detected ${relReport.relationships.length} relationship(s): ${c.oneToOne} 1:1, ${c.oneToMany} 1:N, ${c.manyToOne} N:1, ${c.manyToMany} N:M` +
            (c.composite > 0 ? `, ${c.composite} composite` : '') +
            (c.bridgeTables.length > 0 ? `, ${c.bridgeTables.length} bridge table(s)` : '')
        );
      }
      if (c.manyToMany > 0) {
        relationshipSummaryNotes.push(`Warning: ${c.manyToMany} many-to-many relationship(s) flagged inactive to prevent join fan-out.`);
      }
    } catch {
      // non-fatal during plan generation
    }
  }
  const primary = inspections[0];
  const candidateCatCols = primary.columns
    .filter((c) => /(VARCHAR|TEXT|STRING)/i.test(c.type) && c.distinctCount >= 2 && c.distinctCount <= 60 && !/(_id$|^id$|email|phone|date|timestamp)/i.test(c.name))
    .slice(0, 6);
  for (const col of candidateCatCols) {
    try {
      const stdRep = await analyzeColumnStandardization(workspaceId, primary.tableName, col.name);
      if (stdRep.suggestions.length > 0) {
        standardizationFindings.push({
          column: col.name,
          suggestionCount: stdRep.suggestions.length,
          affectedRows: stdRep.suggestions.reduce((acc, s) => acc + s.frequency, 0),
          dictionaryName: stdRep.detectedDictionaryId
        });
      }
    } catch {
      // non-fatal
    }
  }

  // Stage 3: Build ordered, DAG-compatible execution plan grounded in actual inspection findings
  const rawSteps: AutopilotPlanStep[] = [];
  let order = 1;

  const pushStep = (step: Omit<AutopilotPlanStep, 'order'>): string => {
    rawSteps.push({ ...step, order: order++ });
    return step.id;
  };

  let prevId = pushStep({
    id: 'step_source',
    nodeType: 'source_table',
    engine: 'pipelineEngine',
    label: `Load Source: ${primary.tableName}`,
    description: `Reads immutable workspace dataset "${primary.tableName}" (${primary.rowCount.toLocaleString()} rows, ${primary.columnCount} columns).`,
    dependsOn: [],
    inputDatasets: [primary.tableName],
    config: { tableName: primary.tableName },
    enabled: true,
    riskLevel: 'low',
    destructive: false,
    schemaChanging: false,
    expectedRowImpact: `${primary.rowCount.toLocaleString()} rows read`
  });

  prevId = pushStep({
    id: 'step_profile',
    nodeType: 'profile',
    engine: 'profilingEngine',
    label: 'Inspect Baseline Profile',
    description: `Captures ${primary.profileMode} column distributions and completeness (${primary.completenessPct}%).`,
    dependsOn: [prevId],
    inputDatasets: [primary.tableName],
    config: {},
    enabled: true,
    riskLevel: 'low',
    destructive: false,
    schemaChanging: false,
    expectedRowImpact: '0 rows changed (read-only)'
  });

  // Dedupe step if duplicates exist AND intent supports cleaning/dedupe
  if (primary.duplicateRowCount > 0 && parsed.wantsDedupe) {
    prevId = pushStep({
      id: 'step_dedupe',
      nodeType: 'dedupe',
      engine: 'pipelineEngine',
      label: `Remove ${primary.duplicateRowCount} Duplicate Row(s)`,
      description: `Detected ${primary.duplicateRowCount} exact duplicate row(s) in "${primary.tableName}".`,
      dependsOn: [prevId],
      inputDatasets: [primary.tableName],
      config: { keys: [] },
      enabled: true,
      riskLevel: 'high',
      destructive: true,
      schemaChanging: false,
      expectedRowImpact: `-${primary.duplicateRowCount.toLocaleString()} duplicate row(s)`
    });
  }

  // Normalize text step for string columns when text cleaning requested or standardization issues detected
  if (parsed.wantsTextClean || standardizationFindings.length > 0) {
    const topStd = standardizationFindings.sort((a, b) => b.affectedRows - a.affectedRows)[0];
    const strCol = topStd
      ? primary.columns.find((c) => c.name === topStd.column)
      : primary.columns.find((c) => /(VARCHAR|TEXT|STRING)/i.test(c.type) && !/id$/i.test(c.name));
    if (strCol) {
      prevId = pushStep({
        id: 'step_normalize_text',
        nodeType: 'normalize_text',
        engine: 'pipelineEngine',
        label: topStd ? `Normalize & Standardize "${strCol.name}"` : `Trim & Normalize "${strCol.name}"`,
        description: topStd
          ? `Detected ${topStd.suggestionCount} semantic value variant(s) affecting ${topStd.affectedRows.toLocaleString()} row(s) in "${strCol.name}"${topStd.dictionaryName ? ` (dictionary: ${topStd.dictionaryName})` : ''}. Trims and normalizes text.`
          : `Removes leading/trailing whitespace on text column "${strCol.name}".`,
        dependsOn: [prevId],
        inputDatasets: [primary.tableName],
        config: { column: strCol.name, mode: 'trim' },
        enabled: true,
        riskLevel: 'low',
        destructive: false,
        schemaChanging: false,
        expectedRowImpact: topStd ? `Standardizes up to ${topStd.affectedRows.toLocaleString()} row(s)` : '0 rows removed (in-place text normalization)'
      });
    }
  }

  // Missing-value imputation step if numeric column has NULLs
  if (parsed.wantsMissingTreatment) {
    const nullNumCol = primary.columns.find(
      (c) => /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC)/i.test(c.type) && c.nullPercent > 0
    );
    if (nullNumCol) {
      prevId = pushStep({
        id: 'step_fill_null',
        nodeType: 'fill_null',
        engine: 'pipelineEngine',
        label: `Impute Missing "${nullNumCol.name}" (Median)`,
        description: `Column "${nullNumCol.name}" has ${nullNumCol.nullPercent}% NULL values; imputes using deterministic median.`,
        dependsOn: [prevId],
        inputDatasets: [primary.tableName],
        config: { column: nullNumCol.name, strategy: 'median' },
        enabled: true,
        riskLevel: 'medium',
        destructive: false,
        schemaChanging: false,
        expectedRowImpact: `Fills ~${nullNumCol.nullPercent}% NULL cells`
      });
    }
  }

  // Optional aggregation step when business performance / summary requested
  if (parsed.wantsAggregation && !parsed.wantsDedupe) {
    const dimCol = primary.columns.find((c) => /(VARCHAR|TEXT|STRING)/i.test(c.type) && c.distinctCount > 1 && c.distinctCount <= 50);
    const numCol = primary.columns.find((c) => /(DOUBLE|FLOAT|DECIMAL|NUMERIC|INT|BIGINT)/i.test(c.type) && !/^id$|_id$/i.test(c.name));
    if (dimCol && numCol) {
      prevId = pushStep({
        id: 'step_aggregate',
        nodeType: 'aggregate',
        engine: 'pipelineEngine',
        label: `Aggregate ${numCol.name} by ${dimCol.name}`,
        description: `Computes deterministic SUM(${numCol.name}) grouped by ${dimCol.name}.`,
        dependsOn: [prevId],
        inputDatasets: [primary.tableName],
        config: {
          groupBy: [dimCol.name],
          aggregations: [{ column: numCol.name, fn: 'SUM', alias: `total_${numCol.name}` }]
        },
        enabled: true,
        riskLevel: 'low',
        destructive: false,
        schemaChanging: true,
        expectedRowImpact: `Groups into ~${dimCol.distinctCount} summary row(s)`
      });
    }
  }

  // Validation gate step
  prevId = pushStep({
    id: 'step_validate',
    nodeType: 'validate',
    engine: 'validationEngine',
    label: `Run Validation Gate (${primary.activeValidationRules} rule(s))`,
    description: `Evaluates active workspace validation rules before publishing final output.`,
    dependsOn: [prevId],
    inputDatasets: [primary.tableName],
    config: { tableName: primary.tableName },
    enabled: true,
    riskLevel: 'low',
    destructive: false,
    schemaChanging: false,
    expectedRowImpact: '0 rows changed (quality gate)'
  });

  // Output dataset publication step (skipped for Level 1 read-only assisted analysis)
  const outTable = (input.outputTable || `${primary.tableName}_autopilot_out`)
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);

  if (automationLevel > 1) {
    pushStep({
      id: 'step_output',
      nodeType: 'output_table',
      engine: 'pipelineEngine',
      label: `Publish Output: ${outTable}`,
      description: `Atomically materializes verified dataset "${outTable}" with full SourceVault lineage.`,
      dependsOn: [prevId],
      inputDatasets: [primary.tableName],
      outputDataset: outTable,
      config: { tableName: outTable },
      enabled: true,
      riskLevel: 'medium',
      destructive: false,
      schemaChanging: false,
      expectedRowImpact: `Publishes "${outTable}" (source remains immutable)`
    });
  }

  const evaluated = evaluatePlanPoliciesAndRisk(workspaceId, rawSteps, automationLevel, maxRows);
  const fingerprint = await capturePlanFingerprint(workspaceId, targetDatasets);

  const status: AutopilotPlan['status'] = evaluated.riskAssessment.blockedByPolicy
    ? 'draft'
    : evaluated.riskAssessment.requiresApproval
    ? 'awaiting_approval'
    : 'approved';

  const plan: AutopilotPlan = {
    id: newId('aplan'),
    workspaceId,
    version: 1,
    objective: input.objective.trim(),
    domain: parsed.domain,
    automationLevel,
    status,
    targetDatasets,
    inspections,
    steps: evaluated.steps,
    deliverables: [
      ...(automationLevel > 1
        ? [`Prepared dataset "${outTable}"`, 'Post-execution deterministic verification report', 'SourceVault lineage record']
        : ['Dataset inspection & quality recommendations (read-only)']),
      ...relationshipSummaryNotes,
      ...standardizationFindings.map(
        (f) => `Standardization opportunity on "${f.column}": ${f.suggestionCount} variant(s) across ${f.affectedRows.toLocaleString()} row(s)`
      )
    ],
    fingerprint,
    riskAssessment: evaluated.riskAssessment,
    providerUsed: 'deterministic_planner_v4',
    createdBy: input.user,
    createdAt: now,
    updatedAt: now
  };

  if (!Array.isArray(store.data.autopilotPlans)) store.data.autopilotPlans = [];
  if (!Array.isArray(store.data.autopilotPlanVersions)) store.data.autopilotPlanVersions = [];
  store.data.autopilotPlans.unshift(plan);
  store.data.autopilotPlanVersions.unshift({
    id: newId('apver'),
    planId: plan.id,
    workspaceId,
    version: 1,
    objective: plan.objective,
    automationLevel: plan.automationLevel,
    steps: structuredClone(plan.steps),
    fingerprint: structuredClone(plan.fingerprint),
    riskAssessment: structuredClone(plan.riskAssessment),
    savedBy: input.user,
    savedAt: now,
    changeNote: 'Initial Autopilot plan'
  });
  store.save();
  return plan;
}

// ----------------------------------------------------------------------------
// Plan Retrieval, Editing, Validation & Immutable Versioning
// ----------------------------------------------------------------------------

export function listAutopilotPlans(workspaceId: string): AutopilotPlan[] {
  return (store.data.autopilotPlans || []).filter((p) => p.workspaceId === workspaceId);
}

export function getAutopilotPlan(workspaceId: string, planId: string): AutopilotPlan | undefined {
  return (store.data.autopilotPlans || []).find((p) => p.workspaceId === workspaceId && p.id === planId);
}

export function listAutopilotPlanVersions(workspaceId: string, planId: string): AutopilotPlanVersion[] {
  return (store.data.autopilotPlanVersions || [])
    .filter((v) => v.workspaceId === workspaceId && v.planId === planId)
    .sort((a, b) => b.version - a.version);
}

export function validateAutopilotPlanSteps(steps: AutopilotPlanStep[]) {
  const unsupported = steps.filter((s) => !PIPELINE_NODE_REGISTRY[s.nodeType]);
  if (unsupported.length > 0) {
    return {
      valid: false,
      topologicalOrder: [],
      unreachableNodeIds: [],
      inferredSchemas: {},
      issues: unsupported.map((s) => ({
        severity: 'error' as const,
        nodeId: s.id,
        code: 'UNSUPPORTED_OPERATION',
        message: `Unsupported operation "${String(s.nodeType)}" in step "${s.label}".`
      }))
    };
  }
  const { nodes, edges } = planStepsToPipelineGraph(steps);
  return validatePipelineGraph(nodes, edges);
}

export async function updateAutopilotPlan(
  workspaceId: string,
  planId: string,
  patch: {
    objective?: string;
    automationLevel?: AutopilotAutomationLevel;
    steps?: AutopilotPlanStep[];
    refreshFingerprint?: boolean;
    changeNote?: string;
    user?: string;
  }
): Promise<{ plan: AutopilotPlan; validation: ReturnType<typeof validatePipelineGraph> }> {
  const plan = getAutopilotPlan(workspaceId, planId);
  if (!plan) throw new Error('Autopilot plan not found.');

  const nextSteps = patch.steps !== undefined ? patch.steps : plan.steps;
  const validation = validateAutopilotPlanSteps(nextSteps);
  if (!validation.valid) {
    throw new Error(
      `Plan DAG validation failed: ${validation.issues
        .filter((i) => i.severity === 'error')
        .map((i) => i.message)
        .join('; ')}`
    );
  }

  const nextLevel = patch.automationLevel ?? plan.automationLevel;
  const maxRows = Math.max(0, ...plan.inspections.map((i) => i.rowCount));
  const evaluated = evaluatePlanPoliciesAndRisk(workspaceId, nextSteps, nextLevel, maxRows);

  if (patch.objective !== undefined && patch.objective.trim()) plan.objective = patch.objective.trim();
  plan.automationLevel = nextLevel;
  plan.steps = evaluated.steps;
  plan.riskAssessment = evaluated.riskAssessment;
  if (patch.refreshFingerprint) {
    plan.fingerprint = await capturePlanFingerprint(workspaceId, plan.targetDatasets);
  }
  plan.version += 1;
  plan.updatedAt = new Date().toISOString();
  // Editing a plan invalidates prior approval so changes cannot bypass review
  plan.approvedBy = undefined;
  plan.approvedAt = undefined;
  plan.status = evaluated.riskAssessment.blockedByPolicy
    ? 'draft'
    : evaluated.riskAssessment.requiresApproval
    ? 'awaiting_approval'
    : 'approved';

  if (!Array.isArray(store.data.autopilotPlanVersions)) store.data.autopilotPlanVersions = [];
  store.data.autopilotPlanVersions.unshift({
    id: newId('apver'),
    planId: plan.id,
    workspaceId,
    version: plan.version,
    objective: plan.objective,
    automationLevel: plan.automationLevel,
    steps: structuredClone(plan.steps),
    fingerprint: structuredClone(plan.fingerprint),
    riskAssessment: structuredClone(plan.riskAssessment),
    savedBy: patch.user,
    savedAt: plan.updatedAt,
    changeNote: patch.changeNote || `Updated plan to v${plan.version}`
  });
  store.save();

  return { plan, validation };
}

// ----------------------------------------------------------------------------
// Approval & Rejection Workflow
// ----------------------------------------------------------------------------

export function approveAutopilotPlan(
  workspaceId: string,
  planId: string,
  decidedBy: string,
  comment?: string
): { plan: AutopilotPlan; approval: AutopilotApproval } {
  const plan = getAutopilotPlan(workspaceId, planId);
  if (!plan) throw new Error('Autopilot plan not found.');
  if (plan.status === 'stale') {
    throw new Error('Cannot approve a stale plan. Revalidate and refresh dataset fingerprints first.');
  }
  if (plan.riskAssessment.blockedByPolicy) {
    throw new Error(
      `Cannot approve plan because one or more operations are prohibited by workspace policy: ${plan.riskAssessment.riskFactors.join('; ')}`
    );
  }

  const now = new Date().toISOString();
  plan.status = 'approved';
  plan.approvedBy = decidedBy;
  plan.approvedAt = now;
  plan.rejectedReason = undefined;
  plan.updatedAt = now;

  const approval: AutopilotApproval = {
    id: newId('appr'),
    workspaceId,
    planId: plan.id,
    planVersion: plan.version,
    decision: 'approved',
    decidedBy,
    comment,
    decidedAt: now
  };
  if (!Array.isArray(store.data.autopilotApprovals)) store.data.autopilotApprovals = [];
  store.data.autopilotApprovals.unshift(approval);
  store.data.aiAuditLogs.unshift({
    id: newId('audit'),
    workspaceId,
    userEmail: decidedBy,
    source: 'autopilot',
    prompt: `Approved plan ${plan.id} v${plan.version}${comment ? ` — ${comment}` : ''}`,
    provider: 'autopilot_engine',
    tokensEstimate: 0,
    latencyMs: 0,
    status: 'ok',
    createdAt: now
  });
  store.save();
  return { plan, approval };
}

export function rejectAutopilotPlan(
  workspaceId: string,
  planId: string,
  decidedBy: string,
  reason?: string
): { plan: AutopilotPlan; approval: AutopilotApproval } {
  const plan = getAutopilotPlan(workspaceId, planId);
  if (!plan) throw new Error('Autopilot plan not found.');

  const now = new Date().toISOString();
  plan.status = 'rejected';
  plan.rejectedReason = reason || 'Rejected by reviewer.';
  plan.approvedBy = undefined;
  plan.approvedAt = undefined;
  plan.updatedAt = now;

  const approval: AutopilotApproval = {
    id: newId('appr'),
    workspaceId,
    planId: plan.id,
    planVersion: plan.version,
    decision: 'rejected',
    decidedBy,
    comment: reason,
    decidedAt: now
  };
  if (!Array.isArray(store.data.autopilotApprovals)) store.data.autopilotApprovals = [];
  store.data.autopilotApprovals.unshift(approval);
  store.data.aiAuditLogs.unshift({
    id: newId('audit'),
    workspaceId,
    userEmail: decidedBy,
    source: 'autopilot',
    prompt: `Rejected plan ${plan.id} v${plan.version}${reason ? ` — ${reason}` : ''}`,
    provider: 'autopilot_engine',
    tokensEstimate: 0,
    latencyMs: 0,
    status: 'error',
    createdAt: now
  });
  store.save();
  return { plan, approval };
}

// ----------------------------------------------------------------------------
// Stage 6: Comprehensive Stale-Plan Detection
// ----------------------------------------------------------------------------

export async function checkAutopilotPlanStaleness(
  workspaceId: string,
  planId: string
): Promise<AutopilotStalenessReport> {
  const plan = getAutopilotPlan(workspaceId, planId);
  if (!plan) throw new Error('Autopilot plan not found.');

  const reasons: string[] = [];
  const affectedStepIds = new Set<string>();
  const fp = plan.fingerprint;

  for (const ds of fp.datasets) {
    const live = await computeTableFingerprint(workspaceId, ds.tableName);
    if (!live.exists) {
      reasons.push(`Dataset "${ds.tableName}" was deleted or renamed.`);
      plan.steps.forEach((s) => {
        if (s.inputDatasets.includes(ds.tableName)) affectedStepIds.add(s.id);
      });
      continue;
    }
    const liveSchemaSig = live.columns.map((c) => `${c.name}:${c.type}`).join(',');
    if (liveSchemaSig !== ds.schemaSignature) {
      reasons.push(`Schema of "${ds.tableName}" changed since plan v${plan.version} was generated.`);
      plan.steps.forEach((s) => {
        if (s.inputDatasets.includes(ds.tableName)) affectedStepIds.add(s.id);
      });
    } else if (live.checksum !== ds.checksum) {
      reasons.push(`Data in "${ds.tableName}" changed (${ds.rowCount} -> ${live.rowCount} rows, checksum mismatch).`);
      plan.steps.forEach((s) => {
        if (s.inputDatasets.includes(ds.tableName)) affectedStepIds.add(s.id);
      });
    }
  }

  const liveRulesSig = computeValidationRulesSignature(workspaceId, plan.targetDatasets);
  if (liveRulesSig !== fp.validationRulesSignature) {
    reasons.push('Workspace validation rules for target datasets changed since plan generation.');
    plan.steps.filter((s) => s.nodeType === 'validate').forEach((s) => affectedStepIds.add(s.id));
  }

  const liveSemSig = computeSemanticSignature(workspaceId);
  if (liveSemSig !== fp.semanticMetricsSignature) {
    reasons.push('Semantic metrics or table relationships changed since plan generation.');
    plan.steps.filter((s) => s.nodeType === 'join' || s.nodeType === 'aggregate').forEach((s) => affectedStepIds.add(s.id));
  }

  const isStale = reasons.length > 0;
  if (isStale && plan.status !== 'stale') {
    plan.status = 'stale';
    plan.updatedAt = new Date().toISOString();
    store.save();
  }

  return {
    planId,
    isStale,
    reasons,
    affectedStepIds: Array.from(affectedStepIds),
    requiresReapproval: isStale,
    checkedAt: new Date().toISOString()
  };
}

// ----------------------------------------------------------------------------
// Stage 8: Deterministic Post-Execution Verification
// ----------------------------------------------------------------------------

async function runPostExecutionVerification(
  workspaceId: string,
  plan: AutopilotPlan,
  execution: AutopilotExecution,
  preSourceFingerprints: Map<string, { rowCount: number; checksum: string }>
): Promise<AutopilotVerificationReport> {
  const checks: AutopilotVerificationCheck[] = [];
  const reconciliation: AutopilotVerificationReport['reconciliation'] = [];
  const now = new Date().toISOString();

  const addCheck = (
    checkName: string,
    expected: string,
    actual: string,
    status: 'passed' | 'warning' | 'failed',
    evidence: string,
    stepId?: string
  ) => {
    checks.push({
      id: newId('vchk'),
      stepId,
      checkName,
      expected,
      actual,
      status,
      evidence,
      checkedAt: now
    });
  };

  // 1. Source immutability check
  for (const [tableName, pre] of preSourceFingerprints.entries()) {
    const post = await computeTableFingerprint(workspaceId, tableName);
    const unchanged = post.exists && post.checksum === pre.checksum && post.rowCount === pre.rowCount;
    addCheck(
      `Source Immutability (${tableName})`,
      `Rows=${pre.rowCount}, Checksum=${pre.checksum.slice(0, 10)}…`,
      post.exists ? `Rows=${post.rowCount}, Checksum=${post.checksum.slice(0, 10)}…` : 'MISSING',
      unchanged ? 'passed' : 'failed',
      unchanged ? 'Original source dataset is bit-for-bit unchanged.' : 'Original source dataset was unexpectedly modified!'
    );
    reconciliation.push({
      sourceTable: tableName,
      sourceRowsBefore: pre.rowCount,
      sourceRowsAfter: post.rowCount,
      sourceUnchanged: unchanged,
      outputTable: execution.publishedOutputs[0]?.tableName,
      outputRows: execution.publishedOutputs[0]?.rowCount
    });
  }

  // 2. Output existence & row-count reconciliation
  const primaryOutput = execution.publishedOutputs[0];
  if (primaryOutput) {
    const qt = quoteIdent(primaryOutput.tableName);
    const outFp = await computeTableFingerprint(workspaceId, primaryOutput.tableName);
    const matches = outFp.exists && outFp.rowCount === primaryOutput.rowCount;
    addCheck(
      `Output Row-Count Reconciliation (${primaryOutput.tableName})`,
      `Table exists with ${primaryOutput.rowCount} row(s)`,
      outFp.exists ? `Table exists with ${outFp.rowCount} row(s)` : 'Table missing',
      matches ? 'passed' : 'failed',
      matches ? 'Published DuckDB table matches DAG reported output count.' : 'Row count mismatch between DAG and DuckDB table.'
    );

    // 3. Step-specific deterministic verification checks
    for (const step of plan.steps.filter((s) => s.enabled)) {
      const execStep = execution.steps.find((es) => es.stepId === step.id);
      if (!execStep || execStep.status !== 'succeeded') continue;

      if (step.nodeType === 'dedupe' && outFp.exists) {
        const keys = Array.isArray(step.config?.keys) ? (step.config.keys as string[]).filter(Boolean) : [];
        const dupSql =
          keys.length === 0
            ? `SELECT (COUNT(*) - (SELECT COUNT(*) FROM (SELECT DISTINCT * FROM ${qt}))) AS rem FROM ${qt}`
            : `SELECT COALESCE(SUM(cnt - 1), 0) AS rem FROM (SELECT COUNT(*) AS cnt FROM ${qt} GROUP BY ${keys.map((k) => quoteIdent(k)).join(', ')} HAVING COUNT(*) > 1)`;
        const dupRes = await runRawSql(workspaceId, dupSql, { maxRows: 1 });
        const remaining = Number(dupRes.rows[0]?.rem ?? 0);
        addCheck(
          'Post-Dedupe Duplicate Verification',
          '0 remaining duplicate rows',
          `${remaining} remaining duplicate row(s)`,
          remaining === 0 ? 'passed' : 'failed',
          `Input rows: ${execStep.inputRowCount ?? '?'} -> Output rows: ${execStep.outputRowCount ?? '?'}.`,
          step.id
        );
      }

      if (step.nodeType === 'fill_null' && outFp.exists && typeof step.config?.column === 'string') {
        const col = step.config.column;
        const nullRes = await runRawSql(
          workspaceId,
          `SELECT COUNT(*) FILTER (WHERE ${quoteIdent(col)} IS NULL) AS n FROM ${qt}`,
          { maxRows: 1 }
        );
        const remNulls = Number(nullRes.rows[0]?.n ?? 0);
        addCheck(
          `Post-Imputation NULL Check (${col})`,
          '0 remaining NULL values in imputed column',
          `${remNulls} NULL value(s) remaining`,
          remNulls === 0 ? 'passed' : 'warning',
          `Verified after fill_null(${String(step.config.strategy || 'constant')}) on "${col}".`,
          step.id
        );
      }

      if (step.nodeType === 'cast_type' && outFp.exists && typeof step.config?.column === 'string') {
        const col = step.config.column;
        const target = String(step.config.targetType || '').toUpperCase();
        const foundCol = outFp.columns.find((c) => c.name.toLowerCase() === col.toLowerCase());
        const ok = Boolean(foundCol && foundCol.type.toUpperCase().includes(target.split('(')[0]));
        addCheck(
          `Post-Cast Type Verification (${col})`,
          `Column type matches ${target}`,
          foundCol ? `Actual type: ${foundCol.type}` : 'Column missing',
          ok ? 'passed' : 'failed',
          `Verified column schema on "${primaryOutput.tableName}".`,
          step.id
        );
      }

      if (step.nodeType === 'filter_rows') {
        const inCnt = execStep.inputRowCount ?? 0;
        const outCnt = execStep.outputRowCount ?? 0;
        const ok = outCnt <= inCnt;
        addCheck(
          'Post-Filter Row Bound Check',
          `Output rows <= Input rows (${inCnt})`,
          `Output rows = ${outCnt} (${inCnt - outCnt} filtered out)`,
          ok ? 'passed' : 'failed',
          `Filter expression: ${String(step.config?.expression || '')}`,
          step.id
        );
      }

      if (step.nodeType === 'join') {
        const inCnt = execStep.inputRowCount ?? 0;
        const outCnt = execStep.outputRowCount ?? 0;
        const expanded = inCnt > 0 && outCnt > inCnt * 1.25;
        addCheck(
          'Post-Join Fan-Out Check',
          `No unexpected row multiplication (>1.25× of ${inCnt})`,
          `Output rows = ${outCnt} (${inCnt > 0 ? Math.round((outCnt / inCnt) * 100) / 100 : 0}×)`,
          expanded ? 'warning' : 'passed',
          expanded ? 'Join multiplied rows beyond 1.25×; verify downstream aggregations.' : 'Join output row count within expected bounds.',
          step.id
        );
      }
    }
  }

  const passedChecks = checks.filter((c) => c.status === 'passed').length;
  const warningChecks = checks.filter((c) => c.status === 'warning').length;
  const failedChecks = checks.filter((c) => c.status === 'failed').length;
  const overallStatus: AutopilotVerificationReport['overallStatus'] =
    failedChecks > 0 ? 'failed' : warningChecks > 0 ? 'verified_with_warnings' : 'verified';

  const lineageIds = primaryOutput
    ? listDatasetLineage(workspaceId, primaryOutput.tableName)
        .filter((l) => l.executionId === execution.pipelineRunId)
        .map((l) => l.id)
    : [];

  return {
    id: newId('aver'),
    executionId: execution.id,
    planId: plan.id,
    workspaceId,
    overallStatus,
    passedChecks,
    warningChecks,
    failedChecks,
    checks,
    reconciliation,
    lineageIds,
    generatedAt: new Date().toISOString()
  };
}

// ----------------------------------------------------------------------------
// Stage 7: Authoritative Execution Orchestration (via Phase 3 DAG Engine)
// ----------------------------------------------------------------------------

export function listAutopilotExecutions(workspaceId: string, planId?: string): AutopilotExecution[] {
  return (store.data.autopilotExecutions || []).filter(
    (e) => e.workspaceId === workspaceId && (!planId || e.planId === planId)
  );
}

export function getAutopilotExecution(workspaceId: string, executionId: string): AutopilotExecution | undefined {
  return (store.data.autopilotExecutions || []).find(
    (e) => e.workspaceId === workspaceId && e.id === executionId
  );
}

export function cancelAutopilotExecution(workspaceId: string, executionId: string): boolean {
  const exec = getAutopilotExecution(workspaceId, executionId);
  if (!exec || exec.status !== 'running') return false;
  if (exec.pipelineRunId) {
    cancelPipelineRun(workspaceId, exec.pipelineRunId);
  }
  exec.status = 'cancelled';
  exec.finishedAt = new Date().toISOString();
  exec.logs.push({ timestamp: exec.finishedAt, level: 'warn', message: 'Execution cancelled by user.' });
  store.save();
  return true;
}

export async function executeAutopilotPlan(
  workspaceId: string,
  planId: string,
  options: {
    triggeredBy?: string;
    idempotencyKey?: string;
    preCancelForTest?: boolean;
  } = {}
): Promise<AutopilotExecution> {
  const plan = getAutopilotPlan(workspaceId, planId);
  if (!plan) throw new Error('Autopilot plan not found.');

  // 1. Idempotency guard: prevent duplicate execution of destructive operations on retry
  if (options.idempotencyKey) {
    const existing = (store.data.autopilotExecutions || []).find(
      (e) =>
        e.workspaceId === workspaceId &&
        e.planId === planId &&
        e.idempotencyKey === options.idempotencyKey &&
        e.status !== 'failed' &&
        e.status !== 'cancelled'
    );
    if (existing) return existing;
  }

  // 2. Concurrency lock per plan
  const lockKey = `${workspaceId}:${planId}`;
  if (activePlanLocks.has(lockKey)) {
    throw new Error('This Autopilot plan is already executing. Wait for the active execution to finish or cancel it.');
  }

  // 3. Validate DAG structure
  const validation = validateAutopilotPlanSteps(plan.steps);
  if (!validation.valid) {
    throw new Error(
      `Plan DAG validation failed: ${validation.issues
        .filter((i) => i.severity === 'error')
        .map((i) => i.message)
        .join('; ')}`
    );
  }

  // 4. Stale-plan guard (blocks silently executing against modified data/schema/rules)
  const staleness = await checkAutopilotPlanStaleness(workspaceId, planId);
  if (staleness.isStale) {
    throw new Error(
      `Plan is stale and cannot execute until revalidated and reapproved: ${staleness.reasons.join(' ')}`
    );
  }

  // 5. Server-side Policy & Approval enforcement (cannot be bypassed by frontend)
  const maxRows = Math.max(0, ...plan.inspections.map((i) => i.rowCount));
  const reEvaluated = evaluatePlanPoliciesAndRisk(workspaceId, plan.steps, plan.automationLevel, maxRows);
  if (reEvaluated.riskAssessment.blockedByPolicy) {
    throw new Error(
      `Execution blocked by workspace automation policy: ${reEvaluated.riskAssessment.riskFactors.join('; ')}`
    );
  }
  if (plan.status === 'rejected') {
    throw new Error('Rejected plan cannot be executed. Edit and re-approve it first.');
  }
  if (reEvaluated.riskAssessment.requiresApproval && plan.status !== 'approved') {
    throw new Error(
      `Approval required before executing plan "${plan.id}" under Level ${plan.automationLevel}: ${reEvaluated.riskAssessment.riskFactors.join('; ')}`
    );
  }

  activePlanLocks.add(lockKey);
  const startedAt = new Date().toISOString();
  const startedMs = performance.now();

  const execution: AutopilotExecution = {
    id: newId('aexec'),
    workspaceId,
    planId: plan.id,
    planVersion: plan.version,
    idempotencyKey: options.idempotencyKey,
    automationLevel: plan.automationLevel,
    status: 'running',
    triggeredBy: options.triggeredBy,
    startedAt,
    steps: plan.steps
      .filter((s) => s.enabled)
      .map((s) => ({
        stepId: s.id,
        nodeType: s.nodeType,
        label: s.label,
        status: 'pending',
        warnings: []
      })),
    logs: [{ timestamp: startedAt, level: 'info', message: `Starting Autopilot execution (Level ${plan.automationLevel}, plan v${plan.version}).` }],
    publishedOutputs: []
  };

  if (!Array.isArray(store.data.autopilotExecutions)) store.data.autopilotExecutions = [];
  store.data.autopilotExecutions.unshift(execution);
  store.save();

  try {
    // Capture pre-execution source fingerprints for post-execution verification
    const preSourceFps = new Map<string, { rowCount: number; checksum: string }>();
    for (const ds of plan.targetDatasets) {
      const fp = await computeTableFingerprint(workspaceId, ds);
      if (fp.exists) preSourceFps.set(ds, { rowCount: fp.rowCount, checksum: fp.checksum });
    }

    // Materialize a real Phase 3 DAG pipeline from the approved plan
    const { nodes, edges } = planStepsToPipelineGraph(plan.steps);
    const activePolicies = getActivePolicies(workspaceId);
    const requireVault = activePolicies.some((p) => p.requireRollbackVault);
    const pipe = await createPipeline(workspaceId, {
      name: `Autopilot Plan ${plan.id} v${plan.version}`,
      description: plan.objective,
      nodes,
      edges,
      executionSettings: {
        stopOnValidationError: true,
        preserveOriginals: requireVault
      },
      origin: 'autopilot',
      user: options.triggeredBy
    });

    plan.pipelineId = pipe.id;
    execution.pipelineId = pipe.id;
    execution.logs.push({
      timestamp: new Date().toISOString(),
      level: 'info',
      message: `Compiled approved plan into Phase 3 DAG pipeline ${pipe.id} (${nodes.length} nodes, ${edges.length} edges).`
    });

    // Execute through authoritative Phase 3 DAG engine
    const pipeRun = await executePipeline(workspaceId, pipe.id, {
      triggeredBy: options.triggeredBy,
      allowStale: false,
      preCancelForTest: options.preCancelForTest
    });

    execution.pipelineRunId = pipeRun.id;
    execution.publishedOutputs = pipeRun.publishedOutputs.map((o) => ({
      tableName: o.tableName,
      rowCount: o.rowCount
    }));
    execution.steps = pipeRun.nodeResults.map((nr) => ({
      stepId: nr.nodeId,
      nodeType: nr.nodeType,
      label: nr.label,
      status: nr.status,
      inputRowCount: nr.inputRowCount,
      outputRowCount: nr.outputRowCount,
      durationMs: nr.durationMs,
      warnings: nr.warnings || [],
      errorMessage: nr.errorMessage
    }));

    if (pipeRun.status === 'cancelled') {
      execution.status = 'cancelled';
      execution.errorMessage = pipeRun.errorMessage;
      execution.logs.push({ timestamp: new Date().toISOString(), level: 'warn', message: 'DAG execution cancelled safely.' });
    } else if (pipeRun.status === 'failed') {
      execution.status = 'failed';
      execution.errorMessage = pipeRun.errorMessage;
      execution.logs.push({ timestamp: new Date().toISOString(), level: 'error', message: pipeRun.errorMessage || 'DAG execution failed.' });
    } else {
      // Stage 8: Run deterministic post-execution verification
      const verification = await runPostExecutionVerification(workspaceId, plan, execution, preSourceFps);
      execution.verificationReport = verification;

      if (verification.overallStatus === 'failed') {
        execution.status = 'failed';
        execution.errorMessage = `Post-execution verification failed (${verification.failedChecks} failed check(s)).`;
        execution.logs.push({ timestamp: new Date().toISOString(), level: 'error', message: execution.errorMessage });
      } else if (verification.overallStatus === 'verified_with_warnings') {
        execution.status = 'completed_with_warnings';
        plan.status = 'completed';
        execution.logs.push({
          timestamp: new Date().toISOString(),
          level: 'warn',
          message: `Completed with ${verification.warningChecks} verification warning(s).`
        });
      } else {
        execution.status = 'completed';
        plan.status = 'completed';
        execution.logs.push({
          timestamp: new Date().toISOString(),
          level: 'info',
          message: `Verified cleanly (${verification.passedChecks}/${verification.checks.length} deterministic checks passed).`
        });
      }

      const outDesc =
        execution.publishedOutputs.length > 0
          ? execution.publishedOutputs.map((o) => `"${o.tableName}" (${o.rowCount.toLocaleString()} rows)`).join(', ')
          : 'no persistent output tables (read-only analysis)';
      execution.groundedSummary = `Executed ${execution.steps.filter((s) => s.status === 'succeeded').length}/${execution.steps.length} DAG step(s) for "${plan.objective}". Published: ${outDesc}. Deterministic verification: ${verification.overallStatus} (${verification.passedChecks} passed, ${verification.warningChecks} warnings, ${verification.failedChecks} failed).`;
    }

    store.data.aiAuditLogs.unshift({
      id: newId('audit'),
      workspaceId,
      userEmail: options.triggeredBy || 'system',
      source: 'autopilot',
      prompt: `Executed plan ${plan.id} v${plan.version} -> ${execution.status}`,
      provider: 'autopilot_engine',
      tokensEstimate: 0,
      latencyMs: Math.round(performance.now() - startedMs),
      status: execution.status === 'failed' ? 'error' : 'ok',
      createdAt: new Date().toISOString()
    });

    return execution;
  } catch (err) {
    execution.status = 'failed';
    execution.errorMessage = err instanceof Error ? err.message : String(err);
    execution.logs.push({ timestamp: new Date().toISOString(), level: 'error', message: execution.errorMessage });
    return execution;
  } finally {
    activePlanLocks.delete(lockKey);
    execution.finishedAt = new Date().toISOString();
    execution.durationMs = Math.round((performance.now() - startedMs) * 10) / 10;
    // Cap execution history to 50 per workspace
    const seen = new Map<string, number>();
    store.data.autopilotExecutions = store.data.autopilotExecutions.filter((e) => {
      const c = (seen.get(e.workspaceId) || 0) + 1;
      seen.set(e.workspaceId, c);
      return c <= 50;
    });
    store.save();
  }
}
