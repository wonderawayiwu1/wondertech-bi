import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Calculator,
  Gauge,
  Layers,
  Shuffle,
  Sparkles,
  Eye,
  Wand2,
  Play,
  RefreshCw,
  CheckCircle2,
  Loader2,
  X,
  AlertTriangle,
  Undo2
} from 'lucide-react';
import type {
  DryRunPreviewResult,
  EnrichmentCategory,
  EnrichmentSuggestion,
  WorkspaceEnrichmentReport
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalToast } from '../lib/swal';

const CAT_META: Record<EnrichmentCategory, { label: string; color: string; Icon: React.FC<{ className?: string }> }> = {
  date_intelligence: { label: 'Date & Calendar', color: 'text-teal-600 dark:text-teal-400 bg-teal-500/10 border-teal-500/30', Icon: Calendar },
  calculated_column: { label: 'Calculated Columns', color: 'text-indigo-600 dark:text-indigo-400 bg-indigo-500/10 border-indigo-500/30', Icon: Calculator },
  measure_kpi: { label: 'Measures & KPIs', color: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/30', Icon: Gauge },
  derived_table: { label: 'Derived & Star-Schema', color: 'text-sky-600 dark:text-sky-400 bg-sky-500/10 border-sky-500/30', Icon: Layers },
  reshaping: { label: 'Reshaping', color: 'text-amber-600 dark:text-amber-400 bg-amber-500/10 border-amber-500/30', Icon: Shuffle }
};

interface SmartEnrichmentWorkbenchProps {
  workspaceId: string;
  initialReport?: WorkspaceEnrichmentReport | null;
  onDataChanged?: () => Promise<void> | void;
  compact?: boolean;
}

export const SmartEnrichmentWorkbench: React.FC<SmartEnrichmentWorkbenchProps> = ({
  workspaceId,
  initialReport,
  onDataChanged,
  compact = false
}) => {
  const [report, setReport] = useState<WorkspaceEnrichmentReport | null>(initialReport ?? null);
  const [loading, setLoading] = useState(false);
  const [catFilter, setCatFilter] = useState<'all' | EnrichmentCategory>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [runningBatch, setRunningBatch] = useState(false);
  const [receipts, setReceipts] = useState<{ id: string; title: string; summary: string; status: 'done' | 'error'; time: string }[]>([]);

  const [previewModal, setPreviewModal] = useState<{ suggestion: EnrichmentSuggestion; preview: DryRunPreviewResult } | null>(null);
  const [previewBusyId, setPreviewBusyId] = useState<string | null>(null);

  const loadReport = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<WorkspaceEnrichmentReport>(`/api/v1/workspaces/${workspaceId}/prep/enrichments`);
      setReport(res);
      setSelectedIds(res.suggestions.filter((s) => s.autoRecommended).map((s) => s.id));
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Could not analyze enrichments', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialReport) {
      setReport(initialReport);
      setSelectedIds(initialReport.suggestions.filter((s) => s.autoRecommended).map((s) => s.id));
    } else {
      loadReport();
    }
  }, [workspaceId, initialReport]);

  const filtered = useMemo(() => {
    if (!report) return [];
    return report.suggestions.filter((s) => catFilter === 'all' || s.category === catFilter);
  }, [report, catFilter]);

  const handlePreview = async (s: EnrichmentSuggestion) => {
    setPreviewBusyId(s.id);
    try {
      const preview = await apiFetch<DryRunPreviewResult>(`/api/v1/workspaces/${workspaceId}/prep/enrichments/preview`, {
        method: 'POST',
        body: JSON.stringify(s)
      });
      setPreviewModal({ suggestion: s, preview });
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Preview failed', 'error');
    } finally {
      setPreviewBusyId(null);
    }
  };

  const handleApplyOne = async (s: EnrichmentSuggestion) => {
    setActiveId(s.id);
    try {
      const res = await apiFetch<{ ok: boolean; actionSummary: string }>(`/api/v1/workspaces/${workspaceId}/prep/enrichments/apply`, {
        method: 'POST',
        body: JSON.stringify({ suggestion: s })
      });
      setPreviewModal(null);
      setReceipts((prev) => [
        { id: `r_${Date.now()}`, title: s.title, summary: res.actionSummary, status: 'done', time: new Date().toLocaleTimeString() },
        ...prev.slice(0, 12)
      ]);
      swalToast(`Applied: ${s.title}`, 'success');
      await onDataChanged?.();
      await loadReport();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Enrichment failed';
      setReceipts((prev) => [
        { id: `r_${Date.now()}`, title: s.title, summary: msg, status: 'error', time: new Date().toLocaleTimeString() },
        ...prev.slice(0, 12)
      ]);
      swalToast(msg, 'error');
      return false;
    } finally {
      setActiveId(null);
    }
  };

  const handleRunSelectedLive = async () => {
    if (!report || runningBatch) return;
    const queue = report.suggestions.filter((s) => selectedIds.includes(s.id));
    if (queue.length === 0) return;
    setRunningBatch(true);
    try {
      for (const s of queue) {
        await handleApplyOne(s);
      }
    } finally {
      setRunningBatch(false);
    }
  };

  const handleUndoLast = async () => {
    try {
      const res = await apiFetch<{ restored: { label: string } }>(`/api/v1/workspaces/${workspaceId}/prep/undo`, { method: 'POST' });
      swalToast(`Restored: ${res.restored.label}`, 'info');
      await onDataChanged?.();
      await loadReport();
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Nothing to undo', 'warning');
    }
  };

  return (
    <div className="space-y-3">
      {/* Header Banner */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-extrabold flex items-center gap-1.5 text-slate-900 dark:text-white">
            <Sparkles className="w-4 h-4 text-indigo-500" />
            Smart Power BI Modeling &amp; Enrichment Engine
            {report && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                {report.totalSuggestions} suggestion(s) · {report.scannedTables} table(s)
              </span>
            )}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Auto-detects Master Calendar tables, Calculated Columns, Canonical Measures, Star-Schema/CLV/Bridge tables, Unpivoting &amp; Subtotal removal.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleUndoLast}
            disabled={runningBatch}
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" /> Undo Last
          </button>
          <button
            type="button"
            onClick={loadReport}
            disabled={loading}
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Re-Scan Model
          </button>
          {selectedIds.length > 0 && (
            <button
              type="button"
              disabled={runningBatch || Boolean(activeId)}
              onClick={handleRunSelectedLive}
              className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-indigo-600 hover:bg-indigo-500 text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              {runningBatch ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Apply Selected Live ({selectedIds.length})
            </button>
          )}
        </div>
      </div>

      {/* Live Action Receipts */}
      {receipts.length > 0 && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
            <span>Applied Enrichments (Live Receipts)</span>
            <button type="button" onClick={() => setReceipts([])} className="text-slate-400 hover:text-slate-600 cursor-pointer">
              Clear
            </button>
          </div>
          {receipts.map((r) => (
            <div key={r.id} className="rounded-lg bg-white dark:bg-slate-950/80 border border-emerald-500/20 px-3 py-2 text-xs space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold flex items-center gap-1.5">
                  {r.status === 'done' ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> : <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />}
                  {r.title}
                </span>
                <span className="text-[10px] text-slate-400">{r.time}</span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">{r.summary}</p>
            </div>
          ))}
        </div>
      )}

      {/* Category Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setCatFilter('all')}
          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
            catFilter === 'all' ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
          }`}
        >
          All ({report?.totalSuggestions ?? 0})
        </button>
        {(Object.keys(CAT_META) as EnrichmentCategory[]).map((cat) => {
          const cnt = report?.byCategory?.[cat] ?? 0;
          if (cnt === 0) return null;
          const Icon = CAT_META[cat].Icon;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setCatFilter(cat)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                catFilter === cat ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
              }`}
            >
              <Icon className="w-3 h-3" />
              {CAT_META[cat].label} ({cnt})
            </button>
          );
        })}
      </div>

      {/* Suggestion Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 py-8 text-center space-y-1.5">
          <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
          <div className="text-sm font-bold text-emerald-700 dark:text-emerald-300">Model Fully Enriched</div>
          <p className="text-xs text-slate-500">All recommended Date tables, Calculated Columns, Measures, and Reshaping steps are already in place.</p>
        </div>
      ) : (
        <div className={`space-y-2.5 ${compact ? 'max-h-[560px]' : 'max-h-[640px]'} overflow-auto pr-1`}>
          {filtered.map((s) => {
            const meta = CAT_META[s.category];
            const Icon = meta.Icon;
            const checked = selectedIds.includes(s.id);
            const isBusy = activeId === s.id;
            const isPrevBusy = previewBusyId === s.id;

            return (
              <div
                key={s.id}
                className={`rounded-xl border p-3.5 space-y-2 transition ${
                  isBusy ? 'border-indigo-500 bg-indigo-500/5' : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedIds((prev) => (e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)))
                      }
                      className="mt-1 accent-indigo-600"
                    />
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${meta.color}`}>
                          <Icon className="w-3 h-3" /> {meta.label}
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {s.impactBadge}
                        </span>
                        {s.autoRecommended && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                            AI Recommended
                          </span>
                        )}
                        <span className="text-[11px] font-mono text-slate-500">{s.tableName}</span>
                      </div>
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100">{s.title}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{s.rationale}</div>
                      <div className="text-[10.5px] font-mono px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 text-slate-700 dark:text-sky-300 overflow-x-auto">
                        {s.formulaPreview}
                      </div>
                    </div>
                  </label>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isPrevBusy || isBusy || runningBatch}
                      onClick={() => handlePreview(s)}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-indigo-400/50 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 inline-flex items-center gap-1 cursor-pointer"
                    >
                      {isPrevBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                      Preview
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || runningBatch}
                      onClick={() => handleApplyOne(s)}
                      className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                      {isBusy ? 'Applying...' : 'Apply'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Dry-Run Preview Modal */}
      {previewModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-4xl max-h-[88vh] overflow-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold flex items-center gap-2">
                  <Eye className="w-5 h-5 text-indigo-500" />
                  Live Dry-Run Preview: {previewModal.suggestion.title}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Executed safely on a staging copy in {previewModal.preview.executionMs}ms — your workspace is untouched until you approve.
                </p>
              </div>
              <button type="button" onClick={() => setPreviewModal(null)} className="p-1.5 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {previewModal.preview.whatItWillDo && (
              <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/30 p-3.5 text-xs text-indigo-800 dark:text-indigo-200">
                <div className="font-bold text-indigo-600 dark:text-indigo-400 mb-0.5">What This Transformation Will Create:</div>
                {previewModal.preview.whatItWillDo}
              </div>
            )}

            {previewModal.preview.sampleAfter.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                  Sample Result ({previewModal.preview.rowsAfter.toLocaleString()} total rows · {previewModal.preview.columnsAfter} columns)
                </div>
                <div className="overflow-auto max-h-60 rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-100 dark:bg-slate-950 sticky top-0">
                      <tr>
                        {previewModal.preview.columns.slice(0, 12).map((c) => (
                          <th key={c.name} className="px-2.5 py-1.5 font-mono font-bold whitespace-nowrap">{c.name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {previewModal.preview.sampleAfter.slice(0, 12).map((r, ri) => (
                        <tr key={ri}>
                          {previewModal.preview.columns.slice(0, 12).map((c) => (
                            <td key={c.name} className="px-2.5 py-1 whitespace-nowrap max-w-[180px] truncate">
                              {r[c.name] === null || r[c.name] === undefined ? '—' : String(r[c.name])}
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
              <summary className="cursor-pointer text-slate-400 font-semibold">View Verified DuckDB SQL</summary>
              <pre className="mt-1.5 p-2.5 rounded-lg bg-slate-100 dark:bg-slate-950 font-mono text-[11px] overflow-auto">
                {previewModal.preview.sql}
              </pre>
            </details>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(activeId)}
                onClick={() => handleApplyOne(previewModal.suggestion)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" /> Approve &amp; Apply Transformation
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
