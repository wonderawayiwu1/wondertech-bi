import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  Trash2,
  Pin,
  Code2,
  LayoutDashboard,
  Bot,
  RotateCcw,
  CheckCircle2
} from 'lucide-react';
import type { ChartConfig, ChartType, Dashboard, QueryResult, WorkspaceHealthAudit, WorkspaceEnrichmentReport } from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalConfirm, swalToast } from '../lib/swal';
import { VisualRenderer } from '../visuals/VisualRenderer';
import { LiveAuditWorkbench } from '../components/LiveAuditWorkbench';
import { SmartEnrichmentWorkbench } from '../components/SmartEnrichmentWorkbench';
import { QueryExportShareBar } from '../components/QueryExportShareBar';
import { stripMarkdown } from '../lib/text';
import { MarkdownView } from '../components/MarkdownView';

export interface SavedBotVisual {
  id: string;
  title: string;
  sql: string;
  result: QueryResult;
  chartConfig: ChartConfig;
  insight?: string;
  thinkingSteps?: string[];
  wonderPrepAudit?: WorkspaceHealthAudit;
  wonderPrepEnrichments?: WorkspaceEnrichmentReport;
  createdAt: string;
}

interface WonderBotCanvasPageProps {
  workspaceId: string;
  darkMode: boolean;
  visuals: SavedBotVisual[];
  onUpdateChartType: (id: string, nextType: ChartType) => void;
  onRemoveVisual: (id: string) => void;
  onClearAll: () => void;
  onNavigate: (tab: 'dashboards' | 'autopilot' | 'explore') => void;
}

const CHART_TYPES: ChartType[] = [
  'bar',
  'bar_horizontal',
  'bar_stacked',
  'line',
  'area',
  'combo',
  'donut',
  'pie',
  'treemap',
  'funnel',
  'waterfall',
  'map',
  'kpi',
  'multi_kpi',
  'cards',
  'table',
  'pivot'
];

export const WonderBotCanvasPage: React.FC<WonderBotCanvasPageProps> = ({
  workspaceId,
  darkMode,
  visuals,
  onUpdateChartType,
  onRemoveVisual,
  onClearAll,
  onNavigate
}) => {
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [targetDashId, setTargetDashId] = useState('');
  const [pinnedIds, setPinnedIds] = useState<Record<string, boolean>>({});
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    apiFetch<Dashboard[]>(`/api/v1/workspaces/${workspaceId}/dashboards`)
      .then((list) => {
        setDashboards(list);
        if (list[0]) setTargetDashId(list[0].id);
      })
      .catch(() => {});
  }, [workspaceId]);

  const pinVisualToDashboard = async (v: SavedBotVisual) => {
    try {
      const savedQ = await apiFetch<{ id: string }>(`/api/v1/workspaces/${workspaceId}/questions`, {
        method: 'POST',
        body: JSON.stringify({
          name: stripMarkdown(v.title),
          description: v.insight || 'Created via WonderBot Chat',
          collectionName: 'WonderBot Chat',
          mode: 'sql',
          sql: v.sql,
          chartConfig: v.chartConfig,
          aiInsight: v.insight
        })
      });

      let dashId = targetDashId;
      if (!dashId) {
        const created = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards`, {
          method: 'POST',
          body: JSON.stringify({ name: 'WonderBot Executive Report' })
        });
        dashId = created.id;
        setDashboards((prev) => [created, ...prev]);
        setTargetDashId(created.id);
      }

      const detail = await apiFetch<{ dashboard: Dashboard }>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashId}`);
      const pages = [...detail.dashboard.pages];
      // Never the landing ("Home") page: it only shows navigation tiles, so a card there is invisible.
      let idx = pages.findIndex((p) => p.kind !== 'landing');
      if (idx < 0) {
        pages.push({ id: `page_${Date.now()}`, name: pages.length ? 'Pinned Visuals' : 'Overview', kind: 'report', slicers: [], whatIfParams: [], cards: [] });
        idx = pages.length - 1;
      }
      const targetPage = { ...pages[idx] };
      const isKpi = v.chartConfig.chartType === 'kpi';
      const bottom = targetPage.cards.reduce((m, c) => Math.max(m, (c.y || 0) + (c.h || 4)), 0);
      targetPage.cards = [
        ...targetPage.cards,
        {
          id: `card_${Date.now()}`,
          kind: 'question',
          questionId: savedQ.id,
          x: 0,
          y: bottom,
          w: isKpi ? 4 : 12,
          h: isKpi ? 3 : 7
        }
      ];
      pages[idx] = targetPage;

      await apiFetch(`/api/v1/workspaces/${workspaceId}/dashboards/${dashId}`, {
        method: 'PUT',
        body: JSON.stringify({ pages })
      });

      setPinnedIds((prev) => ({ ...prev, [v.id]: true }));
      const dashName = dashboards.find((d) => d.id === dashId)?.name || detail.dashboard.name;
      setStatusMsg(`Pinned "${stripMarkdown(v.title)}" to "${dashName}", page "${targetPage.name}" (bottom of the page).`);
    } catch (err) {
      setStatusMsg(`Pin failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-4 shadow-2xs">
        <div>
          <h1 className="text-base md:text-lg font-extrabold tracking-tight flex items-center gap-2 text-[#22242B] dark:text-white">
            <Sparkles className="w-5 h-5 text-[#509EE3]" /> WonderBot Chat Visuals ({visuals.length})
          </h1>
          <p className="text-xs text-[#696E7B] dark:text-slate-400">
            Dedicated workspace for visuals generated from the right-hand WonderBot chat — saved across refreshes without interrupting your AI Autopilot or Dashboards.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('dashboards')}
            className="px-3 py-1.5 rounded-xl border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-[#509EE3] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LayoutDashboard className="w-3.5 h-3.5 text-[#509EE3]" /> Back to Dashboards
          </button>
          <button
            type="button"
            onClick={() => onNavigate('autopilot')}
            className="px-3 py-1.5 rounded-xl border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-[#509EE3] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Bot className="w-3.5 h-3.5 text-[#88BF4D]" /> Back to AI Autopilot
          </button>
          {visuals.length > 0 && (
            <button
              type="button"
              onClick={async () => {
                const ok = await swalConfirm('Clear WonderBot Canvas?', 'All generated chat visuals in this workspace will be removed.', {
                  confirmText: 'Clear All',
                  danger: true
                });
                if (ok) {
                  onClearAll();
                  swalToast('Cleared WonderBot Canvas', 'info');
                }
              }}
              className="px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Clear All
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div className="px-4 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" /> {statusMsg}
          </span>
          <button type="button" onClick={() => setStatusMsg('')} className="cursor-pointer font-bold">
            ✕
          </button>
        </div>
      )}

      {visuals.length === 0 ? (
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-3">
          <Sparkles className="w-10 h-10 text-[#509EE3] mx-auto opacity-80" />
          <div className="text-sm font-bold text-[#22242B] dark:text-white">No WonderBot chat visuals yet</div>
          <p className="text-xs text-[#696E7B] dark:text-slate-400 max-w-md mx-auto">
            Ask any question in the right-hand WonderBot chat panel. Every chart, map, or table it creates will appear here and stay saved across page refreshes until you manually remove it.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {dashboards.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-[#696E7B] dark:text-slate-400">
              <span className="font-bold">Pin target dashboard:</span>
              <select
                value={targetDashId}
                onChange={(e) => setTargetDashId(e.target.value)}
                className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 text-[#22242B] dark:text-white text-xs"
              >
                {dashboards.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {visuals.map((v) => (
            <div
              key={v.id}
              className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 shadow-2xs overflow-hidden"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm md:text-base font-extrabold text-[#22242B] dark:text-white">{stripMarkdown(v.title)}</div>
                  {v.insight && (
                    <MarkdownView text={v.insight} compact className="text-xs text-[#696E7B] dark:text-slate-400 mt-0.5" />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <QueryExportShareBar
                    workspaceId={workspaceId}
                    title={v.title}
                    sql={v.sql}
                    result={v.result}
                    chartConfig={v.chartConfig}
                    insight={v.insight}
                    thinkingSteps={v.thinkingSteps}
                  />
                  <select
                    value={v.chartConfig.chartType}
                    onChange={(e) => onUpdateChartType(v.id, e.target.value as ChartType)}
                    className="text-xs px-2 py-1 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-[#22242B] dark:text-white cursor-pointer"
                  >
                    {CHART_TYPES.map((ct) => (
                      <option key={ct} value={ct}>
                        {ct}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => pinVisualToDashboard(v)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition ${
                      pinnedIds[v.id]
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                        : 'bg-[#509EE3] hover:bg-[#3d8bd0] text-white'
                    }`}
                  >
                    <Pin className="w-3.5 h-3.5" /> {pinnedIds[v.id] ? 'Pinned' : 'Pin to Dashboard'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveVisual(v.id)}
                    title="Delete this visual"
                    className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-500/30 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {v.wonderPrepEnrichments || v.title.startsWith('WonderPrep Smart Enrichments') ? (
                <SmartEnrichmentWorkbench
                  workspaceId={workspaceId}
                  initialReport={v.wonderPrepEnrichments}
                  compact
                />
              ) : v.wonderPrepAudit || v.title.startsWith('WonderPrep Health Audit') ? (
                <LiveAuditWorkbench
                  workspaceId={workspaceId}
                  initialAudit={v.wonderPrepAudit}
                  compact
                />
              ) : (
                <div className="rounded-xl bg-[#F9FBFC] dark:bg-slate-950/60 border border-[#E8EDF3] dark:border-slate-800 p-3 overflow-hidden">
                  <VisualRenderer
                    config={v.chartConfig}
                    rows={v.result.rows}
                    columns={v.result.columns}
                    darkMode={darkMode}
                    height="auto"
                  />
                </div>
              )}

              <details className="text-xs">
                <summary className="cursor-pointer text-[#509EE3] inline-flex items-center gap-1 font-semibold">
                  <Code2 className="w-3.5 h-3.5" /> Inspect Verified DuckDB SQL ({v.result.rowCount} rows in {v.result.executionMs}ms)
                </summary>
                <pre className="mt-2 p-3 rounded-xl bg-slate-950 text-sky-300 font-mono text-[11px] overflow-x-auto">
                  {v.sql}
                </pre>
              </details>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
