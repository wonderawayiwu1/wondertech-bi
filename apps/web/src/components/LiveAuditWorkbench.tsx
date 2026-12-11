import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Sparkles,
  Play,
  Eye,
  Undo2,
  RefreshCw,
  CheckCircle2,
  Wand2,
  X,
  ArrowRight,
  Lock,
  Table2,
  Loader2,
  Columns2,
  ExternalLink
} from 'lucide-react';
import type {
  AnomalyCategory,
  AnomalyFinding,
  DryRunPreviewResult,
  FindingInspectResult,
  WorkspaceHealthAudit
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalToast } from '../lib/swal';

const CATEGORY_META: Record<AnomalyCategory, { label: string; color: string }> = {
  duplicates: { label: 'Duplicates', color: 'text-rose-600 dark:text-rose-400 bg-rose-500/10 border-rose-500/30' },
  missing: { label: 'Missing & Nulls', color: 'text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/30' },
  outliers: { label: 'Outliers & Domain', color: 'text-purple-600 dark:text-purple-400 bg-purple-500/10 border-purple-500/30' },
  type_format: { label: 'Types & Formats', color: 'text-sky-600 dark:text-sky-400 bg-sky-500/10 border-sky-500/30' },
  text_consistency: { label: 'Text & Typos', color: 'text-indigo-600 dark:text-indigo-400 bg-indigo-500/10 border-indigo-500/30' },
  temporal: { label: 'Dates & Time', color: 'text-teal-600 dark:text-teal-400 bg-teal-500/10 border-teal-500/30' },
  integrity: { label: 'Referential Integrity', color: 'text-orange-600 dark:text-orange-400 bg-orange-500/10 border-orange-500/30' },
  schema: { label: 'Schema Hygiene', color: 'text-slate-600 dark:text-slate-300 bg-slate-500/10 border-slate-500/30' }
};

/**
 * A cell value with its invisible characters made visible: a browser collapses extra and trailing spaces, so a
 * value with a trailing space or a double space would look identical to the clean one. Spaces at the edges and
 * runs of spaces show as "·", tabs as "⇥", line breaks as "↵", non-breaking spaces as "⍽", other control
 * characters as "␀", each highlighted. Text is rendered as React text (never HTML).
 */
function CellValue({ value, showInvisible = false }: { value: unknown; showInvisible?: boolean }) {
  if (value === null || value === undefined) return <span className="text-rose-500 font-mono italic">NULL</span>;
  const s = String(value);
  if (s === '') return <span className="text-slate-400 font-mono italic">(empty)</span>;
  if (!showInvisible || !/^[ \t]|[ \t]$|\s{2,}|[\t\r\n \u0000-\u001f]/.test(s)) return <>{s}</>;
  const out: React.ReactNode[] = [];
  const mark = (txt: string, key: string, title: string) => (
    <span key={key} title={title} className="mx-px px-0.5 rounded bg-rose-500/20 text-rose-600 dark:text-rose-300 font-mono">
      {txt}
    </span>
  );
  const re = /(^ +| +$| {2,}|\t|\r?\n|\r| |[\u0000-\u0008\u000b\u000c\u000e-\u001f])/g;
  let last = 0;
  let i = 0;
  for (const m of s.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(s.slice(last, idx));
    const t = m[0];
    if (t === '\t') out.push(mark('⇥', `m${i++}`, 'tab'));
    else if (/\r|\n/.test(t)) out.push(mark('↵', `m${i++}`, 'line break'));
    else if (t === ' ') out.push(mark('⍽', `m${i++}`, 'non-breaking space'));
    else if (/^ +$/.test(t)) out.push(mark('·'.repeat(t.length), `m${i++}`, `${t.length} space(s)`));
    else out.push(mark('␀', `m${i++}`, `control character U+${t.charCodeAt(0).toString(16).padStart(4, '0')}`));
    last = idx + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return <>{out}</>;
}

interface LiveLogEntry {
  id: string;
  label: string;
  status: 'running' | 'done' | 'error';
  actionSummary?: string;
  scoreChange?: string;
  tableName?: string;
  quarantineTable?: string;
  quarantinedRows?: number;
  rowsBefore?: number;
  rowsAfter?: number;
  executedSql?: string;
  detail?: string;
  timestamp: string;
}

interface LiveAuditWorkbenchProps {
  workspaceId: string;
  initialAudit?: WorkspaceHealthAudit | null;
  tableFilter?: string;
  quarantineEnabled?: boolean;
  onToggleQuarantine?: (val: boolean) => void;
  onDataChanged?: () => Promise<void> | void;
  onOpenDataHub?: () => void;
  compact?: boolean;
}

export const LiveAuditWorkbench: React.FC<LiveAuditWorkbenchProps> = ({
  workspaceId,
  initialAudit,
  tableFilter,
  quarantineEnabled: externalQuarantine,
  onToggleQuarantine,
  onDataChanged,
  onOpenDataHub,
  compact = false
}) => {
  const [audit, setAudit] = useState<WorkspaceHealthAudit | null>(initialAudit ?? null);
  const [auditing, setAuditing] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [safeOnlyFilter, setSafeOnlyFilter] = useState(false);
  const [localQuarantine, setLocalQuarantine] = useState(true);
  const quarantine = externalQuarantine ?? localQuarantine;
  const setQuarantine = (v: boolean) => {
    setLocalQuarantine(v);
    onToggleQuarantine?.(v);
  };

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [chosenStrategyByFinding, setChosenStrategyByFinding] = useState<Record<string, { label: string; description: string; op: Record<string, unknown> }>>({});
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [runningBatch, setRunningBatch] = useState(false);
  const [liveLog, setLiveLog] = useState<LiveLogEntry[]>([]);
  const [receiptPreview, setReceiptPreview] = useState<{ title: string; tableName: string; rows: Record<string, unknown>[]; columns: { name: string; type: string }[] } | null>(null);

  // Inline live affected-rows inspection per findingId
  const [inspectedMap, setInspectedMap] = useState<Record<string, FindingInspectResult>>({});
  const [inspectBusyId, setInspectBusyId] = useState<string | null>(null);

  // Side-by-side Dry-Run Before/After Preview Modal
  const [dryRun, setDryRun] = useState<{
    preview: DryRunPreviewResult;
    op: Record<string, unknown>;
    label: string;
    findingId?: string;
    highlightCol?: string;
  } | null>(null);
  const [dryRunBusyId, setDryRunBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (initialAudit) {
      setAudit(initialAudit);
      setSelectedIds(initialAudit.tables.flatMap((t) => t.findings).filter((f) => f.autoSafe).map((f) => f.id));
    }
  }, [initialAudit]);

  const refreshAudit = async () => {
    setAuditing(true);
    try {
      const q = tableFilter ? `?table=${encodeURIComponent(tableFilter)}` : '';
      const res = await apiFetch<WorkspaceHealthAudit>(`/api/v1/workspaces/${workspaceId}/prep/audit${q}`);
      setAudit(res);
      setSelectedIds(res.tables.flatMap((t) => t.findings).filter((f) => f.autoSafe).map((f) => f.id));
      return res;
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Audit failed', 'error');
      return null;
    } finally {
      setAuditing(false);
    }
  };

  useEffect(() => {
    if (!initialAudit) {
      refreshAudit();
    }
  }, [workspaceId, tableFilter]);

  const allFindings = useMemo(() => {
    if (!audit) return [];
    return audit.tables
      .flatMap((t) => t.findings)
      .filter((f) => {
        if (tableFilter && f.tableName !== tableFilter) return false;
        if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
        if (safeOnlyFilter && !f.autoSafe) return false;
        return true;
      });
  }, [audit, tableFilter, categoryFilter, safeOnlyFilter]);

  const inspectRows = async (f: AnomalyFinding) => {
    if (inspectedMap[f.id]) {
      // Toggle close
      setInspectedMap((prev) => {
        const next = { ...prev };
        delete next[f.id];
        return next;
      });
      return;
    }
    setInspectBusyId(f.id);
    try {
      const res = await apiFetch<FindingInspectResult>(`/api/v1/workspaces/${workspaceId}/prep/inspect-finding`, {
        method: 'POST',
        body: JSON.stringify({
          tableName: f.tableName,
          columnName: f.columnName,
          detector: f.detector,
          recommendedOp: f.recommendedOp,
          limit: 60
        })
      });
      setInspectedMap((prev) => ({ ...prev, [f.id]: res }));
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Could not inspect rows', 'error');
    } finally {
      setInspectBusyId(null);
    }
  };

  const previewFix = async (op: Record<string, unknown>, label: string, findingId?: string, highlightCol?: string) => {
    setDryRunBusyId(findingId || 'modal');
    try {
      const preview = await apiFetch<DryRunPreviewResult>(`/api/v1/workspaces/${workspaceId}/prep/preview`, {
        method: 'POST',
        body: JSON.stringify({ ...op, _label: label })
      });
      setDryRun({ preview, op, label, findingId, highlightCol });
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Preview failed', 'error');
    } finally {
      setDryRunBusyId(null);
    }
  };

  const openTableSnippet = async (tableName: string, title: string) => {
    try {
      const res = await apiFetch<{ rows: Record<string, unknown>[]; columns: { name: string; type: string }[] }>(
        `/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(tableName)}/preview?limit=40&offset=0`
      );
      setReceiptPreview({ title, tableName, rows: res.rows, columns: res.columns });
    } catch (err) {
      swalToast(err instanceof Error ? err.message : `Could not load ${tableName}`, 'error');
    }
  };

  const applySingleFix = async (op: Record<string, unknown>, label: string, findingId?: string) => {
    const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    setActiveFindingId(findingId || logId);
    setLiveLog((prev) => [{ id: logId, label, status: 'running', timestamp: new Date().toLocaleTimeString() }, ...prev.slice(0, 14)]);

    try {
      const payload = { ...op, _label: label };
      if (
        quarantine &&
        ['dedupe', 'dedupe_by_key', 'drop_null_rows', 'handle_outliers', 'fix_negatives', 'drop_orphan_rows'].includes(
          String(op.type)
        )
      ) {
        (payload as Record<string, unknown>).quarantine = true;
      }
      const prevScore = audit?.overallScore ?? 0;
      const res = await apiFetch<{
        ok: boolean;
        executedSql?: string;
        rowsBefore?: number;
        rowsAfter?: number;
        rowDelta?: number;
        actionSummary?: string;
        quarantineTable?: string;
        quarantinedRows?: number;
      }>(`/api/v1/workspaces/${workspaceId}/prep`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setDryRun(null);
      if (findingId) {
        setInspectedMap((prev) => {
          const next = { ...prev };
          delete next[findingId];
          return next;
        });
      }
      const nextAudit = await refreshAudit();
      await onDataChanged?.();
      const scoreMsg = nextAudit ? `Score ${prevScore} → ${nextAudit.overallScore}/100` : 'Applied';
      const tbl = typeof op.table === 'string' ? op.table : undefined;
      setLiveLog((prev) =>
        prev.map((e) =>
          e.id === logId
            ? {
                ...e,
                status: 'done',
                actionSummary: res.actionSummary,
                scoreChange: scoreMsg,
                tableName: tbl,
                quarantineTable: res.quarantineTable,
                quarantinedRows: res.quarantinedRows,
                rowsBefore: res.rowsBefore,
                rowsAfter: res.rowsAfter,
                executedSql: res.executedSql,
                detail: scoreMsg
              }
            : e
        )
      );
      swalToast(`Fixed: ${label} (${scoreMsg})`, 'success');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Fix failed';
      setLiveLog((prev) => prev.map((e) => (e.id === logId ? { ...e, status: 'error', detail: msg } : e)));
      swalToast(msg, 'error');
      return false;
    } finally {
      setActiveFindingId(null);
    }
  };

  const runSelectedLiveStepByStep = async (mode: 'selected' | 'safe') => {
    if (!audit || runningBatch) return;
    const all = audit.tables.flatMap((t) => t.findings);
    const queue = all.filter((f) => {
      if (!f.recommendedOp) return false;
      if (mode === 'safe') return f.autoSafe;
      return selectedIds.includes(f.id);
    });
    if (queue.length === 0) {
      swalToast('Select at least one issue to fix.', 'info');
      return;
    }
    setRunningBatch(true);
    try {
      // Run column-renaming last so earlier column references stay valid
      const ordered = [...queue].sort((a, b) => {
        const ra = a.recommendedOp?.type === 'standardize_column_names' ? 1 : 0;
        const rb = b.recommendedOp?.type === 'standardize_column_names' ? 1 : 0;
        return ra - rb;
      });
      for (const f of ordered) {
        const picked = chosenStrategyByFinding[f.id];
        await applySingleFix(picked?.op || f.recommendedOp!, picked?.label || f.recommendedAction, f.id);
      }
    } finally {
      setRunningBatch(false);
    }
  };

  const handleQuickUndo = async () => {
    try {
      const res = await apiFetch<{ restored: { label: string } }>(`/api/v1/workspaces/${workspaceId}/prep/undo`, {
        method: 'POST'
      });
      await refreshAudit();
      await onDataChanged?.();
      setLiveLog((prev) => [
        {
          id: `undo_${Date.now()}`,
          label: `Undid back to: ${res.restored.label}`,
          status: 'done',
          timestamp: new Date().toLocaleTimeString()
        },
        ...prev.slice(0, 14)
      ]);
      swalToast(`Restored: ${res.restored.label}`, 'info');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Nothing to undo', 'warning');
    }
  };

  const scoreColor = (score: number) =>
    score >= 90 ? 'text-emerald-500' : score >= 75 ? 'text-sky-500' : score >= 60 ? 'text-amber-500' : 'text-rose-500';
  const barColor = (score: number) =>
    score >= 90 ? 'bg-emerald-500' : score >= 75 ? 'bg-sky-500' : score >= 60 ? 'bg-amber-500' : 'bg-rose-500';

  const summaryTable = useMemo(() => {
    if (!audit || audit.tables.length === 0) return null;
    if (tableFilter) return audit.tables.find((t) => t.tableName === tableFilter) || audit.tables[0];
    // Show the table with the lowest health score so real risks are immediately visible
    return [...audit.tables].sort((a, b) => a.healthScore - b.healthScore)[0];
  }, [audit, tableFilter]);

  return (
    <div className="space-y-3">
      {/* Live Executive Header + Action Controls */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-14 h-14 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center shrink-0">
              <span className={`text-xl font-black leading-none ${scoreColor(audit?.overallScore ?? 100)}`}>
                {audit ? audit.overallScore : '—'}
              </span>
              <span className="text-[10px] font-bold uppercase text-slate-400 mt-0.5">Grade {audit?.grade ?? '—'}</span>
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-extrabold flex items-center gap-1.5 text-slate-900 dark:text-white">
                  <ShieldCheck className="w-4 h-4 text-emerald-500" />
                  Live WonderPrep Interactive Audit
                </span>
                {audit && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 font-semibold">
                    {audit.totalFindings} finding(s) · {audit.totalTables} table(s) · {audit.totalRows.toLocaleString()} rows
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Inspect exact offending rows, preview Before → After diffs, and fix any issue individually or step-by-step live.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <label
              className="flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer"
              title="Save rejected/deleted rows to <table>_quarantine"
            >
              <input
                type="checkbox"
                checked={quarantine}
                onChange={(e) => setQuarantine(e.target.checked)}
                className="accent-emerald-600"
              />
              <Lock className="w-3 h-3 text-emerald-500" />
              <span>Quarantine</span>
            </label>
            <button
              type="button"
              onClick={handleQuickUndo}
              disabled={runningBatch}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" /> Undo Last
            </button>
            <button
              type="button"
              onClick={refreshAudit}
              disabled={auditing}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${auditing ? 'animate-spin' : ''}`} /> Re-Audit
            </button>
            {onOpenDataHub && (
              <button
                type="button"
                onClick={onOpenDataHub}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-indigo-400/50 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 inline-flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> Full Studio
              </button>
            )}
          </div>
        </div>

        {/* 6 Dimension Bars */}
        {summaryTable && (
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5 pt-2.5 border-t border-slate-200 dark:border-slate-800">
            {(
              [
                ['Completeness', summaryTable.dimensions.completeness],
                ['Uniqueness', summaryTable.dimensions.uniqueness],
                ['Validity', summaryTable.dimensions.validity],
                ['Consistency', summaryTable.dimensions.consistency],
                ['Accuracy', summaryTable.dimensions.accuracy],
                ['Integrity', summaryTable.dimensions.integrity]
              ] as [string, number][]
            ).map(([label, val]) => (
              <div key={label} className="space-y-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-slate-500 font-medium">{label}</span>
                  <span className={`font-bold ${scoreColor(val)}`}>{val}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div className={`h-full rounded-full transition-all duration-300 ${barColor(val)}`} style={{ width: `${val}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Execution Action Receipts (Exact Explanation + View Removed/Updated Rows + Undo) */}
      {liveLog.length > 0 && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-emerald-700 dark:text-emerald-400">
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Live Action Receipts — Exactly What Was Done
            </span>
            <button
              type="button"
              onClick={() => {
                setLiveLog([]);
                setReceiptPreview(null);
              }}
              className="text-[11px] text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              Clear
            </button>
          </div>
          <div className="space-y-2 max-h-56 overflow-auto">
            {liveLog.map((e) => (
              <div
                key={e.id}
                className="rounded-lg border border-emerald-500/20 bg-white dark:bg-slate-950/80 px-3 py-2 text-xs space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-slate-100">
                    {e.status === 'running' && <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500 shrink-0" />}
                    {e.status === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                    {e.status === 'error' && <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />}
                    <span>{e.label}</span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {e.scoreChange && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                        {e.scoreChange}
                      </span>
                    )}
                    <span className="text-[10px] text-slate-400">{e.timestamp}</span>
                  </div>
                </div>
                {e.actionSummary && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">{e.actionSummary}</p>
                )}
                {e.status === 'error' && e.detail && (
                  <p className="text-[11px] text-rose-500">{e.detail}</p>
                )}
                {e.status === 'done' && (e.quarantineTable || e.tableName) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {e.quarantineTable && (
                      <button
                        type="button"
                        onClick={() => openTableSnippet(e.quarantineTable!, `Quarantined / Removed Rows (${e.quarantinedRows ?? '?'} rows)`)}
                        className="px-2 py-1 rounded-md text-[11px] font-semibold bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Table2 className="w-3 h-3" /> View Removed / Quarantined Rows ({e.quarantinedRows ?? '?'})
                      </button>
                    )}
                    {e.tableName && (
                      <button
                        type="button"
                        onClick={() => openTableSnippet(e.tableName!, `Updated Table: ${e.tableName} (${e.rowsAfter?.toLocaleString() ?? '?'} rows)`)}
                        className="px-2 py-1 rounded-md text-[11px] font-semibold bg-sky-500/10 text-sky-600 dark:text-sky-400 hover:bg-sky-500/20 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" /> Inspect Updated Table
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleQuickUndo}
                      className="px-2 py-1 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Undo2 className="w-3 h-3" /> Undo
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Inline Receipt Table Viewer (Removed / Quarantined Rows or Updated Table) */}
          {receiptPreview && (
            <div className="rounded-xl border border-sky-500/30 bg-white dark:bg-slate-950 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="text-sky-600 dark:text-sky-400 flex items-center gap-1.5">
                  <Table2 className="w-3.5 h-3.5" /> {receiptPreview.title}
                </span>
                <button
                  type="button"
                  onClick={() => setReceiptPreview(null)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="overflow-auto max-h-52 rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-[11px] text-left">
                  <thead className="bg-slate-100 dark:bg-slate-900 sticky top-0">
                    <tr>
                      {receiptPreview.columns.slice(0, 12).map((c) => (
                        <th key={c.name} className="px-2 py-1.5 font-mono font-bold whitespace-nowrap">{c.name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {receiptPreview.rows.slice(0, 30).map((r, ri) => (
                      <tr key={ri}>
                        {receiptPreview.columns.slice(0, 12).map((c) => (
                          <td key={c.name} className="px-2 py-1 whitespace-nowrap max-w-[180px] truncate">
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
        </div>
      )}

      {/* Filter Bar + Guided Step-by-Step Runner */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
              categoryFilter === 'all'
                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
            }`}
          >
            All ({audit?.totalFindings ?? 0})
          </button>
          {(Object.keys(CATEGORY_META) as AnomalyCategory[]).map((cat) => {
            const cnt = (audit?.tables.flatMap((t) => t.findings) || []).filter(
              (f) => f.category === cat && (!tableFilter || f.tableName === tableFilter)
            ).length;
            if (cnt === 0) return null;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                  categoryFilter === cat ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                }`}
              >
                {CATEGORY_META[cat].label} ({cnt})
              </button>
            );
          })}
          <label className="ml-1 inline-flex items-center gap-1 text-[11px] text-slate-500 cursor-pointer">
            <input
              type="checkbox"
              checked={safeOnlyFilter}
              onChange={(e) => setSafeOnlyFilter(e.target.checked)}
              className="accent-emerald-600"
            />
            Safe Only
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {audit && audit.autoSafeCount > 0 && (
            <button
              type="button"
              disabled={runningBatch || Boolean(activeFindingId)}
              onClick={() => runSelectedLiveStepByStep('safe')}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" /> Auto-Clean Safe ({audit.autoSafeCount})
            </button>
          )}
          {selectedIds.length > 0 && (
            <button
              type="button"
              disabled={runningBatch || Boolean(activeFindingId)}
              onClick={() => runSelectedLiveStepByStep('selected')}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              {runningBatch ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Run Selected Live ({selectedIds.length})
            </button>
          )}
        </div>
      </div>

      {/* Individual Findings List with Inline Live Row Inspector */}
      {allFindings.length === 0 ? (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 py-8 text-center space-y-1.5">
          <CheckCircle2 className="w-9 h-9 text-emerald-500 mx-auto" />
          <div className="text-sm font-bold text-emerald-700 dark:text-emerald-300">All Clean — Zero Issues Found</div>
          <p className="text-xs text-slate-500">Every scanned table passed all 6 WonderPrep quality dimensions.</p>
        </div>
      ) : (
        <div className={`space-y-2.5 ${compact ? 'max-h-[620px]' : 'max-h-[680px]'} overflow-auto pr-1`}>
          {allFindings.map((f: AnomalyFinding) => {
            const checked = selectedIds.includes(f.id);
            const meta = CATEGORY_META[f.category];
            const isRunningThis = activeFindingId === f.id;
            const inspected = inspectedMap[f.id];
            const isInspecting = inspectBusyId === f.id;
            const isPreviewing = dryRunBusyId === f.id;

            return (
              <div
                key={f.id}
                className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                  isRunningThis
                    ? 'border-indigo-500 bg-indigo-500/5 shadow-sm'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedIds((prev) => (e.target.checked ? [...prev, f.id] : prev.filter((id) => id !== f.id)))
                      }
                      className="mt-1 accent-indigo-600"
                    />
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`text-[10px] font-black uppercase px-1.5 py-0.5 rounded ${
                            f.severity === 'high'
                              ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                              : f.severity === 'medium'
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                : 'bg-slate-500/15 text-slate-500'
                          }`}
                        >
                          {f.severity}
                        </span>
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${meta.color}`}>
                          {meta.label}
                        </span>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                            f.autoSafe ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {f.autoSafe ? 'Safe Auto-Fix' : 'Human Review'}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 truncate max-w-[340px]" title={`${f.tableName}${f.columnName ? `.${f.columnName}` : ''}`}>
                          {f.tableName}
                          {f.columnName ? `.${f.columnName}` : ''}
                        </span>
                        {f.estimated && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                            title="This table is very large, so this check ran on a random sample and the counts are estimates. Inspect rows and dry-run previews always use the full table."
                          >
                            Estimated (sample)
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100">{f.title}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{f.detail}</div>
                      {f.sampleValues && f.sampleValues.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {f.sampleValues.slice(0, 6).map((sv, i) => (
                            <span
                              key={i}
                              className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 whitespace-pre"
                            >
                              {/* Show hidden spaces inside quoted values ("Desk  Lamp" vs "Desk Lamp") so a sample is never two identical-looking strings. */}
                              {String(sv)
                                .split(/("[^"]*")/)
                                .filter((part) => part !== '')
                                .map((part, pi) =>
                                  /^".*"$/.test(part) ? (
                                    <React.Fragment key={pi}>
                                      "<CellValue value={part.slice(1, -1)} showInvisible />"
                                    </React.Fragment>
                                  ) : (
                                    <CellValue key={pi} value={part} showInvisible={false} />
                                  )
                                )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </label>

                  {/* Individual Live Action Buttons */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isInspecting}
                      onClick={() => inspectRows(f)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1 cursor-pointer transition ${
                        inspected
                          ? 'bg-sky-600 text-white border-sky-600'
                          : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {isInspecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Table2 className="w-3.5 h-3.5" />}
                      {inspected ? 'Hide Rows' : `Inspect Rows (${f.affectedRows})`}
                    </button>

                    {(() => {
                      const activeChoice = chosenStrategyByFinding[f.id];
                      const effectiveOp = activeChoice?.op || f.recommendedOp;
                      const effectiveLabel = activeChoice?.label || f.recommendedAction;
                      if (!effectiveOp) return null;
                      return (
                        <>
                          <button
                            type="button"
                            disabled={isPreviewing || isRunningThis || runningBatch}
                            onClick={() => previewFix(effectiveOp, effectiveLabel, f.id, f.columnName)}
                            className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-indigo-400/50 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {isPreviewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Columns2 className="w-3.5 h-3.5" />}
                            Before → After
                          </button>
                          <button
                            type="button"
                            disabled={isRunningThis || runningBatch}
                            onClick={() => applySingleFix(effectiveOp, effectiveLabel, f.id)}
                            className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            {isRunningThis ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                            {isRunningThis ? 'Fixing...' : 'Fix Now'}
                          </button>
                        </>
                      );
                    })()}
                  </div>
                </div>

                {/* Interactive Strategy Chooser (User picks HOW to fix before running!) */}
                {f.recommendedOp && (
                  <div className="pl-6 pt-1.5 border-t border-slate-200/70 dark:border-slate-800/70 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Choose How To Fix:</span>
                      <button
                        type="button"
                        onClick={() =>
                          setChosenStrategyByFinding((prev) => {
                            const next = { ...prev };
                            delete next[f.id];
                            return next;
                          })
                        }
                        className={`text-[11px] px-2.5 py-0.5 rounded-md font-semibold cursor-pointer transition border ${
                          !chosenStrategyByFinding[f.id]
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-100 dark:bg-slate-800 border-transparent hover:border-slate-400'
                        }`}
                      >
                        ★ {f.recommendedAction}
                      </button>
                      {(f.alternativeFixes || []).map((alt, idx) => {
                        const isPicked = chosenStrategyByFinding[f.id]?.label === alt.label;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() =>
                              setChosenStrategyByFinding((prev) => ({
                                ...prev,
                                [f.id]: { label: alt.label, description: alt.description, op: alt.op }
                              }))
                            }
                            title={alt.description}
                            className={`text-[11px] px-2.5 py-0.5 rounded-md font-semibold cursor-pointer transition border ${
                              isPicked
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-slate-100 dark:bg-slate-800 border-transparent hover:border-indigo-400'
                            }`}
                          >
                            {alt.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Selected plan:</span>{' '}
                      {chosenStrategyByFinding[f.id]?.description || f.recommendedAction}
                      {quarantine && ['dedupe', 'dedupe_by_key', 'drop_null_rows', 'handle_outliers', 'fix_negatives', 'drop_orphan_rows'].includes(String((chosenStrategyByFinding[f.id]?.op || f.recommendedOp)?.type))
                        ? ' (removed rows will be safely archived in a _quarantine table).'
                        : '.'}
                    </div>
                  </div>
                )}

                {/* Inline Live Affected-Rows Table Inspector */}
                {inspected && (
                  <div className="mt-2 rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-sky-700 dark:text-sky-300 flex items-center gap-1.5">
                        <Table2 className="w-3.5 h-3.5" />
                        Live Table Inspector — Showing {inspected.rows.length.toLocaleString()}
                        {inspected.totalAffected > inspected.rows.length ? ` of ${inspected.totalAffected.toLocaleString()}` : ''} affected row(s) from {inspected.tableName}
                      </span>
                      <span className="text-slate-500">{inspected.note}</span>
                    </div>
                    {inspected.rows.length === 0 ? (
                      <div className="text-xs text-slate-400 py-2">No matching rows found (table may already be cleaned).</div>
                    ) : (
                      <div className="overflow-auto max-h-56 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                        <table className="w-full text-[11px] text-left">
                          <thead className="bg-slate-100 dark:bg-slate-900 sticky top-0">
                            <tr>
                              {inspected.columns.slice(0, 14).map((c) => {
                                const isTarget = c.name === inspected.highlightColumn;
                                const isIssue = c.name === inspected.issueColumn;
                                return (
                                  <th
                                    key={c.name}
                                    className={`px-2.5 py-1.5 font-mono font-bold whitespace-nowrap ${
                                      isTarget ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300' : isIssue ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300' : ''
                                    }`}
                                  >
                                    {isIssue ? 'problem found' : c.name}
                                  </th>
                                );
                              })}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                            {inspected.rows.slice(0, 40).map((r, ri) => (
                              <tr key={ri} className="hover:bg-slate-50 dark:hover:bg-slate-900/60">
                                {inspected.columns.slice(0, 14).map((c) => {
                                  const isTarget = c.name === inspected.highlightColumn;
                                  const isIssue = c.name === inspected.issueColumn;
                                  const val = r[c.name];
                                  return (
                                    <td
                                      key={c.name}
                                      className={`px-2.5 py-1 whitespace-pre ${isTarget ? 'max-w-[360px]' : 'max-w-[200px] truncate'} ${
                                        isTarget ? 'bg-amber-500/10 font-semibold text-amber-800 dark:text-amber-200' : isIssue ? 'bg-rose-500/5 text-rose-700 dark:text-rose-300 font-semibold' : ''
                                      }`}
                                    >
                                      <CellValue value={val} showInvisible={isTarget} />
                                    </td>
                                  );
                                })}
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
          })}
        </div>
      )}

      {/* Side-by-Side Before -> After Dry-Run Impact Preview Modal */}
      {dryRun && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-5xl max-h-[90vh] overflow-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Columns2 className="w-5 h-5 text-indigo-500" />
                  Live Before → After Impact Preview: {dryRun.label}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Tested safely on a temporary DuckDB staging table ({dryRun.preview.executionMs}ms) — live table untouched until you approve.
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

            {/* Plain-English Action Explanation */}
            {dryRun.preview.whatItWillDo && (
              <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/30 p-3.5 text-xs text-indigo-800 dark:text-indigo-200 leading-relaxed">
                <div className="font-bold text-indigo-600 dark:text-indigo-400 mb-0.5">Exact Action Plan (What This Fix Will Do):</div>
                {dryRun.preview.whatItWillDo}
                {dryRun.preview.rowDelta < 0 && quarantine && (
                  <span> All {Math.abs(dryRun.preview.rowDelta).toLocaleString()} removed row(s) will be archived in <strong>{dryRun.preview.tableName}_quarantine</strong>.</span>
                )}
              </div>
            )}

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
                    ({dryRun.preview.rowDelta >= 0 ? '+' : ''}
                    {dryRun.preview.rowDelta.toLocaleString()})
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
                  <div key={i} className="text-xs text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {w}
                  </div>
                ))}
              </div>
            )}

            {/* Exact Rows That Will Be Removed / Quarantined (for Dedupe / Drop Ops) */}
            {dryRun.preview.removedSample && dryRun.preview.removedSample.length > 0 && (
              <div className="space-y-1">
                <div className="text-xs font-bold text-rose-500">
                  EXACT ROWS TO BE REMOVED / QUARANTINED (Showing {dryRun.preview.removedSample.length} of {Math.abs(dryRun.preview.rowDelta).toLocaleString()})
                </div>
                <div className="overflow-auto max-h-48 rounded-xl border border-rose-500/40 bg-rose-500/5">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-rose-500/15 sticky top-0">
                      <tr>
                        <th className="px-2 py-1.5 font-bold text-rose-600">ACTION</th>
                        {dryRun.preview.columns.slice(0, 8).map((c) => (
                          <th key={c.name} className="px-2 py-1.5 font-mono font-bold whitespace-nowrap">{c.name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rose-500/15">
                      {dryRun.preview.removedSample.slice(0, 12).map((r, ri) => (
                        <tr key={ri}>
                          <td className="px-2 py-1 font-bold text-rose-600 whitespace-nowrap">
                            {quarantine ? 'QUARANTINE' : 'REMOVE'}
                          </td>
                          {dryRun.preview.columns.slice(0, 8).map((c) => (
                            <td key={c.name} className="px-2 py-1 whitespace-nowrap max-w-[140px] truncate">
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

            {/* Exact cell-level changes (same row before vs after), for fixes that keep every row */}
            {dryRun.preview.rowDelta === 0 && dryRun.preview.changedRows !== undefined && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-indigo-600 dark:text-indigo-300">
                  EXACT CHANGES: {dryRun.preview.changedRows.toLocaleString()} row(s) change
                  {dryRun.preview.comparedRows && dryRun.preview.comparedRows < dryRun.preview.rowsBefore
                    ? ` in the first ${dryRun.preview.comparedRows.toLocaleString()} rows compared`
                    : ` of ${dryRun.preview.rowsBefore.toLocaleString()}`}
                  {(dryRun.preview.changedByColumn || []).length > 0 && (
                    <span className="font-semibold text-slate-500">
                      {' '}· {(dryRun.preview.changedByColumn || []).map((x) => `${x.column}: ${x.count.toLocaleString()} cell(s)`).join(', ')}
                    </span>
                  )}
                  {(dryRun.preview.addedColumns || []).length > 0 && (
                    <span className="font-semibold text-emerald-600"> · new column(s): {(dryRun.preview.addedColumns || []).join(', ')}</span>
                  )}
                </div>
                {(dryRun.preview.cellChanges || []).length > 0 ? (
                  <div className="overflow-auto max-h-64 rounded-xl border border-indigo-500/30">
                    <table className="w-full text-[11px] text-left">
                      <thead className="bg-indigo-500/10 sticky top-0">
                        <tr>
                          <th className="px-2 py-1.5 font-bold whitespace-nowrap">Row #</th>
                          <th className="px-2 py-1.5 font-bold whitespace-nowrap">Column</th>
                          <th className="px-2 py-1.5 font-bold whitespace-nowrap text-rose-600">Before (current value)</th>
                          <th className="px-2 py-1.5 font-bold whitespace-nowrap text-emerald-600">After (fixed value)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {(dryRun.preview.cellChanges || []).slice(0, 40).map((ch, i) => (
                          <tr key={`${ch.row}-${ch.column}-${i}`}>
                            <td className="px-2 py-1 font-mono text-slate-500">{ch.row.toLocaleString()}</td>
                            <td className="px-2 py-1 font-mono">{ch.column}</td>
                            <td className="px-2 py-1 whitespace-pre bg-rose-500/5 text-rose-800 dark:text-rose-200">
                              <CellValue value={ch.before} showInvisible />
                            </td>
                            <td className="px-2 py-1 whitespace-pre bg-emerald-500/5 text-emerald-800 dark:text-emerald-200">
                              <CellValue value={ch.after} showInvisible />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="text-xs text-slate-400">No existing values change{(dryRun.preview.addedColumns || []).length ? ' (the fix only adds column(s))' : ''}.</div>
                )}
                <div className="text-[10.5px] text-slate-400">
                  · = space, ⇥ = tab, ↵ = line break, ⍽ = non-breaking space (shown so you can see what is removed).
                </div>
              </div>
            )}

            {/* Side-by-Side Before vs After Tables */}
            <div className="grid md:grid-cols-2 gap-3">
              {/* BEFORE */}
              <div className="space-y-1">
                <div className="text-xs font-bold text-rose-500">BEFORE ({dryRun.preview.sampleBefore.length} sample rows)</div>
                <div className="overflow-auto max-h-60 rounded-xl border border-rose-500/30">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-rose-500/10 sticky top-0">
                      <tr>
                        {dryRun.preview.columns.slice(0, 8).map((c) => (
                          <th key={c.name} className="px-2 py-1.5 font-mono font-bold whitespace-nowrap">
                            {c.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {dryRun.preview.sampleBefore.slice(0, 12).map((r, ri) => (
                        <tr key={ri}>
                          {dryRun.preview.columns.slice(0, 8).map((c) => {
                            const beforeVal = r[c.name];
                            const afterVal = dryRun.preview.sampleAfter[ri]?.[c.name];
                            const changed =
                              dryRun.preview.rowDelta === 0 &&
                              String(beforeVal ?? '__NULL__') !== String(afterVal ?? '__NULL__');
                            return (
                              <td
                                key={c.name}
                                className={`px-2 py-1 whitespace-nowrap max-w-[140px] truncate ${
                                  changed ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold' : ''
                                }`}
                              >
                                <CellValue value={beforeVal} showInvisible={changed} />
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* AFTER */}
              <div className="space-y-1">
                <div className="text-xs font-bold text-emerald-500">AFTER ({dryRun.preview.sampleAfter.length} sample rows)</div>
                <div className="overflow-auto max-h-60 rounded-xl border border-emerald-500/30">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-500/10 sticky top-0">
                      <tr>
                        {dryRun.preview.columns.slice(0, 8).map((c) => (
                          <th key={c.name} className="px-2 py-1.5 font-mono font-bold whitespace-nowrap">
                            {c.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {dryRun.preview.sampleAfter.slice(0, 12).map((r, ri) => (
                        <tr key={ri}>
                          {dryRun.preview.columns.slice(0, 8).map((c) => {
                            const afterVal = r[c.name];
                            const beforeVal = dryRun.preview.sampleBefore[ri]?.[c.name];
                            const changed =
                              dryRun.preview.rowDelta === 0 &&
                              String(beforeVal ?? '__NULL__') !== String(afterVal ?? '__NULL__');
                            return (
                              <td
                                key={c.name}
                                className={`px-2 py-1 whitespace-nowrap max-w-[140px] truncate ${
                                  changed ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold' : ''
                                }`}
                              >
                                <CellValue value={afterVal} showInvisible={changed} />
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <details className="text-xs">
              <summary className="cursor-pointer text-slate-400 font-semibold">View Verified DuckDB SQL</summary>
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
                disabled={Boolean(activeFindingId)}
                onClick={() => applySingleFix(dryRun.op, dryRun.label, dryRun.findingId)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                Approve &amp; Apply Reversible Fix
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
