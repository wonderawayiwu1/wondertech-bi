import type {
  DatasetLineageRecord,
  PipelineDefinition,
  PipelineEdge,
  PipelineExecutionRun,
  PipelineNode,
  PipelineNodeCategory,
  PipelineNodeExecutionRecord,
  PipelineNodePreviewResult,
  PipelineNodeType,
  PipelineSourceSnapshot,
  PipelineStalenessReport,
  PipelineValidationIssue,
  PipelineValidationResult,
  PipelineVersionRecord
} from '@wondertech/shared';
import { escapeSqlLiteral, executeStatement, invalidateSchema, quoteIdent, runRawSql } from './duckdb.js';
import { buildSchemaColumnMap, validateAndCompileExpression } from './expressionEngine.js';
import { runTableDeepProfile } from './profilingEngine.js';
import { computeTableFingerprint, getVaultEntry, preserveOriginal } from './sourceVault.js';
import { newId, store } from './store.js';
import { evaluateValidationRule, listValidationRules } from './validationEngine.js';
import { runWorkspaceHealthAudit } from './dataPrepEngine.js';

// ============================================================================
// WonderTech BI — Phase 3C/D/E: Executable Visual DAG Pipeline Engine,
// SourceVault Lineage, Versioning, Stale-Plan Detection & Autopilot Integration
// ============================================================================

export const PIPELINE_ENGINE_VERSION = 'wondertech-dag-v1.0';
const MAX_PIPELINE_NODES = 60;
const MAX_PIPELINE_EDGES = 120;

const cancelledRuns = new Set<string>();

// ----------------------------------------------------------------------------
// 1. Formal Node Registry
// ----------------------------------------------------------------------------

export interface NodeTypeSpec {
  type: PipelineNodeType;
  category: PipelineNodeCategory;
  label: string;
  description: string;
  minInputs: number;
  maxInputs: number;
  inputPorts: string[];
  destructive: boolean;
  validateConfig: (cfg: Record<string, unknown>) => string[];
}

export const PIPELINE_NODE_REGISTRY: Record<PipelineNodeType, NodeTypeSpec> = {
  source_table: {
    type: 'source_table',
    category: 'source',
    label: 'Source Table',
    description: 'Reads an immutable workspace DuckDB table or view.',
    minInputs: 0,
    maxInputs: 0,
    inputPorts: [],
    destructive: false,
    validateConfig: (cfg) => (!cfg.tableName || typeof cfg.tableName !== 'string' ? ['source_table requires config.tableName'] : [])
  },
  profile: {
    type: 'profile',
    category: 'inspection',
    label: 'Deep Profile',
    description: 'Inspects column distributions, nulls, and PII without mutating rows.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: () => []
  },
  validate: {
    type: 'validate',
    category: 'inspection',
    label: 'Validation Gate',
    description: 'Evaluates workspace validation rules on the intermediate dataset.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: () => []
  },
  dedupe: {
    type: 'dedupe',
    category: 'cleaning',
    label: 'Remove Duplicates',
    description: 'Deduplicates exact rows or by specified key columns.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: true,
    validateConfig: () => []
  },
  fill_null: {
    type: 'fill_null',
    category: 'cleaning',
    label: 'Handle Missing Values',
    description: 'Imputes NULLs using constant, zero, mean, or median.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => (!cfg.column ? ['fill_null requires config.column'] : [])
  },
  normalize_text: {
    type: 'normalize_text',
    category: 'cleaning',
    label: 'Normalize Text',
    description: 'Trims whitespace and standardizes text casing.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => (!cfg.column ? ['normalize_text requires config.column'] : [])
  },
  cast_type: {
    type: 'cast_type',
    category: 'cleaning',
    label: 'Convert Type',
    description: 'Safely casts a column using TRY_CAST to a target data type.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => {
      const errs: string[] = [];
      if (!cfg.column) errs.push('cast_type requires config.column');
      if (!cfg.targetType) errs.push('cast_type requires config.targetType');
      return errs;
    }
  },
  filter_rows: {
    type: 'filter_rows',
    category: 'cleaning',
    label: 'Filter Rows',
    description: 'Keeps rows matching a validated boolean AST expression.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: true,
    validateConfig: (cfg) => (!cfg.expression || typeof cfg.expression !== 'string' ? ['filter_rows requires config.expression'] : [])
  },
  rename_columns: {
    type: 'rename_columns',
    category: 'transformation',
    label: 'Rename Columns',
    description: 'Renames one or more columns explicitly.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) =>
      !cfg.mapping || typeof cfg.mapping !== 'object' || Object.keys(cfg.mapping as object).length === 0
        ? ['rename_columns requires a non-empty config.mapping object']
        : []
  },
  calculated_column: {
    type: 'calculated_column',
    category: 'transformation',
    label: 'Calculated Column',
    description: 'Adds a row-level column using the safe AST expression engine.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => {
      const errs: string[] = [];
      if (!cfg.outputColumn || typeof cfg.outputColumn !== 'string') errs.push('calculated_column requires config.outputColumn');
      if (!cfg.expression || typeof cfg.expression !== 'string') errs.push('calculated_column requires config.expression');
      return errs;
    }
  },
  conditional_column: {
    type: 'conditional_column',
    category: 'transformation',
    label: 'Conditional Column',
    description: 'Computes a column via safe CASE WHEN branches.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => {
      const errs: string[] = [];
      if (!cfg.outputColumn) errs.push('conditional_column requires config.outputColumn');
      if (!Array.isArray(cfg.branches) || cfg.branches.length === 0) errs.push('conditional_column requires config.branches');
      return errs;
    }
  },
  split_column: {
    type: 'split_column',
    category: 'transformation',
    label: 'Split Column',
    description: 'Splits a string column by delimiter into two columns.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => (!cfg.column || !cfg.delimiter ? ['split_column requires config.column and config.delimiter'] : [])
  },
  merge_columns: {
    type: 'merge_columns',
    category: 'transformation',
    label: 'Merge Columns',
    description: 'Concatenates multiple columns with a separator.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) =>
      !Array.isArray(cfg.columns) || cfg.columns.length < 2 || !cfg.outputColumn
        ? ['merge_columns requires config.columns (>=2) and config.outputColumn']
        : []
  },
  date_transform: {
    type: 'date_transform',
    category: 'transformation',
    label: 'Date Transform',
    description: 'Extracts year/quarter/month/day or truncates dates.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => (!cfg.column || !cfg.part || !cfg.outputColumn ? ['date_transform requires column, part, and outputColumn'] : [])
  },
  numeric_transform: {
    type: 'numeric_transform',
    category: 'transformation',
    label: 'Numeric Transform',
    description: 'Applies round, abs, log, or min-max scaling to a numeric column.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => (!cfg.column || !cfg.operation ? ['numeric_transform requires column and operation'] : [])
  },
  pivot: {
    type: 'pivot',
    category: 'transformation',
    label: 'Pivot Table',
    description: 'Pivots long categories into wide aggregated columns.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => (!cfg.pivotColumn || !cfg.valueColumn ? ['pivot requires pivotColumn and valueColumn'] : [])
  },
  unpivot: {
    type: 'unpivot',
    category: 'transformation',
    label: 'Unpivot Columns',
    description: 'Melts wide columns into key-value rows.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) =>
      !Array.isArray(cfg.columns) || cfg.columns.length === 0 ? ['unpivot requires non-empty config.columns'] : []
  },
  aggregate: {
    type: 'aggregate',
    category: 'transformation',
    label: 'Group & Aggregate',
    description: 'Groups by dimensions and computes SUM/AVG/COUNT/MIN/MAX.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) =>
      !Array.isArray(cfg.aggregations) || cfg.aggregations.length === 0 ? ['aggregate requires config.aggregations'] : []
  },
  join: {
    type: 'join',
    category: 'combination',
    label: 'Join Datasets',
    description: 'Combines left and right inputs using single or composite keys.',
    minInputs: 2,
    maxInputs: 2,
    inputPorts: ['left', 'right'],
    destructive: false,
    validateConfig: (cfg) => {
      const jt = String(cfg.joinType || 'LEFT').toUpperCase();
      if (!['INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS'].includes(jt)) return [`Unsupported joinType "${jt}"`];
      if (jt !== 'CROSS' && (!Array.isArray(cfg.keys) || cfg.keys.length === 0)) {
        return ['join requires at least one key pair in config.keys'];
      }
      return [];
    }
  },
  union: {
    type: 'union',
    category: 'combination',
    label: 'Union / Append',
    description: 'Appends rows from two or more upstream branches.',
    minInputs: 2,
    maxInputs: 8,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: () => []
  },
  output_table: {
    type: 'output_table',
    category: 'output',
    label: 'Output Dataset',
    description: 'Publishes the final prepared table atomically on pipeline success.',
    minInputs: 1,
    maxInputs: 1,
    inputPorts: ['in'],
    destructive: false,
    validateConfig: (cfg) => (!cfg.tableName || typeof cfg.tableName !== 'string' ? ['output_table requires config.tableName'] : [])
  }
};

export function getNodeRegistryMetadata() {
  return Object.values(PIPELINE_NODE_REGISTRY).map((s) => ({
    type: s.type,
    category: s.category,
    label: s.label,
    description: s.description,
    minInputs: s.minInputs,
    maxInputs: s.maxInputs,
    inputPorts: s.inputPorts,
    destructive: s.destructive
  }));
}

// ----------------------------------------------------------------------------
// 2. DAG Validation, Cycle Detection & Topological Ordering
// ----------------------------------------------------------------------------

export function validatePipelineGraph(nodes: PipelineNode[], edges: PipelineEdge[]): PipelineValidationResult {
  const issues: PipelineValidationIssue[] = [];

  if (!Array.isArray(nodes) || nodes.length === 0) {
    issues.push({ severity: 'error', code: 'EMPTY_PIPELINE', message: 'Pipeline must contain at least one node.' });
    return { valid: false, topologicalOrder: [], unreachableNodeIds: [], inferredSchemas: {}, issues };
  }
  if (nodes.length > MAX_PIPELINE_NODES) {
    issues.push({ severity: 'error', code: 'MAX_NODES_EXCEEDED', message: `Pipeline exceeds maximum limit of ${MAX_PIPELINE_NODES} nodes.` });
  }
  if (edges.length > MAX_PIPELINE_EDGES) {
    issues.push({ severity: 'error', code: 'MAX_EDGES_EXCEEDED', message: `Pipeline exceeds maximum limit of ${MAX_PIPELINE_EDGES} edges.` });
  }

  const nodeMap = new Map<string, PipelineNode>();
  for (const n of nodes) {
    if (!n.id || !n.id.trim()) {
      issues.push({ severity: 'error', code: 'MISSING_NODE_ID', message: 'Every node must have a non-empty id.' });
      continue;
    }
    if (nodeMap.has(n.id)) {
      issues.push({ severity: 'error', nodeId: n.id, code: 'DUPLICATE_NODE_ID', message: `Duplicate node id "${n.id}".` });
      continue;
    }
    nodeMap.set(n.id, n);

    const spec = PIPELINE_NODE_REGISTRY[n.type];
    if (!spec) {
      issues.push({ severity: 'error', nodeId: n.id, code: 'UNKNOWN_NODE_TYPE', message: `Unsupported node type "${String(n.type)}".` });
    } else {
      for (const msg of spec.validateConfig(n.config || {})) {
        issues.push({ severity: 'error', nodeId: n.id, code: 'INVALID_CONFIG', message: msg });
      }
    }
  }

  const incoming = new Map<string, PipelineEdge[]>();
  const outgoing = new Map<string, PipelineEdge[]>();
  for (const id of nodeMap.keys()) {
    incoming.set(id, []);
    outgoing.set(id, []);
  }

  for (const e of edges) {
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) {
      issues.push({
        severity: 'error',
        edgeId: e.id,
        code: 'INVALID_EDGE_ENDPOINT',
        message: `Edge "${e.id}" references missing node (${e.source} -> ${e.target}).`
      });
      continue;
    }
    if (e.source === e.target) {
      issues.push({ severity: 'error', edgeId: e.id, nodeId: e.source, code: 'SELF_LOOP', message: `Node "${e.source}" cannot connect to itself.` });
      continue;
    }
    incoming.get(e.target)!.push(e);
    outgoing.get(e.source)!.push(e);
  }

  // Validate input counts & ports per node
  for (const [id, n] of nodeMap.entries()) {
    const spec = PIPELINE_NODE_REGISTRY[n.type];
    if (!spec) continue;
    const inEdges = incoming.get(id) || [];
    if (inEdges.length < spec.minInputs) {
      issues.push({
        severity: 'error',
        nodeId: id,
        code: 'MISSING_INPUT',
        message: `Node "${n.label || id}" (${n.type}) requires at least ${spec.minInputs} input(s), got ${inEdges.length}.`
      });
    }
    if (inEdges.length > spec.maxInputs) {
      issues.push({
        severity: 'error',
        nodeId: id,
        code: 'TOO_MANY_INPUTS',
        message: `Node "${n.label || id}" (${n.type}) accepts at most ${spec.maxInputs} input(s), got ${inEdges.length}.`
      });
    }
    if (n.type === 'join' && inEdges.length === 2) {
      const ports = inEdges.map((e) => e.targetPort).filter(Boolean);
      if (ports.length === 2 && ports[0] === ports[1]) {
        issues.push({
          severity: 'error',
          nodeId: id,
          code: 'DUPLICATE_JOIN_PORT',
          message: `Join node "${n.label || id}" has two edges targeting the same port "${ports[0]}". Use "left" and "right".`
        });
      }
    }
  }

  // Kahn's algorithm for topological sort & cycle detection
  const inDeg = new Map<string, number>();
  for (const id of nodeMap.keys()) inDeg.set(id, (incoming.get(id) || []).length);

  const queue: string[] = [];
  for (const [id, deg] of inDeg.entries()) {
    if (deg === 0) queue.push(id);
  }
  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    topologicalOrder.push(cur);
    for (const e of outgoing.get(cur) || []) {
      const nextDeg = (inDeg.get(e.target) || 1) - 1;
      inDeg.set(e.target, nextDeg);
      if (nextDeg === 0) queue.push(e.target);
    }
  }

  if (topologicalOrder.length < nodeMap.size) {
    const cycleIds = [...nodeMap.keys()].filter((id) => (inDeg.get(id) || 0) > 0);
    issues.push({
      severity: 'error',
      code: 'CYCLE_DETECTED',
      message: `Pipeline contains a circular dependency involving nodes: ${cycleIds.join(', ')}.`
    });
  }

  // Reachability from source_table nodes
  const reachable = new Set<string>();
  const bfs: string[] = [];
  for (const [id, n] of nodeMap.entries()) {
    if (n.type === 'source_table') {
      reachable.add(id);
      bfs.push(id);
    }
  }
  while (bfs.length > 0) {
    const cur = bfs.shift()!;
    for (const e of outgoing.get(cur) || []) {
      if (!reachable.has(e.target)) {
        reachable.add(e.target);
        bfs.push(e.target);
      }
    }
  }
  const unreachableNodeIds = [...nodeMap.keys()].filter((id) => !reachable.has(id));
  for (const uid of unreachableNodeIds) {
    issues.push({
      severity: 'warning',
      nodeId: uid,
      code: 'UNREACHABLE_NODE',
      message: `Node "${nodeMap.get(uid)?.label || uid}" is not reachable from any source_table node.`
    });
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  return {
    valid: !hasErrors,
    topologicalOrder,
    unreachableNodeIds,
    inferredSchemas: {},
    issues
  };
}

// ----------------------------------------------------------------------------
// 3. Persistence, Versioning & Stale-Plan Detection
// ----------------------------------------------------------------------------

async function captureSourceSnapshots(workspaceId: string, nodes: PipelineNode[]): Promise<PipelineSourceSnapshot[]> {
  const snaps: PipelineSourceSnapshot[] = [];
  const seen = new Set<string>();
  for (const n of nodes) {
    if (n.type !== 'source_table') continue;
    const t = String(n.config?.tableName || '').trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    const fp = await computeTableFingerprint(workspaceId, t);
    if (fp.exists) {
      snaps.push({
        tableName: t,
        checksum: fp.checksum,
        rowCount: fp.rowCount,
        columns: fp.columns,
        capturedAt: new Date().toISOString()
      });
    }
  }
  return snaps;
}

export function listPipelines(workspaceId: string, includeArchived = false): PipelineDefinition[] {
  return (store.data.pipelines || []).filter(
    (p) => p.workspaceId === workspaceId && (includeArchived || !p.archived)
  );
}

export function getPipeline(workspaceId: string, pipelineId: string): PipelineDefinition | undefined {
  return (store.data.pipelines || []).find((p) => p.workspaceId === workspaceId && p.id === pipelineId);
}

export async function createPipeline(
  workspaceId: string,
  input: {
    name: string;
    description?: string;
    nodes: PipelineNode[];
    edges: PipelineEdge[];
    executionSettings?: PipelineDefinition['executionSettings'];
    origin?: 'manual' | 'autopilot';
    user?: string;
  }
): Promise<PipelineDefinition> {
  if (!input.name?.trim()) throw new Error('Pipeline name is required.');
  const now = new Date().toISOString();
  const sourceSnapshots = await captureSourceSnapshots(workspaceId, input.nodes || []);
  const pipeline: PipelineDefinition = {
    id: newId('pipe'),
    workspaceId,
    name: input.name.trim(),
    description: input.description?.trim() || undefined,
    version: 1,
    nodes: input.nodes || [],
    edges: input.edges || [],
    executionSettings: input.executionSettings || { stopOnValidationError: true, preserveOriginals: true },
    sourceSnapshots,
    origin: input.origin || 'manual',
    archived: false,
    createdBy: input.user,
    updatedBy: input.user,
    createdAt: now,
    updatedAt: now
  };

  if (!Array.isArray(store.data.pipelines)) store.data.pipelines = [];
  if (!Array.isArray(store.data.pipelineVersions)) store.data.pipelineVersions = [];

  store.data.pipelines.unshift(pipeline);
  store.data.pipelineVersions.unshift({
    id: newId('pver'),
    pipelineId: pipeline.id,
    workspaceId,
    version: 1,
    name: pipeline.name,
    description: pipeline.description,
    nodes: structuredClone(pipeline.nodes),
    edges: structuredClone(pipeline.edges),
    sourceSnapshots: structuredClone(sourceSnapshots),
    savedBy: input.user,
    savedAt: now,
    changeNote: 'Initial version'
  });
  store.save();
  return pipeline;
}

export async function updatePipeline(
  workspaceId: string,
  pipelineId: string,
  patch: {
    name?: string;
    description?: string;
    nodes?: PipelineNode[];
    edges?: PipelineEdge[];
    executionSettings?: PipelineDefinition['executionSettings'];
    changeNote?: string;
    user?: string;
    refreshSnapshots?: boolean;
  }
): Promise<PipelineDefinition | null> {
  const pipe = getPipeline(workspaceId, pipelineId);
  if (!pipe) return null;

  const now = new Date().toISOString();
  if (patch.name !== undefined && patch.name.trim()) pipe.name = patch.name.trim();
  if (patch.description !== undefined) pipe.description = patch.description.trim() || undefined;
  if (patch.nodes !== undefined) pipe.nodes = patch.nodes;
  if (patch.edges !== undefined) pipe.edges = patch.edges;
  if (patch.executionSettings !== undefined) pipe.executionSettings = patch.executionSettings;
  if (patch.nodes !== undefined || patch.refreshSnapshots) {
    pipe.sourceSnapshots = await captureSourceSnapshots(workspaceId, pipe.nodes);
  }
  pipe.version += 1;
  pipe.updatedBy = patch.user;
  pipe.updatedAt = now;

  if (!Array.isArray(store.data.pipelineVersions)) store.data.pipelineVersions = [];
  store.data.pipelineVersions.unshift({
    id: newId('pver'),
    pipelineId: pipe.id,
    workspaceId,
    version: pipe.version,
    name: pipe.name,
    description: pipe.description,
    nodes: structuredClone(pipe.nodes),
    edges: structuredClone(pipe.edges),
    sourceSnapshots: structuredClone(pipe.sourceSnapshots),
    savedBy: patch.user,
    savedAt: now,
    changeNote: patch.changeNote || `Updated to v${pipe.version}`
  });
  store.save();
  return pipe;
}

export function archivePipeline(workspaceId: string, pipelineId: string): boolean {
  const pipe = getPipeline(workspaceId, pipelineId);
  if (!pipe) return false;
  pipe.archived = true;
  pipe.updatedAt = new Date().toISOString();
  store.save();
  return true;
}

export function listPipelineVersions(workspaceId: string, pipelineId: string): PipelineVersionRecord[] {
  return (store.data.pipelineVersions || [])
    .filter((v) => v.workspaceId === workspaceId && v.pipelineId === pipelineId)
    .sort((a, b) => b.version - a.version);
}

export async function revertPipelineToVersion(
  workspaceId: string,
  pipelineId: string,
  targetVersion: number,
  user?: string
): Promise<PipelineDefinition | null> {
  const ver = listPipelineVersions(workspaceId, pipelineId).find((v) => v.version === targetVersion);
  if (!ver) return null;
  return updatePipeline(workspaceId, pipelineId, {
    name: ver.name,
    description: ver.description,
    nodes: structuredClone(ver.nodes),
    edges: structuredClone(ver.edges),
    changeNote: `Reverted to v${targetVersion}`,
    user,
    refreshSnapshots: true
  });
}

export async function checkPipelineStaleness(
  workspaceId: string,
  pipelineId: string
): Promise<PipelineStalenessReport> {
  const pipe = getPipeline(workspaceId, pipelineId);
  if (!pipe) throw new Error('Pipeline not found.');

  const reasons: string[] = [];
  const sourceDiffs: PipelineStalenessReport['sourceDiffs'] = [];
  const savedMap = new Map((pipe.sourceSnapshots || []).map((s) => [s.tableName, s]));

  const sourceTables = new Set<string>();
  for (const n of pipe.nodes) {
    if (n.type === 'source_table' && typeof n.config?.tableName === 'string' && n.config.tableName.trim()) {
      sourceTables.add(n.config.tableName.trim());
    }
  }

  for (const tableName of sourceTables) {
    const live = await computeTableFingerprint(workspaceId, tableName);
    const saved = savedMap.get(tableName);
    if (!live.exists) {
      reasons.push(`Source table "${tableName}" no longer exists.`);
      sourceDiffs.push({ tableName, status: 'missing', detail: 'Table dropped or renamed.' });
      continue;
    }
    if (!saved) {
      reasons.push(`Source table "${tableName}" has no recorded baseline snapshot.`);
      sourceDiffs.push({ tableName, status: 'data_changed', detail: 'No baseline snapshot recorded.' });
      continue;
    }
    const savedSchemaSig = saved.columns.map((c) => `${c.name}:${c.type}`).join(',');
    const liveSchemaSig = live.columns.map((c) => `${c.name}:${c.type}`).join(',');
    if (savedSchemaSig !== liveSchemaSig) {
      reasons.push(`Schema of source table "${tableName}" changed since pipeline v${pipe.version} was planned.`);
      sourceDiffs.push({ tableName, status: 'schema_changed', detail: 'Column names or types changed.' });
    } else if (saved.checksum !== live.checksum) {
      reasons.push(
        `Data in source table "${tableName}" changed (${saved.rowCount} -> ${live.rowCount} rows, checksum mismatch).`
      );
      sourceDiffs.push({
        tableName,
        status: 'data_changed',
        detail: `Rows: ${saved.rowCount} -> ${live.rowCount}`
      });
    } else {
      sourceDiffs.push({ tableName, status: 'unchanged' });
    }
  }

  return {
    pipelineId,
    isStale: reasons.length > 0,
    reasons,
    checkedAt: new Date().toISOString(),
    sourceDiffs
  };
}

// ----------------------------------------------------------------------------
// 4. Per-Node Execution Compiler (Isolated Staging Schema)
// ----------------------------------------------------------------------------

function safeNodeTable(schemaName: string, nodeId: string): string {
  const clean = nodeId.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
  return `${quoteIdent(schemaName)}.${quoteIdent(`n_${clean}`)}`;
}

async function describeRelation(workspaceId: string, qualifiedRelation: string): Promise<{ name: string; type: string }[]> {
  const res = await runRawSql(workspaceId, `DESCRIBE SELECT * FROM ${qualifiedRelation}`, { maxRows: 1000 });
  return res.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }));
}

async function countRelation(workspaceId: string, qualifiedRelation: string): Promise<number> {
  const res = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qualifiedRelation}`, { maxRows: 1 });
  return Number(res.rows[0]?.cnt ?? 0);
}

async function executeSingleNode(
  workspaceId: string,
  schemaName: string,
  node: PipelineNode,
  inputRelations: { port: string; relation: string; sourceNodeId: string }[],
  stopOnValidationError: boolean
): Promise<{
  outputRelation: string;
  inputRowCount: number;
  outputRowCount: number;
  outputSchema: { name: string; type: string }[];
  warnings: string[];
  validationSummary?: PipelineNodeExecutionRecord['validationSummary'];
}> {
  const outRel = safeNodeTable(schemaName, node.id);
  const cfg = node.config || {};
  const warnings: string[] = [];
  const primaryIn = inputRelations[0]?.relation;
  const inputRowCount = primaryIn ? await countRelation(workspaceId, primaryIn) : 0;

  switch (node.type) {
    case 'source_table': {
      const tableName = String(cfg.tableName).trim();
      const srcRel = `main.${quoteIdent(tableName)}`;
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT * FROM ${srcRel}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount: outputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'profile': {
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT * FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'validate': {
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT * FROM ${primaryIn}`);
      // Run matching workspace validation rules against the staged table by creating a temp view or evaluating rules directly
      const sourceTableHint = typeof cfg.tableName === 'string' ? cfg.tableName : undefined;
      const ruleIds = Array.isArray(cfg.ruleIds) ? (cfg.ruleIds as string[]) : undefined;
      let rules = listValidationRules(workspaceId, sourceTableHint).filter((r) => r.enabled);
      if (ruleIds && ruleIds.length > 0) {
        const set = new Set(ruleIds);
        rules = listValidationRules(workspaceId).filter((r) => set.has(r.id));
      }

      // Evaluate rules against a temporary main-scoped staging alias if rules exist
      let failedErrorRules = 0;
      let failedWarningRules = 0;
      if (rules.length > 0) {
        const tempView = `_wt_vgate_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await executeStatement(workspaceId, `CREATE OR REPLACE TABLE main.${quoteIdent(tempView)} AS SELECT * FROM ${outRel}`);
        try {
          for (const rule of rules) {
            const res = await evaluateValidationRule(workspaceId, { ...rule, tableName: tempView }, 5);
            if (res.status === 'failed' || res.status === 'error') {
              if (res.severity === 'error' || res.status === 'error') {
                failedErrorRules++;
                warnings.push(`Validation rule "${rule.name}" failed (${res.failedRows} failing rows).`);
              } else {
                failedWarningRules++;
                warnings.push(`Validation warning "${rule.name}" (${res.failedRows} rows).`);
              }
            }
          }
        } finally {
          await executeStatement(workspaceId, `DROP TABLE IF EXISTS main.${quoteIdent(tempView)}`).catch(() => undefined);
        }
      }

      const overallStatus: 'passed' | 'warning' | 'failed' =
        failedErrorRules > 0 ? 'failed' : failedWarningRules > 0 ? 'warning' : 'passed';
      if (stopOnValidationError && failedErrorRules > 0) {
        throw new Error(`Validation gate "${node.label}" failed: ${failedErrorRules} blocking error rule(s) violated.`);
      }
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return {
        outputRelation: outRel,
        inputRowCount,
        outputRowCount,
        outputSchema,
        warnings,
        validationSummary: { overallStatus, failedErrorRules, failedWarningRules }
      };
    }

    case 'dedupe': {
      const keys = Array.isArray(cfg.keys) ? (cfg.keys as string[]).filter(Boolean) : [];
      if (keys.length === 0) {
        await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT DISTINCT * FROM ${primaryIn}`);
      } else {
        const part = keys.map((k) => quoteIdent(k)).join(', ');
        await executeStatement(
          workspaceId,
          `CREATE OR REPLACE TABLE ${outRel} AS SELECT * EXCLUDE (_wt_rn) FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${part}) AS _wt_rn FROM ${primaryIn}) WHERE _wt_rn = 1`
        );
      }
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      if (outputRowCount < inputRowCount) {
        warnings.push(`Removed ${inputRowCount - outputRowCount} duplicate row(s).`);
      }
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'fill_null': {
      const col = String(cfg.column);
      const strategy = String(cfg.strategy || 'constant');
      const cols = await describeRelation(workspaceId, primaryIn);
      const qc = quoteIdent(col);
      let replacementExpr: string;
      if (strategy === 'zero') replacementExpr = `COALESCE(${qc}, 0)`;
      else if (strategy === 'mean') replacementExpr = `COALESCE(${qc}, (SELECT AVG(CAST(${qc} AS DOUBLE)) FROM ${primaryIn}))`;
      else if (strategy === 'median') replacementExpr = `COALESCE(${qc}, (SELECT QUANTILE_CONT(CAST(${qc} AS DOUBLE), 0.5) FROM ${primaryIn}))`;
      else replacementExpr = `COALESCE(${qc}, ${escapeSqlLiteral(cfg.value ?? '')})`;

      const selectList = cols.map((c) => (c.name === col ? `${replacementExpr} AS ${qc}` : quoteIdent(c.name))).join(', ');
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectList} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'normalize_text': {
      const col = String(cfg.column);
      const mode = String(cfg.mode || 'trim');
      const cols = await describeRelation(workspaceId, primaryIn);
      const qc = quoteIdent(col);
      let expr = `TRIM(CAST(${qc} AS VARCHAR))`;
      if (mode === 'lower') expr = `LOWER(TRIM(CAST(${qc} AS VARCHAR)))`;
      else if (mode === 'upper') expr = `UPPER(TRIM(CAST(${qc} AS VARCHAR)))`;
      const selectList = cols.map((c) => (c.name === col ? `${expr} AS ${qc}` : quoteIdent(c.name))).join(', ');
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectList} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'cast_type': {
      const col = String(cfg.column);
      const target = String(cfg.targetType).toUpperCase();
      const allowed = new Set(['VARCHAR', 'INTEGER', 'BIGINT', 'DOUBLE', 'DECIMAL(18,4)', 'BOOLEAN', 'DATE', 'TIMESTAMP']);
      if (!allowed.has(target)) throw new Error(`Unsupported cast targetType "${target}".`);
      const cols = await describeRelation(workspaceId, primaryIn);
      const qc = quoteIdent(col);
      const selectList = cols.map((c) => (c.name === col ? `TRY_CAST(${qc} AS ${target}) AS ${qc}` : quoteIdent(c.name))).join(', ');
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectList} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'filter_rows': {
      const expr = String(cfg.expression);
      const cols = await describeRelation(workspaceId, primaryIn);
      const compiled = validateAndCompileExpression(expr, buildSchemaColumnMap(cols));
      if (!compiled.valid || !compiled.compiledSql) {
        throw new Error(`Invalid filter expression: ${compiled.errors.map((e) => e.message).join('; ')}`);
      }
      if (compiled.inferredType !== 'boolean' && compiled.inferredType !== 'null') {
        throw new Error(`Filter expression must evaluate to boolean, got "${compiled.inferredType}".`);
      }
      warnings.push(...compiled.warnings);
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT * FROM ${primaryIn} WHERE (${compiled.compiledSql})`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'rename_columns': {
      const mapping = (cfg.mapping || {}) as Record<string, string>;
      const cols = await describeRelation(workspaceId, primaryIn);
      const selectList = cols
        .map((c) => {
          const nextName = mapping[c.name]?.trim();
          return nextName && nextName !== c.name ? `${quoteIdent(c.name)} AS ${quoteIdent(nextName)}` : quoteIdent(c.name);
        })
        .join(', ');
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectList} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'calculated_column': {
      const outCol = String(cfg.outputColumn).trim();
      const expr = String(cfg.expression);
      const cols = await describeRelation(workspaceId, primaryIn);
      const compiled = validateAndCompileExpression(expr, buildSchemaColumnMap(cols));
      if (!compiled.valid || !compiled.compiledSql) {
        throw new Error(`Invalid calculated_column expression: ${compiled.errors.map((e) => e.message).join('; ')}`);
      }
      warnings.push(...compiled.warnings);
      const existsAlready = cols.some((c) => c.name.toLowerCase() === outCol.toLowerCase());
      const selectList = existsAlready
        ? cols.map((c) => (c.name.toLowerCase() === outCol.toLowerCase() ? `(${compiled.compiledSql}) AS ${quoteIdent(outCol)}` : quoteIdent(c.name))).join(', ')
        : `*, (${compiled.compiledSql}) AS ${quoteIdent(outCol)}`;
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectList} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'conditional_column': {
      const outCol = String(cfg.outputColumn).trim();
      const branches = (cfg.branches || []) as { when: string; then: string }[];
      const elseExpr = cfg.elseExpression ? String(cfg.elseExpression) : 'NULL';
      const caseExpr = `CASE ${branches.map((b) => `WHEN ${b.when} THEN ${b.then}`).join(' ')} ELSE ${elseExpr} END`;
      const cols = await describeRelation(workspaceId, primaryIn);
      const compiled = validateAndCompileExpression(caseExpr, buildSchemaColumnMap(cols));
      if (!compiled.valid || !compiled.compiledSql) {
        throw new Error(`Invalid conditional_column expression: ${compiled.errors.map((e) => e.message).join('; ')}`);
      }
      warnings.push(...compiled.warnings);
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT *, (${compiled.compiledSql}) AS ${quoteIdent(outCol)} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'split_column': {
      const col = String(cfg.column);
      const delim = String(cfg.delimiter);
      const leftOut = String(cfg.leftOutput || `${col}_part1`);
      const rightOut = String(cfg.rightOutput || `${col}_part2`);
      await executeStatement(
        workspaceId,
        `CREATE OR REPLACE TABLE ${outRel} AS SELECT *,
          split_part(CAST(${quoteIdent(col)} AS VARCHAR), ${escapeSqlLiteral(delim)}, 1) AS ${quoteIdent(leftOut)},
          split_part(CAST(${quoteIdent(col)} AS VARCHAR), ${escapeSqlLiteral(delim)}, 2) AS ${quoteIdent(rightOut)}
         FROM ${primaryIn}`
      );
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'merge_columns': {
      const mergeCols = (cfg.columns as string[]).map((c) => `COALESCE(CAST(${quoteIdent(c)} AS VARCHAR), '')`);
      const sep = String(cfg.separator ?? ' ');
      const outCol = String(cfg.outputColumn);
      await executeStatement(
        workspaceId,
        `CREATE OR REPLACE TABLE ${outRel} AS SELECT *, CONCAT_WS(${escapeSqlLiteral(sep)}, ${mergeCols.join(', ')}) AS ${quoteIdent(outCol)} FROM ${primaryIn}`
      );
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'date_transform': {
      const col = String(cfg.column);
      const part = String(cfg.part).toLowerCase();
      const outCol = String(cfg.outputColumn);
      const op = String(cfg.operation || 'extract');
      const allowedParts = new Set(['year', 'quarter', 'month', 'week', 'day']);
      if (!allowedParts.has(part)) throw new Error(`Unsupported date part "${part}".`);
      const expr =
        op === 'truncate'
          ? `DATE_TRUNC(${escapeSqlLiteral(part)}, CAST(${quoteIdent(col)} AS TIMESTAMP))`
          : `CAST(EXTRACT(${part.toUpperCase()} FROM CAST(${quoteIdent(col)} AS TIMESTAMP)) AS BIGINT)`;
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT *, ${expr} AS ${quoteIdent(outCol)} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'numeric_transform': {
      const col = String(cfg.column);
      const op = String(cfg.operation);
      const outCol = String(cfg.outputColumn || col);
      const qc = quoteIdent(col);
      let expr: string;
      if (op === 'round') expr = `ROUND(CAST(${qc} AS DOUBLE), ${Number(cfg.decimals ?? 2)})`;
      else if (op === 'abs') expr = `ABS(CAST(${qc} AS DOUBLE))`;
      else if (op === 'log') expr = `CASE WHEN CAST(${qc} AS DOUBLE) > 0 THEN LN(CAST(${qc} AS DOUBLE)) ELSE NULL END`;
      else if (op === 'minmax') expr = `(CAST(${qc} AS DOUBLE) - MIN(CAST(${qc} AS DOUBLE)) OVER ()) / NULLIF(MAX(CAST(${qc} AS DOUBLE)) OVER () - MIN(CAST(${qc} AS DOUBLE)) OVER (), 0)`;
      else throw new Error(`Unsupported numeric_transform operation "${op}".`);

      const cols = await describeRelation(workspaceId, primaryIn);
      const selectList =
        outCol === col
          ? cols.map((c) => (c.name === col ? `${expr} AS ${qc}` : quoteIdent(c.name))).join(', ')
          : `*, ${expr} AS ${quoteIdent(outCol)}`;
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectList} FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'aggregate': {
      const groupBy = Array.isArray(cfg.groupBy) ? (cfg.groupBy as string[]).filter(Boolean) : [];
      const aggs = (cfg.aggregations as { column: string; fn: string; alias?: string }[]) || [];
      const allowedFns = new Set(['SUM', 'AVG', 'COUNT', 'COUNT_DISTINCT', 'MIN', 'MAX']);
      const selectParts = [
        ...groupBy.map((g) => quoteIdent(g)),
        ...aggs.map((a) => {
          const fn = String(a.fn).toUpperCase();
          if (!allowedFns.has(fn)) throw new Error(`Unsupported aggregate function "${fn}".`);
          const alias = a.alias || `${fn.toLowerCase()}_${a.column}`;
          const expr = fn === 'COUNT_DISTINCT' ? `COUNT(DISTINCT ${quoteIdent(a.column)})` : `${fn}(${quoteIdent(a.column)})`;
          return `${expr} AS ${quoteIdent(alias)}`;
        })
      ];
      const groupClause = groupBy.length > 0 ? ` GROUP BY ${groupBy.map((g) => quoteIdent(g)).join(', ')}` : '';
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectParts.join(', ')} FROM ${primaryIn}${groupClause}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'pivot': {
      const pivotCol = quoteIdent(String(cfg.pivotColumn));
      const valCol = quoteIdent(String(cfg.valueColumn));
      const aggFn = ['SUM', 'AVG', 'COUNT', 'MIN', 'MAX'].includes(String(cfg.aggFn || 'SUM').toUpperCase())
        ? String(cfg.aggFn || 'SUM').toUpperCase()
        : 'SUM';
      const groupBy = Array.isArray(cfg.groupBy) ? (cfg.groupBy as string[]).filter(Boolean) : [];
      const groupClause = groupBy.length > 0 ? ` GROUP BY ${groupBy.map((g) => quoteIdent(g)).join(', ')}` : '';
      await executeStatement(
        workspaceId,
        `CREATE OR REPLACE TABLE ${outRel} AS PIVOT ${primaryIn} ON ${pivotCol} USING ${aggFn}(${valCol})${groupClause}`
      );
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'unpivot': {
      const cols = (cfg.columns as string[]).map((c) => quoteIdent(c)).join(', ');
      const nameCol = quoteIdent(String(cfg.nameColumn || 'attribute'));
      const valCol = quoteIdent(String(cfg.valueColumn || 'value'));
      await executeStatement(
        workspaceId,
        `CREATE OR REPLACE TABLE ${outRel} AS UNPIVOT ${primaryIn} ON ${cols} INTO NAME ${nameCol} VALUE ${valCol}`
      );
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'join': {
      const leftInput = inputRelations.find((r) => r.port === 'left') || inputRelations[0];
      const rightInput = inputRelations.find((r) => r.port === 'right') || inputRelations[1];
      if (!leftInput || !rightInput) throw new Error('Join node requires both left and right input branches.');
      const joinType = String(cfg.joinType || 'LEFT').toUpperCase();
      if (joinType === 'CROSS' && !cfg.confirmFanOut) {
        throw new Error('CROSS JOIN node requires explicit confirmFanOut: true in configuration.');
      }
      const keys = (cfg.keys || []) as { leftColumn: string; rightColumn: string }[];
      const castVarchar = Boolean(cfg.castKeysToVarchar);
      const leftCols = await describeRelation(workspaceId, leftInput.relation);
      const rightCols = await describeRelation(workspaceId, rightInput.relation);
      const leftSet = new Set(leftCols.map((c) => c.name.toLowerCase()));
      const selectCols = [
        ...leftCols.map((c) => `_l.${quoteIdent(c.name)} AS ${quoteIdent(c.name)}`),
        ...rightCols.map((c) => {
          const alias = leftSet.has(c.name.toLowerCase()) ? `right_${c.name}` : c.name;
          return `_r.${quoteIdent(c.name)} AS ${quoteIdent(alias)}`;
        })
      ].join(', ');
      const joinKw = joinType === 'FULL' ? 'FULL OUTER JOIN' : `${joinType} JOIN`;
      const sql =
        joinType === 'CROSS'
          ? `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectCols} FROM ${leftInput.relation} AS _l CROSS JOIN ${rightInput.relation} AS _r`
          : `CREATE OR REPLACE TABLE ${outRel} AS SELECT ${selectCols} FROM ${leftInput.relation} AS _l ${joinKw} ${rightInput.relation} AS _r ON ${keys
              .map((k) =>
                castVarchar
                  ? `CAST(_l.${quoteIdent(k.leftColumn)} AS VARCHAR) = CAST(_r.${quoteIdent(k.rightColumn)} AS VARCHAR)`
                  : `_l.${quoteIdent(k.leftColumn)} = _r.${quoteIdent(k.rightColumn)}`
              )
              .join(' AND ')}`;
      await executeStatement(workspaceId, sql);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      if (outputRowCount > inputRowCount * 1.25 && inputRowCount > 0) {
        warnings.push(`Join fan-out detected: ${inputRowCount} left rows expanded to ${outputRowCount} rows.`);
      }
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'union': {
      const distinct = Boolean(cfg.distinct);
      const op = distinct ? 'UNION BY NAME' : 'UNION ALL BY NAME';
      const parts = inputRelations.map((r) => `SELECT * FROM ${r.relation}`);
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS ${parts.join(` ${op} `)}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }

    case 'output_table': {
      await executeStatement(workspaceId, `CREATE OR REPLACE TABLE ${outRel} AS SELECT * FROM ${primaryIn}`);
      const outputRowCount = await countRelation(workspaceId, outRel);
      const outputSchema = await describeRelation(workspaceId, outRel);
      return { outputRelation: outRel, inputRowCount, outputRowCount, outputSchema, warnings };
    }
  }
}

// ----------------------------------------------------------------------------
// 5. Full DAG Execution Engine (Atomic Output Promotion + Cancellation + Lineage)
// ----------------------------------------------------------------------------

export function cancelPipelineRun(workspaceId: string, runId: string): boolean {
  const run = (store.data.pipelineRuns || []).find((r) => r.workspaceId === workspaceId && r.id === runId);
  if (!run || run.status !== 'running') return false;
  cancelledRuns.add(runId);
  return true;
}

export function listPipelineRuns(workspaceId: string, pipelineId?: string, limit = 25): PipelineExecutionRun[] {
  return (store.data.pipelineRuns || [])
    .filter((r) => r.workspaceId === workspaceId && (!pipelineId || r.pipelineId === pipelineId))
    .slice(0, limit);
}

export function listDatasetLineage(workspaceId: string, outputTable?: string): DatasetLineageRecord[] {
  return (store.data.datasetLineage || []).filter(
    (l) => l.workspaceId === workspaceId && (!outputTable || l.outputTable === outputTable)
  );
}

export async function executePipeline(
  workspaceId: string,
  pipelineId: string,
  options: { triggeredBy?: string; allowStale?: boolean; preCancelForTest?: boolean } = {}
): Promise<PipelineExecutionRun> {
  const pipe = getPipeline(workspaceId, pipelineId);
  if (!pipe) throw new Error('Pipeline not found.');

  // 1. Validate DAG
  const validation = validatePipelineGraph(pipe.nodes, pipe.edges);
  if (!validation.valid) {
    throw new Error(
      `Pipeline validation failed: ${validation.issues
        .filter((i) => i.severity === 'error')
        .map((i) => i.message)
        .join('; ')}`
    );
  }

  // 2. Enforce stale-plan protection
  if (!options.allowStale && pipe.sourceSnapshots && pipe.sourceSnapshots.length > 0) {
    const stale = await checkPipelineStaleness(workspaceId, pipelineId);
    if (stale.isStale) {
      throw new Error(
        `Pipeline plan is stale and requires revalidation before execution: ${stale.reasons.join(' ')}`
      );
    }
  }

  const runId = newId('prun');
  const stageSchema = `_wt_pipe_${runId}`;
  const startedAt = new Date().toISOString();
  const startedMs = performance.now();

  const nodeMap = new Map(pipe.nodes.map((n) => [n.id, n]));
  const incomingByNode = new Map<string, PipelineEdge[]>();
  for (const n of pipe.nodes) incomingByNode.set(n.id, []);
  for (const e of pipe.edges) incomingByNode.get(e.target)?.push(e);

  const nodeResults: PipelineNodeExecutionRecord[] = validation.topologicalOrder.map((id) => ({
    nodeId: id,
    nodeType: nodeMap.get(id)!.type,
    label: nodeMap.get(id)!.label || id,
    status: 'pending'
  }));
  const recMap = new Map(nodeResults.map((r) => [r.nodeId, r]));

  const run: PipelineExecutionRun = {
    id: runId,
    pipelineId: pipe.id,
    pipelineName: pipe.name,
    pipelineVersion: pipe.version,
    workspaceId,
    status: 'running',
    triggeredBy: options.triggeredBy,
    startedAt,
    nodeResults,
    publishedOutputs: []
  };

  if (!Array.isArray(store.data.pipelineRuns)) store.data.pipelineRuns = [];
  store.data.pipelineRuns.unshift(run);
  store.save();

  if (options.preCancelForTest) cancelledRuns.add(runId);

  // Preserve original source tables in SourceVault before running
  const sourceLineageEntries: DatasetLineageRecord['sources'] = [];
  const sourceInitialCols = new Set<string>();
  const reproducibilityNotes: string[] = [];
  let reproducible = true;

  for (const n of pipe.nodes) {
    if (n.type !== 'source_table') continue;
    const tName = String(n.config?.tableName || '').trim();
    if (!tName) continue;
    if (pipe.executionSettings?.preserveOriginals !== false) {
      await preserveOriginal(workspaceId, tName, `pipeline:${pipe.id}`).catch(() => undefined);
    }
    const vault = getVaultEntry(workspaceId, tName);
    const fp = await computeTableFingerprint(workspaceId, tName);
    for (const c of fp.columns) sourceInitialCols.add(c.name);
    if (!vault) {
      reproducible = false;
      reproducibilityNotes.push(`Source "${tName}" has no immutable vault copy.`);
    } else if (vault.kind === 'view') {
      reproducible = false;
      reproducibilityNotes.push(`Source "${tName}" is an external view whose underlying file may change outside WonderTech BI.`);
    }
    sourceLineageEntries.push({
      tableName: tName,
      origin: vault?.origin || 'workspace_table',
      vaultKind: vault?.kind,
      checksum: vault?.checksum || fp.checksum,
      version: vault?.version || 1,
      rowCount: fp.rowCount
    });
  }

  const relationByNode = new Map<string, string>();
  const stagedOutputs: { node: PipelineNode; relation: string; rowCount: number; schema: { name: string; type: string }[] }[] = [];
  let lastValidationSummary: DatasetLineageRecord['validationSummary'] | undefined;

  await executeStatement(workspaceId, `CREATE SCHEMA IF NOT EXISTS ${quoteIdent(stageSchema)}`);

  try {
    for (const nodeId of validation.topologicalOrder) {
      const node = nodeMap.get(nodeId)!;
      const rec = recMap.get(nodeId)!;

      // Cooperative cancellation at safe node boundaries
      if (cancelledRuns.has(runId)) {
        rec.status = 'cancelled';
        run.status = 'cancelled';
        run.errorMessage = 'Pipeline execution was cancelled by user.';
        for (const rem of nodeResults) {
          if (rem.status === 'pending') rem.status = 'cancelled';
        }
        break;
      }

      // Skip unreachable nodes
      if (validation.unreachableNodeIds.includes(nodeId)) {
        rec.status = 'skipped';
        continue;
      }

      rec.status = 'running';
      rec.startedAt = new Date().toISOString();
      const nodeStart = performance.now();

      try {
        const inputs = (incomingByNode.get(nodeId) || []).map((e) => ({
          port: e.targetPort || 'in',
          relation: relationByNode.get(e.source)!,
          sourceNodeId: e.source
        }));

        const res = await executeSingleNode(
          workspaceId,
          stageSchema,
          node,
          inputs,
          pipe.executionSettings?.stopOnValidationError !== false
        );

        relationByNode.set(nodeId, res.outputRelation);
        rec.status = 'succeeded';
        rec.inputRowCount = res.inputRowCount;
        rec.outputRowCount = res.outputRowCount;
        rec.outputSchema = res.outputSchema;
        rec.warnings = res.warnings;
        rec.validationSummary = res.validationSummary;
        if (res.validationSummary) lastValidationSummary = res.validationSummary;
        rec.finishedAt = new Date().toISOString();
        rec.durationMs = Math.round((performance.now() - nodeStart) * 10) / 10;

        if (node.type === 'output_table') {
          stagedOutputs.push({
            node,
            relation: res.outputRelation,
            rowCount: res.outputRowCount,
            schema: res.outputSchema
          });
        }
      } catch (err) {
        rec.status = 'failed';
        rec.errorMessage = err instanceof Error ? err.message : String(err);
        rec.finishedAt = new Date().toISOString();
        rec.durationMs = Math.round((performance.now() - nodeStart) * 10) / 10;
        run.status = 'failed';
        run.errorMessage = `Node "${rec.label}" failed: ${rec.errorMessage}`;
        for (const rem of nodeResults) {
          if (rem.status === 'pending') rem.status = 'skipped';
        }
        // Mark any staged outputs as NOT published (zero partial output pollution)
        if (stagedOutputs.length > 0) {
          run.partialOutputsQuarantined = stagedOutputs.map((o) => String(o.node.config.tableName));
        }
        break;
      }
    }

    // Atomic promotion ONLY if the entire pipeline succeeded
    if (run.status === 'running') {
      for (const out of stagedOutputs) {
        const outName = String(out.node.config.tableName)
          .replace(/[^a-zA-Z0-9_]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 64);
        if (!outName) continue;
        await executeStatement(
          workspaceId,
          `CREATE OR REPLACE TABLE main.${quoteIdent(outName)} AS SELECT * FROM ${out.relation}`
        );
        run.publishedOutputs.push({ nodeId: out.node.id, tableName: outName, rowCount: out.rowCount });

        // Record DatasetLineageRecord
        const finalColNames = new Set(out.schema.map((c) => c.name));
        const addedColumns = out.schema.map((c) => c.name).filter((c) => !sourceInitialCols.has(c));
        const removedColumns = [...sourceInitialCols].filter((c) => !finalColNames.has(c));

        const lineage: DatasetLineageRecord = {
          id: newId('lin'),
          workspaceId,
          outputTable: outName,
          pipelineId: pipe.id,
          pipelineName: pipe.name,
          pipelineVersion: pipe.version,
          executionId: runId,
          engineVersion: PIPELINE_ENGINE_VERSION,
          sources: sourceLineageEntries,
          nodeHistory: nodeResults
            .filter((nr) => nr.status === 'succeeded')
            .map((nr) => ({
              nodeId: nr.nodeId,
              nodeType: nr.nodeType,
              label: nr.label,
              inputRowCount: nr.inputRowCount,
              outputRowCount: nr.outputRowCount,
              durationMs: nr.durationMs
            })),
          schemaChanges: {
            addedColumns,
            removedColumns,
            finalColumns: out.schema
          },
          validationSummary: lastValidationSummary,
          reproducible,
          reproducibilityNotes,
          executedAt: new Date().toISOString()
        };
        if (!Array.isArray(store.data.datasetLineage)) store.data.datasetLineage = [];
        store.data.datasetLineage.unshift(lineage);
      }

      run.status = 'succeeded';
      invalidateSchema(workspaceId);
    }
  } finally {
    cancelledRuns.delete(runId);
    // Always clean up isolated staging schema
    await executeStatement(workspaceId, `DROP SCHEMA IF EXISTS ${quoteIdent(stageSchema)} CASCADE`).catch(() => undefined);
    run.finishedAt = new Date().toISOString();
    run.durationMs = Math.round((performance.now() - startedMs) * 10) / 10;
    // Cap run history to 50 per workspace
    const seen = new Map<string, number>();
    store.data.pipelineRuns = store.data.pipelineRuns.filter((r) => {
      const c = (seen.get(r.workspaceId) || 0) + 1;
      seen.set(r.workspaceId, c);
      return c <= 50;
    });
    store.save();
  }

  return run;
}

// ----------------------------------------------------------------------------
// 6. Node-Level Preview (Isolated Temp Artifacts, Zero Source Mutation)
// ----------------------------------------------------------------------------

export async function previewPipelineNode(
  workspaceId: string,
  pipelineId: string,
  targetNodeId: string,
  sampleLimit = 25
): Promise<PipelineNodePreviewResult> {
  const started = performance.now();
  const pipe = getPipeline(workspaceId, pipelineId);
  if (!pipe) throw new Error('Pipeline not found.');

  const validation = validatePipelineGraph(pipe.nodes, pipe.edges);
  if (!validation.valid) {
    throw new Error(`Cannot preview invalid pipeline: ${validation.issues.filter((i) => i.severity === 'error').map((i) => i.message).join('; ')}`);
  }

  const nodeMap = new Map(pipe.nodes.map((n) => [n.id, n]));
  if (!nodeMap.has(targetNodeId)) throw new Error(`Node "${targetNodeId}" not found in pipeline.`);

  // Find minimal ancestor subgraph reaching targetNodeId
  const incomingByNode = new Map<string, PipelineEdge[]>();
  for (const n of pipe.nodes) incomingByNode.set(n.id, []);
  for (const e of pipe.edges) incomingByNode.get(e.target)?.push(e);

  const ancestors = new Set<string>([targetNodeId]);
  const stack = [targetNodeId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const e of incomingByNode.get(cur) || []) {
      if (!ancestors.has(e.source)) {
        ancestors.add(e.source);
        stack.push(e.source);
      }
    }
  }

  const execOrder = validation.topologicalOrder.filter((id) => ancestors.has(id));
  const stageSchema = `_wt_pipe_prev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const relationByNode = new Map<string, string>();
  const cappedSample = Math.min(100, Math.max(1, sampleLimit));

  await executeStatement(workspaceId, `CREATE SCHEMA IF NOT EXISTS ${quoteIdent(stageSchema)}`);
  try {
    let inputSchema: { name: string; type: string }[] = [];
    let outputSchema: { name: string; type: string }[] = [];
    let inputRowCount = 0;
    let outputRowCount = 0;
    let warnings: string[] = [];
    let primaryInRel: string | undefined;

    for (const nodeId of execOrder) {
      const node = nodeMap.get(nodeId)!;
      const inputs = (incomingByNode.get(nodeId) || []).map((e) => ({
        port: e.targetPort || 'in',
        relation: relationByNode.get(e.source)!,
        sourceNodeId: e.source
      }));

      if (nodeId === targetNodeId && inputs[0]) {
        primaryInRel = inputs[0].relation;
        inputSchema = await describeRelation(workspaceId, primaryInRel);
      }

      const res = await executeSingleNode(workspaceId, stageSchema, node, inputs, false);
      relationByNode.set(nodeId, res.outputRelation);

      if (nodeId === targetNodeId) {
        inputRowCount = res.inputRowCount;
        outputRowCount = res.outputRowCount;
        outputSchema = res.outputSchema;
        warnings = res.warnings;
      }
    }

    const outRel = relationByNode.get(targetNodeId)!;
    if (inputSchema.length === 0) inputSchema = outputSchema;

    const inSet = new Set(inputSchema.map((c) => c.name));
    const outSet = new Set(outputSchema.map((c) => c.name));
    const addedColumns = outputSchema.map((c) => c.name).filter((c) => !inSet.has(c));
    const removedColumns = inputSchema.map((c) => c.name).filter((c) => !outSet.has(c));

    // Compute null delta for shared columns (bounded to first 12 columns for speed)
    const nullChanges: { column: string; before: number; after: number }[] = [];
    if (primaryInRel) {
      const shared = outputSchema.map((c) => c.name).filter((c) => inSet.has(c)).slice(0, 12);
      for (const col of shared) {
        const [bRes, aRes] = await Promise.all([
          runRawSql(workspaceId, `SELECT COUNT(*) FILTER (WHERE ${quoteIdent(col)} IS NULL) AS c FROM ${primaryInRel}`, { maxRows: 1 }),
          runRawSql(workspaceId, `SELECT COUNT(*) FILTER (WHERE ${quoteIdent(col)} IS NULL) AS c FROM ${outRel}`, { maxRows: 1 })
        ]);
        const before = Number(bRes.rows[0]?.c ?? 0);
        const after = Number(aRes.rows[0]?.c ?? 0);
        if (before !== after) nullChanges.push({ column: col, before, after });
      }
    }

    const sampleRes = await runRawSql(workspaceId, `SELECT * FROM ${outRel} LIMIT ${cappedSample}`, { maxRows: cappedSample });

    return {
      pipelineId,
      nodeId: targetNodeId,
      nodeType: nodeMap.get(targetNodeId)!.type,
      inputRowCount,
      outputRowCount,
      rowDelta: outputRowCount - inputRowCount,
      inputSchema,
      outputSchema,
      addedColumns,
      removedColumns,
      nullChanges,
      warnings,
      sampleRows: sampleRes.rows,
      durationMs: Math.round((performance.now() - started) * 10) / 10
    };
  } finally {
    await executeStatement(workspaceId, `DROP SCHEMA IF EXISTS ${quoteIdent(stageSchema)} CASCADE`).catch(() => undefined);
  }
}

// ----------------------------------------------------------------------------
// 7. Part E — Autopilot DAG Pipeline Generator
// ----------------------------------------------------------------------------

export async function generateAutopilotPipeline(
  workspaceId: string,
  tableName: string,
  options: { outputTable?: string; user?: string } = {}
): Promise<{
  pipeline: PipelineDefinition;
  validation: PipelineValidationResult;
  explanations: { nodeId: string; label: string; reason: string; destructive: boolean }[];
}> {
  const [profile, audit] = await Promise.all([
    runTableDeepProfile(workspaceId, tableName, { mode: 'auto' }),
    runWorkspaceHealthAudit(workspaceId, tableName)
  ]);
  const rules = listValidationRules(workspaceId, tableName).filter((r) => r.enabled);

  const nodes: PipelineNode[] = [];
  const edges: PipelineEdge[] = [];
  const explanations: { nodeId: string; label: string; reason: string; destructive: boolean }[] = [];

  let x = 40;
  const y = 120;
  const stepX = 240;

  const addNode = (node: Omit<PipelineNode, 'position'>, reason: string, prevId?: string): string => {
    nodes.push({ ...node, position: { x, y } });
    x += stepX;
    if (prevId) {
      edges.push({ id: `e_${prevId}_${node.id}`, source: prevId, target: node.id, targetPort: 'in' });
    }
    explanations.push({ nodeId: node.id, label: node.label, reason, destructive: Boolean(node.destructive) });
    return node.id;
  };

  let prev = addNode(
    { id: 'src_1', type: 'source_table', label: `Source: ${tableName}`, config: { tableName }, destructive: false },
    `Reads immutable source "${tableName}" (${profile.totalRows.toLocaleString()} rows, ${profile.columnCount} columns).`
  );

  prev = addNode(
    { id: 'prof_1', type: 'profile', label: 'Baseline Profile', config: {}, destructive: false },
    `Captures distribution metrics (completeness ${profile.completenessPct}%, ${profile.piiColumns.length} PII column(s)).`,
    prev
  );

  // Dedupe node if exact duplicates detected
  if (profile.duplicateRowCount > 0) {
    prev = addNode(
      { id: 'dedupe_1', type: 'dedupe', label: 'Remove Exact Duplicates', config: { keys: [] }, destructive: true },
      `Detected ${profile.duplicateRowCount} exact duplicate row(s). Marked destructive for human approval.`,
      prev
    );
  }

  // Normalize text for columns with leading/trailing spaces
  let normIdx = 1;
  for (const col of profile.columns) {
    if ((col.textLength?.leadingTrailingSpaceCount ?? 0) > 0 && normIdx <= 3) {
      prev = addNode(
        {
          id: `norm_${normIdx}`,
          type: 'normalize_text',
          label: `Trim "${col.name}"`,
          config: { column: col.name, mode: 'trim' },
          destructive: false
        },
        `Column "${col.name}" has ${col.textLength!.leadingTrailingSpaceCount} value(s) with padded whitespace.`,
        prev
      );
      normIdx++;
    }
  }

  // Validation gate if workspace has rules on this table
  if (rules.length > 0) {
    prev = addNode(
      { id: 'val_1', type: 'validate', label: `Validate (${rules.length} rules)`, config: { tableName }, destructive: false },
      `Enforces ${rules.length} active workspace validation rule(s) before publishing.`,
      prev
    );
  }

  const outName = options.outputTable || `${tableName}_prepared`;
  addNode(
    { id: 'out_1', type: 'output_table', label: `Output: ${outName}`, config: { tableName: outName }, destructive: false },
    `Atomically publishes prepared dataset "${outName}" with full SourceVault lineage (audit score baseline: ${audit.overallScore}/100).`,
    prev
  );

  const pipeline = await createPipeline(workspaceId, {
    name: `Autopilot Prep — ${tableName}`,
    description: `Auto-generated from Deep Profile & WonderPrep Audit (${audit.totalFindings} finding(s)). Review and approve before running.`,
    nodes,
    edges,
    origin: 'autopilot',
    user: options.user
  });

  const validation = validatePipelineGraph(pipeline.nodes, pipeline.edges);
  return { pipeline, validation, explanations };
}
