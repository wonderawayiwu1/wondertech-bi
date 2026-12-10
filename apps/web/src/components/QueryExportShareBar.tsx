import React, { useState } from 'react';
import {
  FileCode2,
  FileText,
  FileSpreadsheet,
  Share2,
  Copy,
  ExternalLink,
  Check,
  X,
  Loader2,
  Lock,
  TableProperties
} from 'lucide-react';
import type { ChartConfig, QueryResult, ShareLink } from '@wondertech/shared';
import { apiFetch, getToken } from '../api';
import { swalConfirm, swalInfo, swalPrompt, swalToast } from '../lib/swal';

interface QueryExportShareBarProps {
  workspaceId: string;
  title: string;
  sql: string;
  result: QueryResult;
  chartConfig: ChartConfig;
  insight?: string;
  thinkingSteps?: string[];
  /** When set, shows "Save as Table": the full query (not the preview rows) becomes a workspace table. */
  tableSql?: string;
  /** Called after a table is created or replaced, so the page can reload its table list. */
  onTableSaved?: (tableName: string) => void;
}

interface SavedTableResponse {
  tableName: string;
  replaced: boolean;
  rowCount: number;
  columns: { name: string; type: string }[];
  relationships: string[];
}

export const QueryExportShareBar: React.FC<QueryExportShareBarProps> = ({
  workspaceId,
  title,
  sql,
  result,
  chartConfig,
  insight,
  thinkingSteps,
  tableSql,
  onTableSaved
}) => {
  const [busy, setBusy] = useState<'html' | 'pdf' | 'xlsx' | 'share' | 'table' | null>(null);

  const saveAsTable = async () => {
    const name = await swalPrompt('Save query as a table', {
      text: 'The full result of this query becomes a table you can use in dashboards, slicers, Autopilot and AI chat. You can undo it from Data Prep history.',
      placeholder: 'e.g. finance_all_months',
      confirmText: 'Save table'
    });
    if (!name || !name.trim()) return;
    setBusy('table');
    const send = (replace: boolean) =>
      fetch(`/api/v1/workspaces/${workspaceId}/tables/from-query`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ sql: tableSql, tableName: name.trim(), replace })
      });
    try {
      let resp = await send(false);
      if (resp.status === 409) {
        const body = (await resp.json().catch(() => ({}))) as { tableName?: string };
        const ok = await swalConfirm(
          `Replace "${body.tableName || name}"?`,
          'A table with this name already exists. Its current data is snapshotted first, so you can undo this from Data Prep history.',
          { confirmText: 'Replace table', danger: true }
        );
        if (!ok) return;
        resp = await send(true);
      }
      const data = (await resp.json().catch(() => ({}))) as SavedTableResponse & { error?: string };
      if (!resp.ok) throw new Error(data.error || 'Could not save the table');
      onTableSaved?.(data.tableName);
      window.dispatchEvent(new CustomEvent('wt-tables-changed', { detail: { workspaceId, tableName: data.tableName } }));
      await swalInfo(
        `${data.replaced ? 'Replaced' : 'Created'} table "${data.tableName}"`,
        `${data.rowCount.toLocaleString()} rows · ${data.columns.length} columns (${data.columns.map((c) => c.name).join(', ')}).` +
          (data.relationships.length ? ` Linked: ${data.relationships.join('; ')}.` : '') +
          ' Use it in new visuals, dashboards and Autopilot like any uploaded table.',
        'success'
      );
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Could not save the table', 'error');
    } finally {
      setBusy(null);
    }
  };
  const [shareOpen, setShareOpen] = useState(false);
  const [shareTitle, setShareTitle] = useState(title);
  const [sharePassword, setSharePassword] = useState('');
  const [shareExpiry, setShareExpiry] = useState('');
  const [createdLink, setCreatedLink] = useState<ShareLink | null>(null);
  const [copied, setCopied] = useState(false);

  const buildPayload = (extra?: Record<string, unknown>) => ({
    title: title || chartConfig.title || 'Analysis Report',
    subtitle: chartConfig.subtitle,
    sql,
    chartConfig,
    rows: result.rows,
    columns: result.columns,
    insight,
    thinkingSteps,
    executionMs: result.executionMs,
    ...extra
  });

  const authHeaders = () => {
    const token = getToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  };

  const exportHtml = async (printMode = false) => {
    setBusy(printMode ? 'pdf' : 'html');
    try {
      const resp = await fetch(`/api/v1/workspaces/${workspaceId}/queries/export/html`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(buildPayload({ printMode }))
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(errText || 'Export failed');
      }
      const html = await resp.text();
      if (printMode) {
        const win = window.open('', '_blank');
        if (!win) {
          swalToast('Pop-up blocked — allow pop-ups to open PDF print view.', 'warning');
          return;
        }
        win.document.open();
        win.document.write(html);
        win.document.close();
        swalToast('Opened print-ready Executive PDF view', 'success');
      } else {
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(title || 'query_report').toLowerCase().replace(/[^a-z0-9]+/g, '_')}.html`;
        a.click();
        URL.revokeObjectURL(url);
        swalToast('Downloaded interactive HTML report (visual + insight + data)', 'success');
      }
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Export failed', 'error');
    } finally {
      setBusy(null);
    }
  };

  const exportExcel = async () => {
    setBusy('xlsx');
    try {
      const resp = await fetch(`/api/v1/workspaces/${workspaceId}/queries/export/xlsx`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(buildPayload())
      });
      if (!resp.ok) throw new Error('Excel export failed');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(title || 'query_report').toLowerCase().replace(/[^a-z0-9]+/g, '_')}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      swalToast('Downloaded Excel workbook (Executive Insight + Query Data sheets)', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Excel export failed', 'error');
    } finally {
      setBusy(null);
    }
  };

  const generateLiveShare = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('share');
    try {
      const link = await apiFetch<ShareLink>(`/api/v1/workspaces/${workspaceId}/queries/share`, {
        method: 'POST',
        body: JSON.stringify({
          title: shareTitle.trim() || title,
          sql,
          chartConfig,
          insight,
          thinkingSteps,
          password: sharePassword.trim() || undefined,
          expiresInDays: shareExpiry ? Number(shareExpiry) : undefined,
          allowExport: true
        })
      });
      setCreatedLink(link);
      swalToast('Live shareable report URL created!', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Could not create live URL', 'error');
    } finally {
      setBusy(null);
    }
  };

  const liveUrl = createdLink ? `${window.location.origin}/share/${createdLink.token}` : '';

  return (
    <>
      <div className="inline-flex flex-wrap items-center gap-1">
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => exportHtml(false)}
          title="Export standalone interactive HTML report with full insight, stats, visual & data"
          className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-blue-500 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          {busy === 'html' ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileCode2 className="w-3 h-3 text-blue-500" />}
          HTML
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => exportHtml(true)}
          title="Export clean Executive PDF report (Print / Save as PDF)"
          className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-rose-500 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          {busy === 'pdf' ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileText className="w-3 h-3 text-rose-500" />}
          PDF
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={exportExcel}
          title="Export multi-sheet Excel (.xlsx) with Executive Insight + Query Data"
          className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-emerald-500 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          {busy === 'xlsx' ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSpreadsheet className="w-3 h-3 text-emerald-500" />}
          Excel
        </button>
        <button
          type="button"
          disabled={Boolean(busy) || !sql?.trim()}
          onClick={() => {
            setShareTitle(title);
            setCreatedLink(null);
            setCopied(false);
            setShareOpen(true);
          }}
          title="Generate a live shareable URL for this individual query & insight"
          className="px-2 py-1 rounded-lg border border-indigo-400/60 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          <Share2 className="w-3 h-3" />
          Live URL
        </button>
        {tableSql !== undefined && (
          <button
            type="button"
            disabled={Boolean(busy) || !tableSql.trim()}
            onClick={saveAsTable}
            title="Save the full result of this query as a new table for dashboards, slicers and Autopilot"
            className="px-2 py-1 rounded-lg border border-emerald-500/60 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            {busy === 'table' ? <Loader2 className="w-3 h-3 animate-spin" /> : <TableProperties className="w-3 h-3" />}
            Save as Table
          </button>
        )}
      </div>

      {/* Live Shareable URL Modal */}
      {shareOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold flex items-center gap-1.5 text-slate-900 dark:text-white">
                  <Share2 className="w-4 h-4 text-indigo-500" /> Share Live Query Report URL
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Anyone with this link sees the live DuckDB visual, full executive insight, verified data table &amp; PDF/CSV export.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShareOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!createdLink ? (
              <form onSubmit={generateLiveShare} className="space-y-3">
                <div>
                  <label className="font-bold text-slate-600 dark:text-slate-300">Report Title</label>
                  <input
                    required
                    value={shareTitle}
                    onChange={(e) => setShareTitle(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                      <Lock className="w-3 h-3" /> Password (Optional)
                    </label>
                    <input
                      type="password"
                      value={sharePassword}
                      onChange={(e) => setSharePassword(e.target.value)}
                      placeholder="Leave blank for public"
                      className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-600 dark:text-slate-300">Expires In (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      value={shareExpiry}
                      onChange={(e) => setShareExpiry(e.target.value)}
                      placeholder="Never"
                      className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShareOpen(false)}
                    className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy === 'share'}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {busy === 'share' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Generate Live URL
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                  <div className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                    Live Report URL Ready{createdLink.hasPassword ? ' (Password Protected)' : ''}:
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      readOnly
                      value={liveUrl}
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(liveUrl);
                        setCopied(true);
                        swalToast('Copied live report URL!', 'success');
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div className="flex justify-between items-center pt-1">
                  <a
                    href={liveUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Open Live Report
                  </a>
                  <button
                    type="button"
                    onClick={() => setShareOpen(false)}
                    className="px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
