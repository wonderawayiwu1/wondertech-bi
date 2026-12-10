import React, { useEffect, useRef, useState } from 'react';
import {
  MessageSquareText,
  Send,
  Sparkles,
  Code2,
  Pin,
  Table as TableIcon,
  BarChart3,
  Play,
  CheckCircle2
} from 'lucide-react';
import type { AskAIResponse, ChartType, Dashboard, QueryResult, SavedQuestion } from '@wondertech/shared';
import { apiFetch } from '../api';
import { handleChatComposerKeyDown } from '../lib/chatKeyboard';
import { VisualRenderer } from '../visuals/VisualRenderer';
import { MarkdownView } from '../components/MarkdownView';

interface AskAIPageProps {
  workspaceId: string;
  darkMode: boolean;
}

interface QAEntry {
  id: string;
  question: string;
  response: AskAIResponse;
  activeTab: 'visual' | 'table' | 'sql';
  overrideChartType?: ChartType;
  editableSql: string;
  pinned?: boolean;
}

const STARTER_PROMPTS = [
  'What is our total revenue, profit, and margin percentage by region?',
  'Show monthly revenue and profit trend over time with anomaly detection',
  'Which top 10 products generate the highest profit?',
  'Show profit contribution by category as a waterfall bridge',
  'Show revenue share by customer segment as a donut chart'
];

export const AskAIPage: React.FC<AskAIPageProps> = ({ workspaceId, darkMode }) => {
  const [question, setQuestion] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [entries, setEntries] = useState<QAEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [targetDashId, setTargetDashId] = useState('');

  useEffect(() => {
    apiFetch<Dashboard[]>(`/api/v1/workspaces/${workspaceId}/dashboards`)
      .then((list) => {
        setDashboards(list);
        if (list[0]) setTargetDashId(list[0].id);
      })
      .catch(() => {});
  }, [workspaceId]);

  const ask = async (qText?: string) => {
    const promptText = (qText ?? question).trim();
    if (!promptText) return;
    setLoading(true);
    setError('');
    try {
      const history = entries.flatMap((e) => [
        { role: 'user' as const, content: e.question },
        { role: 'assistant' as const, content: e.response.answer, sql: e.response.sql }
      ]);
      const resp = await apiFetch<AskAIResponse>('/api/v1/ai/ask', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, question: promptText, history })
      });
      setEntries((prev) => [
        {
          id: `qa_${Date.now()}`,
          question: promptText,
          response: resp,
          activeTab: 'visual',
          editableSql: resp.sql
        },
        ...prev
      ]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to answer question');
    } finally {
      setLoading(false);
    }
  };

  const rerunEditedSql = async (entryId: string) => {
    const target = entries.find((e) => e.id === entryId);
    if (!target) return;
    try {
      const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/query/sql`, {
        method: 'POST',
        body: JSON.stringify({ sql: target.editableSql })
      });
      setEntries((prev) =>
        prev.map((e) =>
          e.id === entryId
            ? { ...e, response: { ...e.response, sql: res.sql, result: res }, activeTab: 'visual' }
            : e
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SQL execution error');
    }
  };

  const pinToDashboard = async (entry: QAEntry) => {
    const dash = dashboards.find((d) => d.id === targetDashId) || dashboards[0];
    const cfg = {
      ...entry.response.chartConfig,
      chartType: entry.overrideChartType || entry.response.chartConfig.chartType
    };
    // Persist in Saved Chat Insights + promote directly to dashboard (deduplicated, with provenance)
    await apiFetch(`/api/v1/workspaces/${workspaceId}/chat-insights`, {
      method: 'POST',
      body: JSON.stringify({
        title: cfg.title || entry.question.slice(0, 60),
        kind: 'chart_and_insight',
        mode: 'live',
        originalQuestion: entry.question,
        sql: entry.response.sql,
        chartConfig: cfg,
        insightText: entry.response.answer,
        snapshotRows: entry.response.result?.rows?.slice(0, 100),
        snapshotColumns: entry.response.result?.columns,
        verified: entry.response.verified !== false,
        verificationWarnings: entry.response.verificationWarnings,
        dashboardId: dash?.id
      })
    });
    setEntries((prev) => prev.map((e) => (e.id === entry.id ? { ...e, pinned: true } : e)));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight flex items-center gap-2">
            <MessageSquareText className="w-5 h-5 text-blue-400" /> Ask Anything — Interactive AI Analyst
          </h1>
          <p className="text-xs text-slate-400">
            Ask any follow-up business question at any stage. Get grounded DuckDB interpretation, a live Power BI/Tableau visual, sortable data table, and editable SQL.
          </p>
        </div>
        {dashboards.length > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">Pin Target:</span>
            <select
              value={targetDashId}
              onChange={(e) => setTargetDashId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 text-[#22242B] dark:text-white"
            >
              {dashboards.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Prompt Input Box */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
        className="rounded-2xl border border-blue-500/40 bg-white dark:bg-slate-900/80 p-4 space-y-3 shadow-lg"
      >
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={2}
            value={question}
            onChange={(e) => {
              setQuestion(e.target.value);
              const el = e.target;
              el.style.height = 'auto';
              el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
            }}
            onKeyDown={(e) => {
              const result = handleChatComposerKeyDown(e, {
                value: question,
                busy: loading,
                onSubmit: () => ask()
              });
              if (result === 'newline' && textareaRef.current) {
                const el = textareaRef.current;
                const start = el.selectionStart ?? 0;
                const end = el.selectionEnd ?? 0;
                setQuestion(`${question.slice(0, start)}\n${question.slice(end)}`);
                el.selectionStart = start + 1;
                el.selectionEnd = start + 1;
                el.style.height = 'auto';
                el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
              }
            }}
            placeholder="Ask anything about your data... (Enter to send, Shift+Enter for a new line)"
            className="flex-1 px-4 py-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-sm focus:outline-none focus:border-blue-500 resize-none max-h-[180px]"
          />
          <button
            type="submit"
            disabled={loading || !question.trim()}
            className="px-5 py-3 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Send className="w-4 h-4" /> {loading ? 'Analyzing...' : 'Ask AI'}
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {STARTER_PROMPTS.map((sp, i) => (
            <button
              key={i}
              type="button"
              onClick={() => ask(sp)}
              className="text-[11px] px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-blue-600/20 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              <Sparkles className="w-3 h-3 inline mr-1 text-cyan-400" />
              {sp}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <div className="px-4 py-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-300">{error}</div>
      )}

      {/* Answer Cards */}
      <div className="space-y-5">
        {entries.map((entry) => {
          const activeCfg = {
            ...entry.response.chartConfig,
            chartType: entry.overrideChartType || entry.response.chartConfig.chartType
          };
          return (
            <div
              key={entry.id}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-5 space-y-4 shadow"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-extrabold text-blue-400">&ldquo;{entry.question}&rdquo;</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {entry.response.providerUsed} • DuckDB verified ({entry.response.result.rowCount} rows in {entry.response.result.executionMs}ms)
                    {entry.response.repaired && ' • Auto-Repaired SQL'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {/* 1-Click Chart Switcher */}
                  <select
                    value={activeCfg.chartType}
                    onChange={(e) =>
                      setEntries((prev) =>
                        prev.map((x) =>
                          x.id === entry.id ? { ...x, overrideChartType: e.target.value as ChartType, activeTab: 'visual' } : x
                        )
                      )
                    }
                    className="text-xs px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                  >
                    {(['bar', 'bar_horizontal', 'area', 'line', 'combo', 'waterfall', 'donut', 'treemap', 'funnel', 'heatmap', 'scatter', 'kpi', 'table'] as ChartType[]).map(
                      (ct) => (
                        <option key={ct} value={ct}>Visual: {ct}</option>
                      )
                    )}
                  </select>
                  <button
                    onClick={() => pinToDashboard(entry)}
                    disabled={entry.pinned}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:bg-emerald-600"
                  >
                    {entry.pinned ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" /> Pinned!
                      </>
                    ) : (
                      <>
                        <Pin className="w-3.5 h-3.5" /> Pin to Dashboard
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Grounded Interpretation Box */}
              <div className="p-3.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs md:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                <div className="font-bold text-cyan-400 mb-1">AI Interpretation</div>
                <MarkdownView text={entry.response.answer} compact />
              </div>

              {/* 3 Interactive Tabs: Visual / Data Table / Verified SQL */}
              <div className="flex items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-2 text-xs">
                {(['visual', 'table', 'sql'] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() =>
                      setEntries((prev) => prev.map((x) => (x.id === entry.id ? { ...x, activeTab: t } : x)))
                    }
                    className={`px-3 py-1 rounded-lg font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                      entry.activeTab === t ? 'bg-blue-600 text-white' : 'text-slate-400 hover:bg-slate-800'
                    }`}
                  >
                    {t === 'visual' && <><BarChart3 className="w-3.5 h-3.5" /> Interactive Visual</>}
                    {t === 'table' && <><TableIcon className="w-3.5 h-3.5" /> Data Grid ({entry.response.result.rowCount})</>}
                    {t === 'sql' && <><Code2 className="w-3.5 h-3.5" /> Verified SQL (Editable)</>}
                  </button>
                ))}
              </div>

              {entry.activeTab === 'visual' && (
                <VisualRenderer
                  config={activeCfg}
                  rows={entry.response.result.rows}
                  columns={entry.response.result.columns}
                  darkMode={darkMode}
                  height="auto"
                />
              )}

              {entry.activeTab === 'table' && (
                <VisualRenderer
                  config={{ ...activeCfg, chartType: 'table', inCellDataBars: true, conditionalFormatting: true }}
                  rows={entry.response.result.rows}
                  columns={entry.response.result.columns}
                  darkMode={darkMode}
                  height="auto"
                />
              )}

              {entry.activeTab === 'sql' && (
                <div className="space-y-2">
                  <textarea
                    rows={4}
                    value={entry.editableSql}
                    onChange={(e) =>
                      setEntries((prev) =>
                        prev.map((x) => (x.id === entry.id ? { ...x, editableSql: e.target.value } : x))
                      )
                    }
                    className="w-full p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 font-mono text-xs text-[#22242B] dark:text-cyan-300"
                  />
                  <button
                    onClick={() => rerunEditedSql(entry.id)}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" /> Re-run Edited SQL
                  </button>
                </div>
              )}

              {/* Clickable Follow-Up Suggestions */}
              {entry.response.followUpSuggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <span className="text-[11px] text-slate-500 font-semibold">Follow-up:</span>
                  {entry.response.followUpSuggestions.map((fu, i) => (
                    <button
                      key={i}
                      onClick={() => ask(fu)}
                      className="text-[11px] px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-blue-600/20 text-slate-500 dark:text-slate-300 cursor-pointer"
                    >
                      {fu}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
