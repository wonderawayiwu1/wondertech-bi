import type {
  ValidationRule,
  ValidationRuleConfig,
  ValidationRuleResult,
  ValidationRuleSeverity,
  ValidationRuleType,
  ValidationRunReport
} from '@wondertech/shared';
import { countSqlStatements, escapeSqlLiteral, quoteIdent, runRawSql } from './duckdb.js';
import { newId, store } from './store.js';

// ============================================================================
// WonderPrep Phase 2 — User-Defined Data Validation Rules Engine
// ============================================================================

const ALLOWED_OPERATORS = new Set(['=', '!=', '>', '>=', '<', '<=']);
const FORBIDDEN_EXPR_RE = /\b(SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|COPY|EXPORT|IMPORT|PRAGMA|CALL|INSTALL|LOAD|READ_CSV|READ_PARQUET|READ_JSON|HTTPFS)\b/i;

export interface CreateValidationRuleInput {
  name: string;
  description?: string;
  tableName: string;
  columnName?: string;
  ruleType: ValidationRuleType;
  severity?: ValidationRuleSeverity;
  enabled?: boolean;
  config?: ValidationRuleConfig;
}

export function listValidationRules(workspaceId: string, tableName?: string): ValidationRule[] {
  const all = (store.data.validationRules || []).filter((r) => r.workspaceId === workspaceId);
  if (!tableName) return all;
  return all.filter((r) => r.tableName === tableName);
}

export function createValidationRule(workspaceId: string, input: CreateValidationRuleInput): ValidationRule {
  if (!input.name?.trim()) throw new Error('Validation rule name is required.');
  if (!input.tableName?.trim()) throw new Error('Target tableName is required.');
  if (!input.ruleType) throw new Error('Validation ruleType is required.');

  const needsColumn: ValidationRuleType[] = [
    'not_null',
    'unique',
    'range',
    'allowed_values',
    'regex',
    'cross_column',
    'referential_integrity'
  ];
  if (needsColumn.includes(input.ruleType) && !input.columnName?.trim()) {
    throw new Error(`Rule type "${input.ruleType}" requires a columnName.`);
  }

  const now = new Date().toISOString();
  const rule: ValidationRule = {
    id: newId('vrule'),
    workspaceId,
    name: input.name.trim(),
    description: input.description?.trim() || undefined,
    tableName: input.tableName.trim(),
    columnName: input.columnName?.trim() || undefined,
    ruleType: input.ruleType,
    severity: input.severity === 'warning' ? 'warning' : 'error',
    enabled: input.enabled !== false,
    config: input.config || {},
    createdAt: now,
    updatedAt: now
  };

  if (!Array.isArray(store.data.validationRules)) store.data.validationRules = [];
  store.data.validationRules.push(rule);
  store.save();
  return rule;
}

export function updateValidationRule(
  workspaceId: string,
  ruleId: string,
  patch: Partial<CreateValidationRuleInput>
): ValidationRule | null {
  const rule = (store.data.validationRules || []).find((r) => r.workspaceId === workspaceId && r.id === ruleId);
  if (!rule) return null;
  if (patch.name !== undefined && patch.name.trim()) rule.name = patch.name.trim();
  if (patch.description !== undefined) rule.description = patch.description.trim() || undefined;
  if (patch.tableName !== undefined && patch.tableName.trim()) rule.tableName = patch.tableName.trim();
  if (patch.columnName !== undefined) rule.columnName = patch.columnName.trim() || undefined;
  if (patch.ruleType !== undefined) rule.ruleType = patch.ruleType;
  if (patch.severity !== undefined) rule.severity = patch.severity === 'warning' ? 'warning' : 'error';
  if (patch.enabled !== undefined) rule.enabled = Boolean(patch.enabled);
  if (patch.config !== undefined) rule.config = patch.config;
  rule.updatedAt = new Date().toISOString();
  store.save();
  return rule;
}

export function deleteValidationRule(workspaceId: string, ruleId: string): boolean {
  const before = (store.data.validationRules || []).length;
  store.data.validationRules = (store.data.validationRules || []).filter(
    (r) => !(r.workspaceId === workspaceId && r.id === ruleId)
  );
  if (store.data.validationRules.length !== before) {
    store.save();
    return true;
  }
  return false;
}

export function listValidationRuns(workspaceId: string, limit = 20): ValidationRunReport[] {
  return (store.data.validationRuns || [])
    .filter((r) => r.workspaceId === workspaceId)
    .slice(0, limit);
}

/**
 * Compile a ValidationRule into a read-only DuckDB query returning every failing row.
 */
async function buildFailingRowsSql(workspaceId: string, rule: ValidationRule): Promise<string> {
  const qt = quoteIdent(rule.tableName);
  const qc = rule.columnName ? quoteIdent(rule.columnName) : '';
  const cfg = rule.config || {};

  switch (rule.ruleType) {
    case 'not_null':
      if (!qc) throw new Error('not_null rule requires columnName.');
      return `SELECT * FROM ${qt} WHERE ${qc} IS NULL`;

    case 'unique':
      if (!qc) throw new Error('unique rule requires columnName.');
      return `SELECT * FROM (SELECT *, COUNT(*) OVER (PARTITION BY ${qc}) AS _wt_dup_cnt FROM ${qt}) WHERE ${qc} IS NOT NULL AND _wt_dup_cnt > 1`;

    case 'range': {
      if (!qc) throw new Error('range rule requires columnName.');
      const hasMin = typeof cfg.min === 'number' && Number.isFinite(cfg.min);
      const hasMax = typeof cfg.max === 'number' && Number.isFinite(cfg.max);
      if (!hasMin && !hasMax) throw new Error('range rule requires at least min or max.');
      const conds: string[] = [`TRY_CAST(${qc} AS DOUBLE) IS NULL`];
      if (hasMin) conds.push(`TRY_CAST(${qc} AS DOUBLE) < ${cfg.min}`);
      if (hasMax) conds.push(`TRY_CAST(${qc} AS DOUBLE) > ${cfg.max}`);
      return `SELECT * FROM ${qt} WHERE ${qc} IS NOT NULL AND (${conds.join(' OR ')})`;
    }

    case 'allowed_values': {
      if (!qc) throw new Error('allowed_values rule requires columnName.');
      const allowed = Array.isArray(cfg.allowedValues) ? cfg.allowedValues.map(String) : [];
      if (allowed.length === 0) throw new Error('allowed_values rule requires a non-empty allowedValues list.');
      const sqlList = allowed.map((v) => escapeSqlLiteral(v)).join(', ');
      return `SELECT * FROM ${qt} WHERE ${qc} IS NOT NULL AND CAST(${qc} AS VARCHAR) NOT IN (${sqlList})`;
    }

    case 'regex': {
      if (!qc) throw new Error('regex rule requires columnName.');
      const pattern = (cfg.pattern || '').trim();
      if (!pattern) throw new Error('regex rule requires a non-empty regex pattern.');
      return `SELECT * FROM ${qt} WHERE ${qc} IS NOT NULL AND NOT regexp_matches(CAST(${qc} AS VARCHAR), ${escapeSqlLiteral(pattern)})`;
    }

    case 'cross_column': {
      if (!qc) throw new Error('cross_column rule requires columnName.');
      const compareCol = (cfg.compareColumn || '').trim();
      const op = (cfg.operator || '').trim();
      if (!compareCol) throw new Error('cross_column rule requires config.compareColumn.');
      if (!ALLOWED_OPERATORS.has(op)) throw new Error(`Unsupported cross_column operator "${op}".`);
      const qComp = quoteIdent(compareCol);
      return `SELECT * FROM ${qt} WHERE ${qc} IS NOT NULL AND ${qComp} IS NOT NULL AND NOT (${qc} ${op} ${qComp})`;
    }

    case 'row_expression': {
      const expr = (cfg.expression || '').trim();
      if (!expr) throw new Error('row_expression rule requires config.expression.');
      if (expr.includes(';') || FORBIDDEN_EXPR_RE.test(expr)) {
        throw new Error('row_expression cannot contain subqueries, DDL/DML, or file/network functions.');
      }
      const sql = `SELECT * FROM ${qt} WHERE NOT (${expr}) OR (${expr}) IS NULL`;
      const stmts = await countSqlStatements(workspaceId, sql);
      if (stmts !== 1) throw new Error('row_expression must compile to a single SQL statement.');
      return sql;
    }

    case 'referential_integrity': {
      if (!qc) throw new Error('referential_integrity rule requires columnName.');
      const refTable = (cfg.refTable || '').trim();
      const refColumn = (cfg.refColumn || '').trim();
      if (!refTable || !refColumn) {
        throw new Error('referential_integrity rule requires config.refTable and config.refColumn.');
      }
      const qRefT = quoteIdent(refTable);
      const qRefC = quoteIdent(refColumn);
      return `SELECT * FROM ${qt} WHERE ${qc} IS NOT NULL AND CAST(${qc} AS VARCHAR) NOT IN (SELECT CAST(${qRefC} AS VARCHAR) FROM ${qRefT} WHERE ${qRefC} IS NOT NULL)`;
    }

    default:
      throw new Error(`Unsupported validation ruleType "${String(rule.ruleType)}".`);
  }
}

export async function evaluateValidationRule(
  workspaceId: string,
  rule: ValidationRule,
  sampleLimit = 25
): Promise<ValidationRuleResult> {
  const started = performance.now();
  try {
    const qt = quoteIdent(rule.tableName);
    const totalRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qt}`, { maxRows: 1 });
    const totalRows = Number(totalRes.rows[0]?.cnt ?? 0);

    const failingSql = await buildFailingRowsSql(workspaceId, rule);
    const countRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM (${failingSql}) AS _vf`, { maxRows: 1 });
    const failedRows = Number(countRes.rows[0]?.cnt ?? 0);
    const passedRows = Math.max(0, totalRows - failedRows);
    const passRatePct = totalRows > 0 ? Math.round((passedRows / totalRows) * 10000) / 100 : 100;

    let sampleFailedRows: Record<string, unknown>[] = [];
    if (failedRows > 0 && sampleLimit > 0) {
      const sampleRes = await runRawSql(workspaceId, `SELECT * FROM (${failingSql}) AS _vf LIMIT ${sampleLimit}`, {
        maxRows: sampleLimit
      });
      sampleFailedRows = sampleRes.rows.map((r) => {
        const clean = { ...r };
        delete clean._wt_dup_cnt;
        return clean;
      });
    }

    return {
      ruleId: rule.id,
      ruleName: rule.name,
      tableName: rule.tableName,
      columnName: rule.columnName,
      ruleType: rule.ruleType,
      severity: rule.severity,
      status: failedRows === 0 ? 'passed' : 'failed',
      totalRows,
      failedRows,
      passedRows,
      passRatePct,
      sampleFailedRows,
      executedSql: failingSql,
      durationMs: Math.round((performance.now() - started) * 10) / 10
    };
  } catch (err) {
    return {
      ruleId: rule.id,
      ruleName: rule.name,
      tableName: rule.tableName,
      columnName: rule.columnName,
      ruleType: rule.ruleType,
      severity: rule.severity,
      status: 'error',
      totalRows: 0,
      failedRows: 0,
      passedRows: 0,
      passRatePct: 0,
      errorMessage: err instanceof Error ? err.message : String(err),
      sampleFailedRows: [],
      durationMs: Math.round((performance.now() - started) * 10) / 10
    };
  }
}

export async function runValidationSuite(
  workspaceId: string,
  options: { tableName?: string; ruleIds?: string[]; sampleLimit?: number; persistHistory?: boolean } = {}
): Promise<ValidationRunReport> {
  const started = performance.now();
  let rules = listValidationRules(workspaceId, options.tableName).filter((r) => r.enabled);
  if (options.ruleIds && options.ruleIds.length > 0) {
    const idSet = new Set(options.ruleIds);
    rules = listValidationRules(workspaceId, options.tableName).filter((r) => idSet.has(r.id));
  }

  const results: ValidationRuleResult[] = [];
  for (const rule of rules) {
    results.push(await evaluateValidationRule(workspaceId, rule, options.sampleLimit ?? 25));
  }

  let passedRules = 0;
  let failedErrorRules = 0;
  let failedWarningRules = 0;
  let erroredRules = 0;

  for (const res of results) {
    if (res.status === 'passed') passedRules++;
    else if (res.status === 'error') erroredRules++;
    else if (res.severity === 'error') failedErrorRules++;
    else failedWarningRules++;
  }

  const overallStatus: ValidationRunReport['overallStatus'] =
    failedErrorRules > 0 || erroredRules > 0 ? 'failed' : failedWarningRules > 0 ? 'warning' : 'passed';

  const report: ValidationRunReport = {
    id: newId('vrun'),
    workspaceId,
    tableName: options.tableName,
    executedAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - started) * 10) / 10,
    totalRules: results.length,
    passedRules,
    failedErrorRules,
    failedWarningRules,
    erroredRules,
    overallStatus,
    results
  };

  if (options.persistHistory !== false) {
    if (!Array.isArray(store.data.validationRuns)) store.data.validationRuns = [];
    // Keep only compact summary + up to 5 sample rows per rule in persisted history
    const compactReport: ValidationRunReport = {
      ...report,
      results: report.results.map((r) => ({ ...r, sampleFailedRows: r.sampleFailedRows.slice(0, 5) }))
    };
    store.data.validationRuns.unshift(compactReport);
    // Cap history per workspace to 50 runs
    const wsSeen = new Map<string, number>();
    store.data.validationRuns = store.data.validationRuns.filter((run) => {
      const c = (wsSeen.get(run.workspaceId) || 0) + 1;
      wsSeen.set(run.workspaceId, c);
      return c <= 50;
    });
    store.save();
  }

  return report;
}
