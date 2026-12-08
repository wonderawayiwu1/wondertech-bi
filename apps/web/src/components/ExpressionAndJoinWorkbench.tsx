import React, { useEffect, useState } from 'react';
import {
  Calculator,
  GitMerge,
  Play,
  Eye,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Plus,
  Trash2,
  Sparkles
} from 'lucide-react';
import type {
  ExpressionPreviewResult,
  JoinAnalysisResult,
  JoinKeyPair,
  JoinTypeOption,
  TableSchema
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalToast } from '../lib/swal';

// ============================================================================
// Phase 3A — Safe AST Expression Builder & Preview Panel
// ============================================================================

const EXAMPLE_TEMPLATES = [
  { label: 'IF Margin', expr: 'IF(revenue > 0, ROUND((revenue - cost) / revenue * 100, 2), 0)' },
  { label: 'CASE Tier', expr: "CASE WHEN amount >= 1000 THEN 'Enterprise' WHEN amount >= 250 THEN 'Mid-Market' ELSE 'SMB' END" },
  { label: 'COALESCE', expr: "COALESCE(TRIM(UPPER(status)), 'UNKNOWN')" },
  { label: 'Date Diff', expr: "DATE_DIFF('day', order_date, ship_date)" }
];

export const SafeExpressionBuilderPanel: React.FC<{
  workspaceId: string;
  table: TableSchema;
  onDataChanged: () => Promise<void>;
}> = ({ workspaceId, table, onDataChanged }) => {
  const [outputColumn, setOutputColumn] = useState('calc_metric');
  const [expression, setExpression] = useState('');
  const [preview, setPreview] = useState<ExpressionPreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  const runPreview = async () => {
    if (!expression.trim()) {
      swalToast('Enter an expression to validate and preview', 'warning');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<ExpressionPreviewResult>(
        `/api/v1/workspaces/${workspaceId}/prep/expressions/preview`,
        {
          method: 'POST',
          body: JSON.stringify({
            tableName: table.name,
            outputColumnName: outputColumn.trim() || 'calc_metric',
            expression: expression.trim(),
            sampleLimit: 20
          })
        }
      );
      setPreview(res);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Expression preview failed', 'error');
    } finally {
      setLoading(false);
    }
  };

  const applyCalculatedColumn = async () => {
    if (!preview?.valid || !preview.compiledSql) {
      swalToast('Validate and preview a valid expression first', 'warning');
      return;
    }
    setApplying(true);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/transform`, {
        method: 'POST',
        body: JSON.stringify({
          type: 'calculated_column',
          table: table.name,
          newColumn: outputColumn.trim() || 'calc_metric',
          expression: preview.compiledSql,
          _label: `AST Calculated Column: ${outputColumn.trim() || 'calc_metric'}`
        })
      });
      await onDataChanged();
      swalToast(`Added calculated column "${outputColumn.trim()}"`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to apply calculated column', 'error');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calculator className="w-4 h-4 text-indigo-500" />
          <h3 className="text-sm font-bold">Safe AST Expression Builder — {table.name}</h3>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLE_TEMPLATES.map((t) => (
            <button
              key={t.label}
              type="button"
              onClick={() => setExpression(t.expr)}
              className="px-2 py-1 rounded-md text-[11px] bg-slate-100 dark:bg-slate-800 hover:bg-indigo-500/15 hover:text-indigo-500 cursor-pointer"
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Column reference pills */}
      <div className="flex flex-wrap gap-1.5 items-center text-[11px]">
        <span className="text-slate-400 font-semibold">Columns:</span>
        {table.columns.slice(0, 20).map((c) => (
          <button
            key={c.name}
            type="button"
            onClick={() => setExpression((prev) => `${prev}${prev && !prev.endsWith(' ') && !prev.endsWith('(') ? ' ' : ''}${c.name}`)}
            className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono hover:bg-indigo-500/20 cursor-pointer"
            title={`Type: ${c.type}`}
          >
            {c.name} <span className="text-slate-400 text-[10px]">({c.type})</span>
          </button>
        ))}
      </div>

      <div className="grid md:grid-cols-4 gap-3 text-xs">
        <div>
          <label className="block text-[11px] font-semibold text-slate-400 mb-1">Output Column Name</label>
          <input
            type="text"
            value={outputColumn}
            onChange={(e) => setOutputColumn(e.target.value)}
            className="w-full px-2.5 py-2 rounded-lg font-mono bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          />
        </div>
        <div className="md:col-span-3">
          <label className="block text-[11px] font-semibold text-slate-400 mb-1">
            Safe Expression (Arithmetic, IF, CASE WHEN, COALESCE, NULLIF, ROUND, CONCAT, DATE_DIFF, EXTRACT, CAST)
          </label>
          <textarea
            rows={2}
            value={expression}
            onChange={(e) => setExpression(e.target.value)}
            placeholder="e.g. IF(quantity > 0, ROUND(revenue / quantity, 2), NULL)"
            className="w-full px-3 py-2 rounded-lg font-mono text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runPreview()}
          disabled={loading}
          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Eye className="w-3.5 h-3.5" />
          {loading ? 'Validating…' : 'Validate & Preview on Real Data'}
        </button>
        <button
          type="button"
          onClick={() => void applyCalculatedColumn()}
          disabled={applying || !preview?.valid}
          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Sparkles className="w-3.5 h-3.5" />
          {applying ? 'Applying…' : 'Apply Calculated Column'}
        </button>
      </div>

      {preview && (
        <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {preview.valid ? (
              <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> AST Valid · Output Type: {preview.inferredType.toUpperCase()}
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400 font-bold inline-flex items-center gap-1">
                <XCircle className="w-3.5 h-3.5" /> Validation Failed ({preview.errors.length} error(s))
              </span>
            )}
            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-mono">
              {preview.mode.toUpperCase()} ({preview.evaluatedRows.toLocaleString()} / {preview.totalRows.toLocaleString()} rows)
            </span>
            {preview.valid && (
              <span className="text-[11px] text-slate-400">
                NULLs: <strong>{preview.nullCount.toLocaleString()}</strong> ({preview.nullPercent}%) · Refs:{' '}
                <span className="font-mono">{preview.referencedColumns.join(', ') || 'none'}</span>
              </span>
            )}
          </div>

          {preview.errors.length > 0 && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 space-y-1 text-xs text-rose-700 dark:text-rose-300">
              {preview.errors.map((e, i) => (
                <div key={i}>
                  <strong>[{e.code}]</strong> {e.message}
                </div>
              ))}
            </div>
          )}

          {preview.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1 text-xs text-amber-700 dark:text-amber-300">
              {preview.warnings.map((w, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {w}
                </div>
              ))}
            </div>
          )}

          {preview.valid && preview.sampleRows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-[11px] font-mono">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-400">
                  <tr>
                    {Object.keys(preview.sampleRows[0].input).map((k) => (
                      <th key={k} className="text-left px-2.5 py-1.5">{k}</th>
                    ))}
                    <th className="text-left px-2.5 py-1.5 text-indigo-500 font-bold">→ {preview.outputColumnName}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {preview.sampleRows.slice(0, 12).map((row, idx) => (
                    <tr key={idx}>
                      {Object.values(row.input).map((v, j) => (
                        <td key={j} className="px-2.5 py-1.5">{v === null || v === undefined ? 'NULL' : String(v)}</td>
                      ))}
                      <td className="px-2.5 py-1.5 font-bold text-indigo-600 dark:text-indigo-400">
                        {row.output === null || row.output === undefined ? 'NULL' : String(row.output)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Phase 3B — Join Intelligence & Pre-Execution Analysis Panel
// ============================================================================

export const JoinIntelligencePanel: React.FC<{
  workspaceId: string;
  tables: TableSchema[];
  selectedTable: string;
  onDataChanged: () => Promise<void>;
}> = ({ workspaceId, tables, selectedTable, onDataChanged }) => {
  const [leftTable, setLeftTable] = useState(selectedTable || tables[0]?.name || '');
  const [rightTable, setRightTable] = useState(tables[1]?.name || tables[0]?.name || '');
  const [joinType, setJoinType] = useState<JoinTypeOption>('LEFT');
  const [keys, setKeys] = useState<JoinKeyPair[]>([{ leftColumn: '', rightColumn: '' }]);
  const [castKeysToVarchar, setCastKeysToVarchar] = useState(false);
  const [outputTable, setOutputTable] = useState('');
  const [confirmFanOut, setConfirmFanOut] = useState(false);
  const [analysis, setAnalysis] = useState<JoinAnalysisResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);

  const leftSchema = tables.find((t) => t.name === leftTable);
  const rightSchema = tables.find((t) => t.name === rightTable);

  useEffect(() => {
    if (selectedTable && !leftTable) setLeftTable(selectedTable);
  }, [selectedTable, leftTable]);

  const runAnalysis = async () => {
    setLoading(true);
    setConfirmFanOut(false);
    try {
      const res = await apiFetch<JoinAnalysisResult>(`/api/v1/workspaces/${workspaceId}/prep/joins/analyze`, {
        method: 'POST',
        body: JSON.stringify({
          leftTable,
          rightTable,
          joinType,
          keys: joinType === 'CROSS' ? [] : keys.filter((k) => k.leftColumn && k.rightColumn),
          castKeysToVarchar
        })
      });
      setAnalysis(res);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Join analysis failed', 'error');
    } finally {
      setLoading(false);
    }
  };

  const executeJoin = async () => {
    if (!analysis) return;
    if (analysis.requiresConfirmation && !confirmFanOut) {
      swalToast('Confirm the fan-out / CROSS JOIN warning checkbox before executing', 'warning');
      return;
    }
    setExecuting(true);
    try {
      const res = await apiFetch<{ outputTable: string; rowCount: number }>(
        `/api/v1/workspaces/${workspaceId}/prep/joins/execute`,
        {
          method: 'POST',
          body: JSON.stringify({
            leftTable,
            rightTable,
            joinType,
            keys: joinType === 'CROSS' ? [] : keys.filter((k) => k.leftColumn && k.rightColumn),
            castKeysToVarchar,
            confirmFanOut,
            outputTable: outputTable.trim() || `${leftTable}_${rightTable}_joined`
          })
        }
      );
      await onDataChanged();
      swalToast(`Created "${res.outputTable}" (${res.rowCount.toLocaleString()} rows)`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Join execution failed', 'error');
    } finally {
      setExecuting(false);
    }
  };

  const riskBadge = (risk: JoinAnalysisResult['fanOutRisk']) => {
    if (risk === 'critical' || risk === 'high') return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30';
    if (risk === 'medium' || risk === 'low') return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30';
    return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
  };

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitMerge className="w-4 h-4 text-indigo-500" />
          <h3 className="text-sm font-bold">Join Intelligence & Pre-Execution Diagnostics</h3>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 text-xs">
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Left Dataset</label>
          <select
            value={leftTable}
            onChange={(e) => setLeftTable(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          >
            {tables.map((t) => (
              <option key={t.name} value={t.name}>{t.name} ({t.rowCount.toLocaleString()})</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Join Type</label>
          <select
            value={joinType}
            onChange={(e) => setJoinType(e.target.value as JoinTypeOption)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          >
            <option value="LEFT">LEFT JOIN</option>
            <option value="INNER">INNER JOIN</option>
            <option value="RIGHT">RIGHT JOIN</option>
            <option value="FULL">FULL OUTER JOIN</option>
            <option value="CROSS">CROSS JOIN (Requires Confirmation)</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Right Dataset</label>
          <select
            value={rightTable}
            onChange={(e) => setRightTable(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          >
            {tables.map((t) => (
              <option key={t.name} value={t.name}>{t.name} ({t.rowCount.toLocaleString()})</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Output Table Name</label>
          <input
            type="text"
            value={outputTable}
            onChange={(e) => setOutputTable(e.target.value)}
            placeholder={`${leftTable}_${rightTable}_joined`}
            className="w-full px-2.5 py-1.5 rounded-lg font-mono bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          />
        </div>
      </div>

      {/* Composite Join Keys */}
      {joinType !== 'CROSS' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-400">Join Keys (Composite Keys Supported)</span>
            <button
              type="button"
              onClick={() => setKeys((prev) => [...prev, { leftColumn: '', rightColumn: '' }])}
              className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" /> Add Composite Key
            </button>
          </div>
          {keys.map((k, idx) => (
            <div key={idx} className="flex items-center gap-2 text-xs">
              <select
                value={k.leftColumn}
                onChange={(e) =>
                  setKeys((prev) => prev.map((x, i) => (i === idx ? { ...x, leftColumn: e.target.value } : x)))
                }
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="">Left key column…</option>
                {(leftSchema?.columns || []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
                ))}
              </select>
              <span className="font-mono text-slate-400">=</span>
              <select
                value={k.rightColumn}
                onChange={(e) =>
                  setKeys((prev) => prev.map((x, i) => (i === idx ? { ...x, rightColumn: e.target.value } : x)))
                }
                className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="">Right key column…</option>
                {(rightSchema?.columns || []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
                ))}
              </select>
              {keys.length > 1 && (
                <button
                  type="button"
                  onClick={() => setKeys((prev) => prev.filter((_, i) => i !== idx))}
                  className="p-1.5 text-slate-400 hover:text-rose-500 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
          <label className="inline-flex items-center gap-2 text-xs text-slate-500 cursor-pointer">
            <input
              type="checkbox"
              checked={castKeysToVarchar}
              onChange={(e) => setCastKeysToVarchar(e.target.checked)}
            />
            Explicitly cast mismatched join keys to text (VARCHAR)
          </label>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runAnalysis()}
          disabled={loading}
          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Eye className="w-3.5 h-3.5" />
          {loading ? 'Analyzing Join…' : 'Analyze Join & Predict Output'}
        </button>
      </div>

      {analysis && (
        <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-bold uppercase">
              {analysis.cardinality}
            </span>
            <span className={`px-2.5 py-0.5 rounded-full border font-bold uppercase ${riskBadge(analysis.fanOutRisk)}`}>
              Fan-Out Risk: {analysis.fanOutRisk} ({analysis.fanOutMultiplier}×)
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">
              {analysis.mode.toUpperCase()}
            </span>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-300">{analysis.explanation}</p>

          <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Expected Output</div>
              <div className="text-base font-black">{analysis.expectedOutputRows.toLocaleString()}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Matched Rows</div>
              <div className="text-base font-bold text-emerald-500">{analysis.matchedOutputRows.toLocaleString()}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Unmatched Left</div>
              <div className="text-base font-bold text-amber-500">{analysis.unmatchedLeftRows.toLocaleString()}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Unmatched Right</div>
              <div className="text-base font-bold text-amber-500">{analysis.unmatchedRightRows.toLocaleString()}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Duplicate Expansion</div>
              <div className="text-base font-bold text-rose-500">+{analysis.duplicateExpansionRows.toLocaleString()}</div>
            </div>
          </div>

          {analysis.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1 text-xs text-amber-700 dark:text-amber-300">
              {analysis.warnings.map((w, i) => (
                <div key={i} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {analysis.requiresConfirmation && (
            <label className="flex items-center gap-2 p-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-xs font-semibold text-rose-700 dark:text-rose-300 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmFanOut}
                onChange={(e) => setConfirmFanOut(e.target.checked)}
              />
              I understand this join multiplies rows ({analysis.fanOutMultiplier}×) and confirm execution.
            </label>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void executeJoin()}
              disabled={executing || (analysis.requiresConfirmation && !confirmFanOut)}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {executing ? 'Executing Join…' : 'Approve & Execute Join'}
            </button>
          </div>

          {analysis.previewRows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-[11px] font-mono">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-400">
                  <tr>
                    {analysis.previewColumns.map((c) => (
                      <th key={c.name} className="text-left px-2.5 py-1.5">{c.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {analysis.previewRows.slice(0, 10).map((r, idx) => (
                    <tr key={idx}>
                      {analysis.previewColumns.map((c) => (
                        <td key={c.name} className="px-2.5 py-1.5 truncate max-w-[160px]">
                          {r[c.name] === null || r[c.name] === undefined ? 'NULL' : String(r[c.name])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
