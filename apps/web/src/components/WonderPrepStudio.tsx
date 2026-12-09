import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Sparkles,
  Play,
  Eye,
  Undo2,
  Redo2,
  Download,
  RefreshCw,
  CheckCircle2,
  Layers,
  Filter,
  SlidersHorizontal,
  Table2,
  History,
  Wand2,
  X,
  ArrowRight,
  Lock,
  CopyMinus,
  Activity,
  BarChart3,
  ClipboardCheck,
  Calculator,
  GitMerge,
  Workflow
} from 'lucide-react';
import type {
  AnomalyCategory,
  AnomalyFinding,
  DryRunPreviewResult,
  TableSchema,
  WorkspaceHealthAudit
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalConfirm, swalToast } from '../lib/swal';
import { LiveAuditWorkbench } from './LiveAuditWorkbench';
import { SmartEnrichmentWorkbench } from './SmartEnrichmentWorkbench';
import { DeepProfilePanel, ValidationRulesPanel } from './DeepProfileAndRulesPanel';
import { SafeExpressionBuilderPanel, JoinIntelligencePanel } from './ExpressionAndJoinWorkbench';
import { PipelineCanvasPanel } from './PipelineCanvasPanel';
import { StandardizationPanel } from './StandardizationPanel';

interface HistoryState {
  cursor: number;
  canUndo: boolean;
  canRedo: boolean;
  entries: { id: string; table: string; label: string; rowCount?: number; timestamp: string }[];
}

interface WonderPrepStudioProps {
  workspaceId: string;
  tables: TableSchema[];
  selectedTable: string;
  onSelectTable: (table: string) => void;
  historyState: HistoryState;
  onUndo: () => Promise<void>;
  onRedo: () => Promise<void>;
  onRestoreStep: (index: number) => Promise<void>;
  onDataChanged: () => Promise<void>;
}

const CATEGORY_META: Record<AnomalyCategory, { label: string; color: string }> = {
  duplicates: { label: 'Duplicates', color: 'text-rose-500 bg-rose-500/10 border-rose-500/30' },
  missing: { label: 'Missing & Nulls', color: 'text-amber-500 bg-amber-500/10 border-amber-500/30' },
  outliers: { label: 'Outliers & Domain', color: 'text-purple-500 bg-purple-500/10 border-purple-500/30' },
  type_format: { label: 'Types & Formats', color: 'text-sky-500 bg-sky-500/10 border-sky-500/30' },
  text_consistency: { label: 'Text & Typos', color: 'text-indigo-500 bg-indigo-500/10 border-indigo-500/30' },
  temporal: { label: 'Dates & Time', color: 'text-teal-500 bg-teal-500/10 border-teal-500/30' },
  integrity: { label: 'Referential Integrity', color: 'text-orange-500 bg-orange-500/10 border-orange-500/30' },
  schema: { label: 'Schema Hygiene', color: 'text-slate-400 bg-slate-500/10 border-slate-500/30' }
};

export const WonderPrepStudio: React.FC<WonderPrepStudioProps> = ({
  workspaceId,
  tables,
  selectedTable,
  onSelectTable,
  historyState,
  onUndo,
  onRedo,
  onRestoreStep,
  onDataChanged
}) => {
  const [audit, setAudit] = useState<WorkspaceHealthAudit | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scopeAllTables, setScopeAllTables] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [safeOnlyFilter, setSafeOnlyFilter] = useState(false);
  const [quarantineEnabled, setQuarantineEnabled] = useState(true);
  const [selectedFindingIds, setSelectedFindingIds] = useState<string[]>([]);
  const [studioTab, setStudioTab] = useState<'audit' | 'profile' | 'standardize' | 'rules' | 'expressions' | 'joins' | 'pipeline' | 'enrich' | 'clean' | 'reshape' | 'timeline'>('audit');

  // Dry-Run Preview Modal state
  const [dryRun, setDryRun] = useState<{ preview: DryRunPreviewResult; op: Record<string, unknown>; label: string } | null>(null);
  const [dryRunBusy, setDryRunBusy] = useState(false);

  // Interactive Tool States
  const activeSchema = useMemo(() => tables.find((t) => t.name === selectedTable) || tables[0], [tables, selectedTable]);
  const cols = activeSchema?.columns || [];
  const numCols = cols.filter((c) => /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|BIGINT)/i.test(c.type));

  const [dedupeKeys, setDedupeKeys] = useState<string[]>([]);
  const [dedupeStrategy, setDedupeStrategy] = useState<'most_complete' | 'keep_first' | 'keep_last' | 'keep_max' | 'keep_min'>('most_complete');
  const [dedupeOrderCol, setDedupeOrderCol] = useState('');

  const [imputeCol, setImputeCol] = useState('');
  const [imputeStrategy, setImputeStrategy] = useState<'median' | 'mean' | 'mode' | 'forward_fill' | 'backward_fill' | 'zero'>('median');

  const [outlierCol, setOutlierCol] = useState('');
  const [outlierAction, setOutlierAction] = useState<'flag' | 'cap' | 'median' | 'nullify' | 'remove'>('cap');
  const [outlierMethod, setOutlierMethod] = useState<'iqr' | 'mad' | 'percentile'>('iqr');

  const [dateCol, setDateCol] = useState('');
  const [dateHint, setDateHint] = useState<'auto' | 'dmy' | 'mdy' | 'iso'>('auto');

  const [textCol, setTextCol] = useState('');
  const [textCase, setTextCase] = useState<'none' | 'canonical' | 'title' | 'upper' | 'lower'>('canonical');

  const [edgeTop, setEdgeTop] = useState(1);
  const [edgeBottom, setEdgeBottom] = useState(0);

  const [mergeCols, setMergeCols] = useState<string[]>([]);
  const [mergeSep, setMergeSep] = useState(' ');
  const [mergeNewName, setMergeNewName] = useState('combined_field');

  const [binCol, setBinCol] = useState('');
  const [binMethod, setBinMethod] = useState<'quantile' | 'equal_width'>('quantile');
  const [binCount, setBinCount] = useState(4);

  const [scaleCol, setScaleCol] = useState('');
  const [scaleMethod, setScaleMethod] = useState<'minmax' | 'zscore' | 'log'>('minmax');

  const [pivotCol, setPivotCol] = useState('');
  const [pivotValCol, setPivotValCol] = useState('');
  const [unpivotCols, setUnpivotCols] = useState<string[]>([]);

  const loadAudit = async () => {
    setAuditing(true);
    try {
      const q = !scopeAllTables && selectedTable ? `?table=${encodeURIComponent(selectedTable)}` : '';
      const res = await apiFetch<WorkspaceHealthAudit>(`/api/v1/workspaces/${workspaceId}/prep/audit${q}`);
      setAudit(res);
      setSelectedFindingIds(res.tables.flatMap((t) => t.findings).filter((f) => f.autoSafe).map((f) => f.id));
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Audit failed', 'error');
    } finally {
      setAuditing(false);
    }
  };

  useEffect(() => {
    if (tables.length > 0) {
      loadAudit();
    }
  }, [workspaceId, scopeAllTables, selectedTable, tables.length]);

  useEffect(() => {
    if (cols.length > 0) {
      if (!imputeCol || !cols.some((c) => c.name === imputeCol)) setImputeCol(cols[0].name);
      if (!textCol || !cols.some((c) => c.name === textCol)) setTextCol(cols[0].name);
      if (!dateCol || !cols.some((c) => c.name === dateCol)) setDateCol(cols[0].name);
      if (!pivotCol || !cols.some((c) => c.name === pivotCol)) setPivotCol(cols[0].name);
    }
    if (numCols.length > 0) {
      if (!outlierCol || !numCols.some((c) => c.name === outlierCol)) setOutlierCol(numCols[0].name);
      if (!binCol || !numCols.some((c) => c.name === binCol)) setBinCol(numCols[0].name);
      if (!scaleCol || !numCols.some((c) => c.name === scaleCol)) setScaleCol(numCols[0].name);
      if (!pivotValCol || !numCols.some((c) => c.name === pivotValCol)) setPivotValCol(numCols[0].name);
    }
  }, [activeSchema?.name]);

  const allFindings = useMemo(() => {
    if (!audit) return [];
    const list = audit.tables.flatMap((t) => t.findings);
    return list.filter((f) => {
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (safeOnlyFilter && !f.autoSafe) return false;
      return true;
    });
  }, [audit, categoryFilter, safeOnlyFilter]);

  const activeTableReport = useMemo(() => {
    if (!audit) return null;
    if (!scopeAllTables && selectedTable) return audit.tables.find((t) => t.tableName === selectedTable) || audit.tables[0] || null;
    return audit.tables.find((t) => t.tableName === selectedTable) || audit.tables[0] || null;
  }, [audit, scopeAllTables, selectedTable]);

  const runDryRunPreview = async (op: Record<string, unknown>, label: string) => {
    setDryRunBusy(true);
    try {
      const preview = await apiFetch<DryRunPreviewResult>(`/api/v1/workspaces/${workspaceId}/prep/preview`, {
        method: 'POST',
        body: JSON.stringify({ ...op, _label: label })
      });
      setDryRun({ preview, op, label });
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Dry-run preview failed', 'error');
    } finally {
      setDryRunBusy(false);
    }
  };

  const executeOp = async (op: Record<string, unknown>, label: string) => {
    setBusy(true);
    try {
      const payload = { ...op, _label: label };
      if (quarantineEnabled && ['dedupe', 'dedupe_by_key', 'drop_null_rows', 'handle_outliers', 'fix_negatives', 'drop_orphan_rows'].includes(String(op.type))) {
        (payload as Record<string, unknown>).quarantine = true;
      }
      const res = await apiFetch<{ ok: boolean; quarantineTable?: string; materializedView?: boolean }>(
        `/api/v1/workspaces/${workspaceId}/prep`,
        { method: 'POST', body: JSON.stringify(payload) }
      );
      setDryRun(null);
      await onDataChanged();
      await loadAudit();
      swalToast(
        `Applied: ${label}${res.quarantineTable ? ` (rejected rows saved to ${res.quarantineTable})` : ''}`,
        'success'
      );
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Transform failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const restoreOriginalTable = async (table: string) => {
    const ok = await swalConfirm(
      `Restore the original "${table}"?`,
      'The table goes back to exactly how it was before its first transform (any size). This is recorded as a new step, so you can undo it.',
      { confirmText: 'Restore original' }
    );
    if (!ok) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ rowCount: number }>(`/api/v1/workspaces/${workspaceId}/prep/restore-original`, {
        method: 'POST',
        body: JSON.stringify({ table })
      });
      await onDataChanged();
      await loadAudit();
      swalToast(`Restored original "${table}" (${res.rowCount.toLocaleString()} rows)`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Restore failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const runAutoCleanMode = async (mode: 'safe_only' | 'selected') => {
    setBusy(true);
    try {
      const res = await apiFetch<{
        scoreBefore: number;
        scoreAfter: number;
        appliedCount: number;
        skippedCount: number;
      }>(`/api/v1/workspaces/${workspaceId}/prep/auto-clean`, {
        method: 'POST',
        body: JSON.stringify({
          tableName: !scopeAllTables ? selectedTable : undefined,
          mode,
          findingIds: mode === 'selected' ? selectedFindingIds : undefined,
          quarantine: quarantineEnabled
        })
      });
      await onDataChanged();
      await loadAudit();
      swalToast(
        `Fixed ${res.appliedCount} issue(s) · Health Score: ${res.scoreBefore} → ${res.scoreAfter}/100`,
        'success'
      );
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Auto-clean failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const exportSqlRecipe = async () => {
    try {
      const res = await apiFetch<{ sql: string; stepCount: number }>(`/api/v1/workspaces/${workspaceId}/prep/export-sql`);
      const blob = new Blob([res.sql], { type: 'text/sql;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `wonderprep_pipeline_${workspaceId}.sql`;
      a.click();
      URL.revokeObjectURL(url);
      swalToast(`Exported DuckDB SQL recipe (${res.stepCount} step${res.stepCount === 1 ? '' : 's'})`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'SQL export failed', 'error');
    }
  };

  const scoreColor = (score: number) =>
    score >= 90 ? 'text-emerald-500' : score >= 75 ? 'text-sky-500' : score >= 60 ? 'text-amber-500' : 'text-rose-500';
  const barColor = (score: number) =>
    score >= 90 ? 'bg-emerald-500' : score >= 75 ? 'bg-sky-500' : score >= 60 ? 'bg-amber-500' : 'bg-rose-500';

  if (tables.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-8 text-center text-sm text-slate-400">
        Upload or connect at least one table to launch the <strong>WonderPrep Data Preparation Engine</strong>.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Executive Health Score Banner */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center shrink-0">
              <span className={`text-2xl font-black leading-none ${scoreColor(audit?.overallScore ?? 100)}`}>
                {audit ? audit.overallScore : '—'}
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mt-1">
                Grade {audit?.grade ?? '—'}
              </span>
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold flex items-center gap-1.5">
                  <ShieldCheck className="w-5 h-5 text-emerald-500" />
                  WonderPrep Data Quality &amp; Anomaly Engine
                </h2>
                {audit && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 font-semibold">
                    {audit.totalTables} table(s) · {audit.totalRows.toLocaleString()} rows · {audit.durationMs}ms
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                6-dimension anomaly detection, dry-run impact previews, quarantine protection, and reversible time-travel stages.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer" title="Save deleted/rejected rows to <table>_quarantine">
              <input
                type="checkbox"
                checked={quarantineEnabled}
                onChange={(e) => setQuarantineEnabled(e.target.checked)}
                className="accent-emerald-600"
              />
              <Lock className="w-3.5 h-3.5 text-emerald-500" />
              <span>Quarantine Rejected</span>
            </label>

            <button
              type="button"
              onClick={onUndo}
              disabled={!historyState.canUndo || busy}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              title="Undo last stage"
            >
              <Undo2 className="w-3.5 h-3.5" /> Undo
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!historyState.canRedo || busy}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              title="Redo stage"
            >
              <Redo2 className="w-3.5 h-3.5" /> Redo
            </button>
            <button
              type="button"
              onClick={exportSqlRecipe}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
              title="Export reproducible DuckDB SQL pipeline"
            >
              <Download className="w-3.5 h-3.5" /> SQL Recipe
            </button>
            <button
              type="button"
              onClick={loadAudit}
              disabled={auditing}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${auditing ? 'animate-spin' : ''}`} />
              {auditing ? 'Scanning...' : 'Re-Audit'}
            </button>
            {audit && audit.autoSafeCount > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => runAutoCleanMode('safe_only')}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Auto-Clean Safe ({audit.autoSafeCount})
              </button>
            )}
          </div>
        </div>

        {/* 6 Quality Dimension Bars */}
        {activeTableReport && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mt-4 pt-4 border-t border-slate-200 dark:border-slate-800">
            {(
              [
                ['Completeness', activeTableReport.dimensions.completeness],
                ['Uniqueness', activeTableReport.dimensions.uniqueness],
                ['Validity', activeTableReport.dimensions.validity],
                ['Consistency', activeTableReport.dimensions.consistency],
                ['Accuracy', activeTableReport.dimensions.accuracy],
                ['Integrity', activeTableReport.dimensions.integrity]
              ] as [string, number][]
            ).map(([label, val]) => (
              <div key={label} className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400 font-medium">{label}</span>
                  <span className={`font-bold ${scoreColor(val)}`}>{val}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${barColor(val)}`} style={{ width: `${val}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Studio Sub-Navigation + Active Table Picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['audit', `Anomaly Inspector (${audit?.totalFindings ?? 0})`, AlertTriangle],
              ['profile', 'Column Profile & PII', BarChart3],
              ['standardize', 'Standardization', Wand2],
              ['rules', 'Validation Rules', ClipboardCheck],
              ['expressions', 'AST Expressions', Calculator],
              ['joins', 'Join Intelligence', GitMerge],
              ['pipeline', 'DAG Pipeline', Workflow],
              ['enrich', 'Smart Modeling & Enrichments', Sparkles],
              ['clean', 'Dedupe, Impute & Outliers', CopyMinus],
              ['reshape', 'Table Reshaping & Features', Table2],
              ['timeline', `Reversible Stages (${historyState.entries.length})`, History]
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setStudioTab(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition ${
                studioTab === id
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300/70 dark:hover:bg-slate-700'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-400">Active Table:</span>
          <select
            value={selectedTable}
            onChange={(e) => onSelectTable(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-semibold"
          >
            {tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} ({t.rowCount.toLocaleString()} rows)
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* TAB 1b: Semantic Value Standardization */}
      {studioTab === 'standardize' && selectedTable && (
        <StandardizationPanel
          workspaceId={workspaceId}
          tableName={selectedTable}
          schema={activeSchema}
          onApplied={() => {
            void onDataChanged();
            void loadAudit();
          }}
        />
      )}

      {/* TAB 1: Live Categorized Anomaly & Inconsistency Inspector (Inline Rows + Before/After Diff + Individual Fix) */}
      {studioTab === 'audit' && (
        <div className="space-y-2">
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={() => setScopeAllTables(!scopeAllTables)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Scope: {scopeAllTables ? 'All Workspace Tables' : `Only ${selectedTable}`}
            </button>
          </div>
          <LiveAuditWorkbench
            workspaceId={workspaceId}
            initialAudit={audit}
            tableFilter={scopeAllTables ? undefined : selectedTable}
            quarantineEnabled={quarantineEnabled}
            onToggleQuarantine={setQuarantineEnabled}
            onDataChanged={async () => {
              await onDataChanged();
              await loadAudit();
            }}
          />
        </div>
      )}

      {/* TAB 1B: Deep Column Profile & PII Inspector */}
      {studioTab === 'profile' && activeSchema && (
        <DeepProfilePanel workspaceId={workspaceId} tableName={activeSchema.name} />
      )}

      {/* TAB 1C: User-Defined Validation Rules Builder & Runner */}
      {studioTab === 'rules' && activeSchema && (
        <ValidationRulesPanel workspaceId={workspaceId} tables={tables} selectedTable={activeSchema.name} />
      )}

      {/* TAB 1C2: Phase 3A Safe AST Expression Builder */}
      {studioTab === 'expressions' && activeSchema && (
        <SafeExpressionBuilderPanel
          workspaceId={workspaceId}
          table={activeSchema}
          onDataChanged={async () => {
            await onDataChanged();
            await loadAudit();
          }}
        />
      )}

      {/* TAB 1C3: Phase 3B Join Intelligence & Pre-Execution Diagnostics */}
      {studioTab === 'joins' && (
        <JoinIntelligencePanel
          workspaceId={workspaceId}
          tables={tables}
          selectedTable={selectedTable}
          onDataChanged={async () => {
            await onDataChanged();
            await loadAudit();
          }}
        />
      )}

      {/* TAB 1C4: Phase 3C/D/E Executable Visual DAG Pipeline Canvas */}
      {studioTab === 'pipeline' && (
        <PipelineCanvasPanel
          workspaceId={workspaceId}
          tables={tables}
          selectedTable={selectedTable}
          onDataChanged={async () => {
            await onDataChanged();
            await loadAudit();
          }}
        />
      )}

      {/* TAB 1D: Smart Power BI Modeling & Enrichments */}
      {studioTab === 'enrich' && (
        <SmartEnrichmentWorkbench
          workspaceId={workspaceId}
          onDataChanged={async () => {
            await onDataChanged();
            await loadAudit();
          }}
        />
      )}

      {/* TAB 2: Deduplication, Imputation, Outliers & Standardization Workbench */}
      {studioTab === 'clean' && activeSchema && (
        <div className="grid md:grid-cols-2 gap-4">
          {/* Key-Based Deduplication */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <CopyMinus className="w-4 h-4 text-rose-500" /> Key-Based Deduplication (Surviving Row Rules)
            </h3>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-auto">
              {cols.map((c) => {
                const active = dedupeKeys.includes(c.name);
                return (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() =>
                      setDedupeKeys((prev) => (active ? prev.filter((x) => x !== c.name) : [...prev, c.name]))
                    }
                    className={`px-2 py-1 rounded-md text-[11px] font-mono cursor-pointer border ${
                      active
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-slate-100 dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {c.name}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <select
                value={dedupeStrategy}
                onChange={(e) => setDedupeStrategy(e.target.value as typeof dedupeStrategy)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="most_complete">Keep Most Complete Row</option>
                <option value="keep_first">Keep First Occurrence</option>
                <option value="keep_last">Keep Last Occurrence</option>
                <option value="keep_max">Keep Max by Order Column</option>
                <option value="keep_min">Keep Min by Order Column</option>
              </select>
              <select
                value={dedupeOrderCol}
                onChange={(e) => setDedupeOrderCol(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="">(Optional Order Column)</option>
                {cols.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={dedupeKeys.length === 0 || dryRunBusy}
                onClick={() =>
                  runDryRunPreview(
                    { type: 'dedupe_by_key', table: activeSchema.name, keys: dedupeKeys, strategy: dedupeStrategy, orderColumn: dedupeOrderCol || undefined },
                    `Dedupe ${activeSchema.name} by ${dedupeKeys.join(', ')} (${dedupeStrategy})`
                  )
                }
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                Preview Impact
              </button>
              <button
                type="button"
                disabled={dedupeKeys.length === 0 || busy}
                onClick={() =>
                  executeOp(
                    { type: 'dedupe_by_key', table: activeSchema.name, keys: dedupeKeys, strategy: dedupeStrategy, orderColumn: dedupeOrderCol || undefined },
                    `Dedupe ${activeSchema.name} by ${dedupeKeys.join(', ')}`
                  )
                }
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white disabled:opacity-40 cursor-pointer"
              >
                Apply Key Dedupe
              </button>
            </div>
          </div>

          {/* Statistical Missing Value Imputation */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <SlidersHorizontal className="w-4 h-4 text-amber-500" /> Statistical Imputation &amp; Disguised Nulls
            </h3>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <select
                value={imputeCol}
                onChange={(e) => setImputeCol(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {cols.map((c) => (
                  <option key={c.name} value={c.name}>{c.name} ({c.nullPercent}% NULL)</option>
                ))}
              </select>
              <select
                value={imputeStrategy}
                onChange={(e) => setImputeStrategy(e.target.value as typeof imputeStrategy)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="median">Median (Robust Numeric)</option>
                <option value="mean">Mean (Average)</option>
                <option value="mode">Mode (Most Frequent)</option>
                <option value="forward_fill">Forward-Fill (Time-Series)</option>
                <option value="backward_fill">Backward-Fill (Time-Series)</option>
                <option value="zero">Fill with 0</option>
              </select>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!imputeCol || dryRunBusy}
                onClick={() =>
                  runDryRunPreview(
                    { type: 'impute_null', table: activeSchema.name, column: imputeCol, strategy: imputeStrategy },
                    `Impute ${imputeCol} using ${imputeStrategy}`
                  )
                }
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Preview Impact
              </button>
              <button
                type="button"
                disabled={!imputeCol || busy}
                onClick={() =>
                  executeOp(
                    { type: 'impute_null', table: activeSchema.name, column: imputeCol, strategy: imputeStrategy },
                    `Impute ${imputeCol} (${imputeStrategy})`
                  )
                }
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-600 hover:bg-amber-500 text-white cursor-pointer"
              >
                Apply Imputation
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  executeOp(
                    { type: 'normalize_nulls', table: activeSchema.name },
                    `Normalize all disguised NULLs on ${activeSchema.name}`
                  )
                }
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer"
              >
                Normalize All Disguised Nulls
              </button>
            </div>
          </div>

          {/* Statistical Outlier Studio */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-purple-500" /> Statistical Outlier Remediation (IQR / MAD / Percentile)
            </h3>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <select
                value={outlierCol}
                onChange={(e) => setOutlierCol(e.target.value)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {numCols.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <select
                value={outlierMethod}
                onChange={(e) => setOutlierMethod(e.target.value as typeof outlierMethod)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="iqr">Tukey IQR (1.5x)</option>
                <option value="mad">Modified Z-Score (MAD)</option>
                <option value="percentile">1st–99th Percentile</option>
              </select>
              <select
                value={outlierAction}
                onChange={(e) => setOutlierAction(e.target.value as typeof outlierAction)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="flag">Flag (_is_outlier)</option>
                <option value="cap">Cap / Winsorize</option>
                <option value="median">Replace w/ Median</option>
                <option value="nullify">Set to NULL</option>
                <option value="remove">Remove Rows</option>
              </select>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!outlierCol || dryRunBusy}
                onClick={() => {
                  const op =
                    outlierAction === 'flag'
                      ? { type: 'flag_outliers', table: activeSchema.name, column: outlierCol, method: outlierMethod === 'percentile' ? 'iqr' : outlierMethod }
                      : outlierAction === 'cap'
                        ? { type: 'cap_outliers', table: activeSchema.name, column: outlierCol, method: outlierMethod === 'percentile' ? 'percentile' : 'iqr' }
                        : { type: 'handle_outliers', table: activeSchema.name, column: outlierCol, method: outlierMethod === 'mad' ? 'mad' : 'iqr', action: outlierAction };
                  runDryRunPreview(op, `${outlierAction.toUpperCase()} outliers in ${outlierCol}`);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Preview Impact
              </button>
              <button
                type="button"
                disabled={!outlierCol || busy}
                onClick={() => {
                  const op =
                    outlierAction === 'flag'
                      ? { type: 'flag_outliers', table: activeSchema.name, column: outlierCol, method: outlierMethod === 'percentile' ? 'iqr' : outlierMethod }
                      : outlierAction === 'cap'
                        ? { type: 'cap_outliers', table: activeSchema.name, column: outlierCol, method: outlierMethod === 'percentile' ? 'percentile' : 'iqr' }
                        : { type: 'handle_outliers', table: activeSchema.name, column: outlierCol, method: outlierMethod === 'mad' ? 'mad' : 'iqr', action: outlierAction };
                  executeOp(op, `${outlierAction.toUpperCase()} outliers in ${outlierCol}`);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-purple-600 hover:bg-purple-500 text-white cursor-pointer"
              >
                Apply Outlier Rule
              </button>
            </div>
          </div>

          {/* Multi-Format Date Parser & Text Cleaner */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <Filter className="w-4 h-4 text-sky-500" /> Smart Date Parser, Booleans &amp; Text Cleaner
            </h3>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <select
                value={dateCol}
                onChange={(e) => setDateCol(e.target.value)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {cols.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <select
                value={dateHint}
                onChange={(e) => setDateHint(e.target.value as typeof dateHint)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="auto">Auto (detect day/month order from the data)</option>
                <option value="dmy">Day first — DD/MM/YYYY (Africa, Europe, Asia)</option>
                <option value="mdy">Month first — MM/DD/YYYY (US)</option>
                <option value="iso">ISO — YYYY-MM-DD</option>
              </select>
              <button
                type="button"
                disabled={!dateCol || dryRunBusy}
                onClick={() =>
                  runDryRunPreview(
                    { type: 'smart_cast_date', table: activeSchema.name, column: dateCol, formatHint: dateHint },
                    `Smart-parse DATE on ${dateCol} (${dateHint})`
                  )
                }
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-sky-600 hover:bg-sky-500 text-white cursor-pointer"
              >
                Preview Date Parse
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
              <select
                value={textCol}
                onChange={(e) => setTextCol(e.target.value)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {cols.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <select
                value={textCase}
                onChange={(e) => setTextCase(e.target.value as typeof textCase)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="none">Trim + Collapse Spaces</option>
                <option value="canonical">Most common spelling (keeps USA, iPhone)</option>
                <option value="title">Clean + Title Case</option>
                <option value="upper">Clean + UPPERCASE</option>
                <option value="lower">Clean + lowercase</option>
              </select>
              <button
                type="button"
                disabled={!textCol || busy}
                onClick={() =>
                  // Text changes are previewed first (Before -> After) like every other transform.
                  runDryRunPreview(
                    textCase === 'canonical'
                      ? { type: 'standardize_variants', table: activeSchema.name, column: textCol }
                      : { type: 'clean_text', table: activeSchema.name, column: textCol, trim: true, collapseSpaces: true, stripControl: true, caseMode: textCase },
                    textCase === 'canonical' ? `Use most common spelling in ${textCol}` : `Clean text on ${textCol} (${textCase})`
                  )
                }
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
              >
                Preview Clean Text
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
              <select
                value={textCol}
                onChange={(e) => setTextCol(e.target.value)}
                aria-label="Column to convert to a number"
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {cols.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
              <span className="self-center text-[11px] text-slate-500 dark:text-slate-400" title="Handles $1,200 · (300) · 1.234,56 · 2,50,000 · 45% · 1e5; anything else becomes empty instead of a wrong number">
                Messy text → number (currency, 1.234,56, (300))
              </span>
              <button
                type="button"
                disabled={!textCol || dryRunBusy}
                onClick={() => runDryRunPreview({ type: 'cast_numeric', table: activeSchema.name, column: textCol }, `Convert ${textCol} to number`)}
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
              >
                Preview Number Parse
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Table Reshaping & Feature Engineering */}
      {studioTab === 'reshape' && activeSchema && (
        <div className="grid md:grid-cols-2 gap-4">
          {/* Header & Edge Row Hygiene */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-emerald-500" /> Table Structure &amp; Header Hygiene
            </h3>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => runDryRunPreview({ type: 'promote_headers', table: activeSchema.name }, `Promote first row to headers on ${activeSchema.name}`)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
              >
                Promote 1st Row to Headers
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => executeOp({ type: 'standardize_column_names', table: activeSchema.name }, `Standardize column names to snake_case`)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer"
              >
                Standardize All Names (snake_case)
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
              <span>Remove Top:</span>
              <input
                type="number"
                min={0}
                value={edgeTop}
                onChange={(e) => setEdgeTop(Number(e.target.value))}
                className="w-16 px-2 py-1 rounded bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <span>Bottom:</span>
              <input
                type="number"
                min={0}
                value={edgeBottom}
                onChange={(e) => setEdgeBottom(Number(e.target.value))}
                className="w-16 px-2 py-1 rounded bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <button
                type="button"
                disabled={(edgeTop <= 0 && edgeBottom <= 0) || dryRunBusy}
                onClick={() =>
                  runDryRunPreview(
                    { type: 'remove_edge_rows', table: activeSchema.name, topN: edgeTop, bottomN: edgeBottom },
                    `Remove top ${edgeTop} / bottom ${edgeBottom} rows`
                  )
                }
                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer disabled:opacity-40"
              >
                Preview Trim Rows
              </button>
            </div>
          </div>

          {/* Merge / Concatenate Columns */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold">Merge / Concatenate Columns</h3>
            <div className="flex flex-wrap gap-1.5 max-h-20 overflow-auto">
              {cols.map((c) => {
                const active = mergeCols.includes(c.name);
                return (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => setMergeCols((prev) => (active ? prev.filter((x) => x !== c.name) : [...prev, c.name]))}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer border ${
                      active ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-slate-100 dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    {c.name}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <input
                value={mergeNewName}
                onChange={(e) => setMergeNewName(e.target.value)}
                placeholder="New column name"
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <input
                value={mergeSep}
                onChange={(e) => setMergeSep(e.target.value)}
                placeholder="Separator"
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <button
                type="button"
                disabled={mergeCols.length < 2 || !mergeNewName.trim() || busy}
                onClick={() =>
                  executeOp(
                    { type: 'merge_columns', table: activeSchema.name, columns: mergeCols, separator: mergeSep, newColumn: mergeNewName.trim() },
                    `Merge ${mergeCols.join(' + ')} → ${mergeNewName.trim()}`
                  )
                }
                className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold disabled:opacity-40 cursor-pointer"
              >
                Merge Columns
              </button>
            </div>
          </div>

          {/* Binning & Scaling */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold">Numeric Binning &amp; Scaling</h3>
            <div className="grid grid-cols-4 gap-2 text-xs">
              <select
                value={binCol}
                onChange={(e) => setBinCol(e.target.value)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {numCols.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
              <select
                value={binMethod}
                onChange={(e) => setBinMethod(e.target.value as typeof binMethod)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="quantile">Quantiles</option>
                <option value="equal_width">Equal Width</option>
              </select>
              <input
                type="number"
                min={2}
                max={20}
                value={binCount}
                onChange={(e) => setBinCount(Number(e.target.value))}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <button
                type="button"
                disabled={!binCol || busy}
                onClick={() =>
                  executeOp(
                    { type: 'bin_column', table: activeSchema.name, column: binCol, newColumn: `${binCol}_bin`, method: binMethod, bins: binCount },
                    `Bin ${binCol} into ${binCount} ${binMethod} buckets`
                  )
                }
                className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold cursor-pointer"
              >
                Add Bins
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
              <select
                value={scaleCol}
                onChange={(e) => setScaleCol(e.target.value)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {numCols.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
              <select
                value={scaleMethod}
                onChange={(e) => setScaleMethod(e.target.value as typeof scaleMethod)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="minmax">Min-Max (0–1)</option>
                <option value="zscore">Z-Score</option>
                <option value="log">Log Transform</option>
              </select>
              <button
                type="button"
                disabled={!scaleCol || busy}
                onClick={() =>
                  executeOp(
                    { type: 'scale_column', table: activeSchema.name, column: scaleCol, method: scaleMethod },
                    `Scale ${scaleCol} (${scaleMethod})`
                  )
                }
                className="px-2.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold cursor-pointer"
              >
                Add Scaled Col
              </button>
            </div>
          </div>

          {/* Pivot & Unpivot (Melt) */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4 space-y-3">
            <h3 className="text-sm font-bold">Pivot (Long → Wide) &amp; Unpivot / Melt (Wide → Long)</h3>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <select
                value={pivotCol}
                onChange={(e) => setPivotCol(e.target.value)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {cols.map((c) => <option key={c.name} value={c.name}>Pivot: {c.name}</option>)}
              </select>
              <select
                value={pivotValCol}
                onChange={(e) => setPivotValCol(e.target.value)}
                className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                {numCols.map((c) => <option key={c.name} value={c.name}>Value: {c.name}</option>)}
              </select>
              <button
                type="button"
                disabled={!pivotCol || !pivotValCol || busy}
                onClick={() =>
                  executeOp(
                    { type: 'pivot_table', table: activeSchema.name, pivotColumn: pivotCol, valueColumn: pivotValCol, aggFunc: 'SUM', outputTable: `${activeSchema.name}_pivoted` },
                    `Pivot ${activeSchema.name} on ${pivotCol}`
                  )
                }
                className="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-bold cursor-pointer"
              >
                Create Pivot
              </button>
            </div>
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="text-[11px] text-slate-400">Select columns to Unpivot (Melt) into Attribute/Value rows:</div>
              <div className="flex flex-wrap gap-1.5 max-h-16 overflow-auto">
                {cols.map((c) => {
                  const active = unpivotCols.includes(c.name);
                  return (
                    <button
                      key={c.name}
                      type="button"
                      onClick={() => setUnpivotCols((prev) => (active ? prev.filter((x) => x !== c.name) : [...prev, c.name]))}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono cursor-pointer border ${
                        active ? 'bg-teal-600 text-white border-teal-600' : 'bg-slate-100 dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {c.name}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                disabled={unpivotCols.length === 0 || busy}
                onClick={() =>
                  executeOp(
                    { type: 'unpivot_table', table: activeSchema.name, idColumns: [], valueColumns: unpivotCols, outputTable: `${activeSchema.name}_unpivoted` },
                    `Unpivot ${unpivotCols.length} cols from ${activeSchema.name}`
                  )
                }
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40 cursor-pointer"
              >
                Create Unpivoted Table
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Reversible Stage Timeline (Time-Travel Snapshots) */}
      {studioTab === 'timeline' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <History className="w-4 h-4 text-indigo-500" /> Reversible Stage Timeline (Persisted DuckDB Snapshots)
              </h3>
              <p className="text-xs text-slate-400">
                Click any historical stage to restore your table — forward or backward, even across sessions. Large tables are rebuilt
                exactly by replaying steps from their saved original.
              </p>
            </div>
            {activeSchema && (
              <button
                type="button"
                disabled={busy}
                onClick={() => restoreOriginalTable(activeSchema.name)}
                title="Every table's untouched original is kept from its first transform onwards, whatever its size."
                className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                Restore original "{activeSchema.name}"
              </button>
            )}
          </div>
          {historyState.entries.length === 0 ? (
            <div className="text-xs text-slate-400 py-4">
              No stages recorded yet. Apply any fix or transform to start building your reversible timeline.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-80 overflow-auto">
              {historyState.entries.map((entry, idx) => {
                const isCurrent = idx === historyState.cursor;
                return (
                  <div
                    key={entry.id}
                    className={`px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 text-xs ${
                      isCurrent
                        ? 'bg-indigo-500/10 border-indigo-500/50'
                        : 'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-500 font-bold">
                        Stage #{idx + 1}
                      </span>
                      <span className="font-bold truncate">{entry.label}</span>
                      <span className="text-[11px] font-mono text-slate-400">({entry.table})</span>
                      {entry.rowCount !== undefined && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-500">
                          {entry.rowCount.toLocaleString()} rows
                        </span>
                      )}
                      {(entry as { snapshotSkipped?: boolean }).snapshotSkipped && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                          title="No snapshot is stored for this stage (large table or older stage). Restoring it replays the recorded steps from an earlier saved state — slower, but exact."
                        >
                          rebuilt on restore
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[10px] text-slate-400">{new Date(entry.timestamp).toLocaleTimeString()}</span>
                      {isCurrent ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-600 text-white">
                          CURRENT
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={async () => {
                            await onRestoreStep(idx);
                            await loadAudit();
                          }}
                          className="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-[11px] font-semibold cursor-pointer transition"
                        >
                          Restore Stage
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Dry-Run Impact Preview Modal */}
      {dryRun && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-4xl max-h-[88vh] overflow-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Eye className="w-5 h-5 text-indigo-500" />
                  Dry-Run Impact Preview — {dryRun.label}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Executed safely on a temporary staging copy in {dryRun.preview.executionMs}ms — your live table has not been modified yet.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDryRun(null)}
                className="p-1.5 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Impact KPI Strip */}
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl bg-slate-100 dark:bg-slate-950 p-3 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-400">Row Count Change</div>
                <div className="text-sm font-bold mt-0.5 flex items-center gap-1.5">
                  <span>{dryRun.preview.rowsBefore.toLocaleString()}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                  <span>{dryRun.preview.rowsAfter.toLocaleString()}</span>
                  <span
                    className={`text-xs font-mono ${
                      dryRun.preview.rowDelta === 0
                        ? 'text-slate-400'
                        : dryRun.preview.rowDelta < 0
                          ? 'text-amber-500'
                          : 'text-emerald-500'
                    }`}
                  >
                    ({dryRun.preview.rowDelta >= 0 ? '+' : ''}{dryRun.preview.rowDelta.toLocaleString()})
                  </span>
                </div>
              </div>
              <div className="rounded-xl bg-slate-100 dark:bg-slate-950 p-3 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-400">Columns</div>
                <div className="text-sm font-bold mt-0.5">
                  {dryRun.preview.columnsBefore} → {dryRun.preview.columnsAfter}
                </div>
              </div>
              <div className="rounded-xl bg-slate-100 dark:bg-slate-950 p-3 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-400">New NULLs Introduced</div>
                <div className="text-sm font-bold mt-0.5">
                  {dryRun.preview.newNullsIntroduced && dryRun.preview.newNullsIntroduced.length > 0
                    ? dryRun.preview.newNullsIntroduced.map((n) => `${n.column} (+${n.count})`).join(', ')
                    : 'None (0)'}
                </div>
              </div>
            </div>

            {dryRun.preview.warnings.length > 0 && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 space-y-1">
                {dryRun.preview.warnings.map((w, i) => (
                  <div key={i} className="text-xs text-amber-500 font-medium flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {w}
                  </div>
                ))}
              </div>
            )}

            {/* After Sample Preview */}
            {dryRun.preview.sampleAfter.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-slate-500">Preview After Transform (First {dryRun.preview.sampleAfter.length} Rows)</div>
                <div className="overflow-auto max-h-56 rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-100 dark:bg-slate-950 sticky top-0">
                      <tr>
                        {dryRun.preview.columns.slice(0, 12).map((c) => (
                          <th key={c.name} className="px-2.5 py-1.5 font-mono font-bold whitespace-nowrap">
                            {c.name} <span className="text-[9px] text-slate-400 font-normal">({c.type})</span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {dryRun.preview.sampleAfter.slice(0, 10).map((r, ri) => (
                        <tr key={ri}>
                          {dryRun.preview.columns.slice(0, 12).map((c) => (
                            <td key={c.name} className="px-2.5 py-1 whitespace-nowrap max-w-[180px] truncate">
                              {r[c.name] === null || r[c.name] === undefined ? (
                                <span className="text-rose-400 italic">NULL</span>
                              ) : (
                                String(r[c.name])
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <details className="text-xs">
              <summary className="cursor-pointer text-slate-400 font-semibold">View Generated DuckDB SQL</summary>
              <pre className="mt-1.5 p-2.5 rounded-lg bg-slate-100 dark:bg-slate-950 font-mono text-[11px] overflow-auto">
                {dryRun.preview.sql}
              </pre>
            </details>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setDryRun(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => executeOp(dryRun.op, dryRun.label)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                Approve &amp; Apply Reversible Stage
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
