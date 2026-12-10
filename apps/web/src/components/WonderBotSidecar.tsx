import React, { useEffect, useRef, useState } from 'react';
import {
  RotateCcw,
  X,
  ArrowUp,
  Bot,
  Sparkles,
  Database,
  Calculator,
  BookOpen,
  ExternalLink,
  Globe,
  History,
  Plus,
  Trash2,
  LayoutDashboard,
  Check
} from 'lucide-react';
import type {
  AskAIResponse,
  ChartConfig,
  Dashboard,
  QueryResult,
  SavedChatInsightKind,
  TableSchema,
  CalculatedMeasure,
  GlossaryTerm,
  WebSearchResponse,
  ChatSessionRecord,
  WorkspaceHealthAudit,
  WorkspaceEnrichmentReport
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { stripMarkdown } from '../lib/text';
import { handleChatComposerKeyDown } from '../lib/chatKeyboard';

export interface CanvasDrivePayload {
  title: string;
  sql: string;
  result: QueryResult;
  chartConfig: ChartConfig;
  insight?: string;
  thinkingSteps?: string[];
  wonderPrepAudit?: WorkspaceHealthAudit;
  wonderPrepEnrichments?: WorkspaceEnrichmentReport;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  response?: AskAIResponse;
  webSearch?: WebSearchResponse;
}

interface WonderBotSidecarProps {
  workspaceId: string;
  currentSql?: string;
  currentChartConfig?: ChartConfig;
  onClose: () => void;
  onDriveCanvas: (payload: CanvasDrivePayload) => void;
  onLaunchBriefAutopilot?: (brief: string) => void;
}

/** A pasted project brief (several KPIs / a dashboard spec) is better served by the Autopilot than by one chart. */
export function isDashboardBrief(text: string): boolean {
  return text.length > 220 || /\b(dashboard|kpis?)\b/i.test(text) || (text.match(/(^|\s)\d\.\s/g) || []).length >= 2;
}

function renderFormattedText(raw: string): React.ReactNode {
  const parts = raw.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((p, idx) =>
    p.startsWith('**') && p.endsWith('**') ? (
      <strong key={idx} className="font-bold text-[#22242B] dark:text-white">
        {p.slice(2, -2)}
      </strong>
    ) : (
      <span key={idx}>{p}</span>
    )
  );
}

export const WonderBotSidecar: React.FC<WonderBotSidecarProps> = ({
  workspaceId,
  currentSql,
  currentChartConfig,
  onClose,
  onDriveCanvas,
  onLaunchBriefAutopilot
}) => {
  const [turns, setTurns] = useState<ChatTurn[]>(() => {
    try {
      const saved = localStorage.getItem(`wtbi_chat_${workspaceId}`);
      return saved ? (JSON.parse(saved) as ChatTurn[]) : [];
    } catch {
      return [];
    }
  });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [starters, setStarters] = useState<string[]>([]);
  const [mentionItems, setMentionItems] = useState<{ label: string; kind: 'table' | 'metric' | 'glossary' }[]>([]);
  const [showMentions, setShowMentions] = useState(false);
  const [webMode, setWebMode] = useState(false);
  const [sessions, setSessions] = useState<ChatSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => `chat_${Date.now()}`);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [promotingTurnId, setPromotingTurnId] = useState<string | null>(null);
  const [promoteDashId, setPromoteDashId] = useState<string>('');
  const [promoteKind, setPromoteKind] = useState<SavedChatInsightKind>('chart_and_insight');
  const [promoteMode, setPromoteMode] = useState<'live' | 'snapshot'>('live');
  const [promotedTurns, setPromotedTurns] = useState<Record<string, string>>({});
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const loadChatSessions = () => {
    apiFetch<ChatSessionRecord[]>(`/api/v1/workspaces/${workspaceId}/chat-sessions`)
      .then(setSessions)
      .catch(() => setSessions([]));
  };

  useEffect(() => {
    apiFetch<Dashboard[]>(`/api/v1/workspaces/${workspaceId}/dashboards`)
      .then((list) => {
        const arr = Array.isArray(list) ? list : [];
        setDashboards(arr);
        if (arr.length > 0 && !promoteDashId) setPromoteDashId(arr[0].id);
      })
      .catch(() => {});
  }, [workspaceId]);

  const promoteTurnToDashboard = async (turn: ChatTurn) => {
    const prevUser = [...turns]
      .slice(0, turns.indexOf(turn))
      .reverse()
      .find((x) => x.role === 'user')?.text;
    const resp = turn.response;
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/chat-insights`, {
        method: 'POST',
        body: JSON.stringify({
          title: stripMarkdown(resp?.chartConfig?.title || '') || (prevUser || 'Chat Insight').slice(0, 80),
          kind: resp ? promoteKind : 'insight',
          mode: resp?.sql ? promoteMode : 'snapshot',
          originalQuestion: prevUser || turn.text.slice(0, 120),
          sql: resp?.sql,
          chartConfig: resp?.chartConfig,
          insightText: turn.text,
          snapshotRows: resp?.result?.rows?.slice(0, 100),
          snapshotColumns: resp?.result?.columns,
          verified: resp?.verified !== false,
          verificationWarnings: resp?.verificationWarnings,
          dashboardId: promoteDashId || undefined
        })
      });
      const dashName = dashboards.find((d) => d.id === promoteDashId)?.name;
      setPromotedTurns((prev) => ({
        ...prev,
        [turn.id]: dashName ? `Added to "${dashName}"` : 'Saved to Chat Insights'
      }));
      setPromotingTurnId(null);
    } catch {
      setPromotedTurns((prev) => ({ ...prev, [turn.id]: 'Could not save insight' }));
    }
  };

  useEffect(() => {
    setActiveSessionId(`chat_${Date.now()}`);
    setHistoryOpen(false);
    loadChatSessions();
    try {
      const saved = localStorage.getItem(`wtbi_chat_${workspaceId}`);
      setTurns(saved ? (JSON.parse(saved) as ChatTurn[]) : []);
    } catch {
      setTurns([]);
    }
    apiFetch<{ prompts: string[] }>(`/api/v1/workspaces/${workspaceId}/ai/starters`)
      .then((r) => setStarters(r.prompts || []))
      .catch(() => {});

    Promise.all([
      apiFetch<{ tables: TableSchema[]; measures: CalculatedMeasure[] }>(`/api/v1/workspaces/${workspaceId}/model`),
      apiFetch<GlossaryTerm[]>(`/api/v1/workspaces/${workspaceId}/glossary`)
    ])
      .then(([m, g]) => {
        const items: { label: string; kind: 'table' | 'metric' | 'glossary' }[] = [
          ...(m.tables || []).map((t) => ({ label: t.name, kind: 'table' as const })),
          ...(m.measures || []).map((ms) => ({ label: ms.name, kind: 'metric' as const })),
          ...(g || []).map((gl) => ({ label: gl.term, kind: 'glossary' as const }))
        ];
        setMentionItems(items);
      })
      .catch(() => {});
  }, [workspaceId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    try {
      // Persist compact chat history (trim huge row arrays so localStorage never overflows)
      const compact = turns.slice(-30).map((t) => ({
        ...t,
        response: t.response
          ? { ...t.response, result: { ...t.response.result, rows: t.response.result.rows.slice(0, 60) } }
          : undefined
      }));
      localStorage.setItem(`wtbi_chat_${workspaceId}`, JSON.stringify(compact));
    } catch {
      // ignore quota errors
    }
    // Sync chat session to backend vault so user can resume ANY past chat session like ChatGPT!
    if (turns.length > 0 && !busy) {
      const firstUser = turns.find((t) => t.role === 'user')?.text || 'Analysis Chat';
      const title = firstUser.slice(0, 52);
      apiFetch<ChatSessionRecord>(`/api/v1/workspaces/${workspaceId}/chat-sessions`, {
        method: 'POST',
        body: JSON.stringify({
          id: activeSessionId,
          title,
          messages: turns.map((t) => ({
            id: t.id,
            role: t.role,
            text: t.text,
            sql: t.response?.sql,
            chartTitle: t.response?.chartConfig?.title,
            timestamp: new Date().toISOString()
          }))
        })
      })
        .then((savedRec) => {
          setSessions((prev) => [savedRec, ...prev.filter((s) => s.id !== savedRec.id)]);
        })
        .catch(() => {});
    }
  }, [turns, busy, workspaceId, activeSessionId]);

  const sendPrompt = async (promptText?: string) => {
    const q = (promptText ?? input).trim();
    if (!q || busy) return;
    setInput('');
    setShowMentions(false);

    const userTurn: ChatTurn = { id: `u_${Date.now()}`, role: 'user', text: q };
    setTurns((prev) => [...prev, userTurn]);
    setBusy(true);

    try {
      if (webMode) {
        const wsResp = await apiFetch<WebSearchResponse>('/api/v1/search/web', {
          method: 'POST',
          body: JSON.stringify({ query: q, maxResults: 5 })
        });
        setTurns((prev) => [
          ...prev,
          {
            id: `w_${Date.now()}`,
            role: 'assistant',
            text:
              wsResp.answer ||
              `Found ${wsResp.results.length} live web sources via **${wsResp.providerUsed.toUpperCase()}** (${wsResp.latencyMs}ms):`,
            webSearch: wsResp
          }
        ]);
        return;
      }

      const history = turns.map((t) => ({
        role: t.role,
        content: t.text,
        sql: t.response?.sql,
        chartType: t.response?.chartConfig.chartType
      }));
      const resp = await apiFetch<AskAIResponse>('/api/v1/ai/ask', {
        method: 'POST',
        body: JSON.stringify({
          workspaceId,
          question: q,
          currentSql,
          currentChartConfig,
          history
        })
      });

      const botTurn: ChatTurn = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: resp.answer,
        response: resp
      };
      setTurns((prev) => [...prev, botTurn]);

      // Live-drive the main left canvas just like Metabot in Screenshots 1 -> 2 -> 3!
      onDriveCanvas({
        title: stripMarkdown(resp.chartConfig.title || q),
        sql: resp.sql,
        result: resp.result,
        chartConfig: resp.chartConfig,
        insight: resp.answer,
        thinkingSteps: resp.thinkingSteps,
        wonderPrepAudit: resp.wonderPrepAudit,
        wonderPrepEnrichments: resp.wonderPrepEnrichments
      });
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          text: `I hit an issue running that query: ${err instanceof Error ? err.message : String(err)}`
        }
      ]);
    } finally {
      setBusy(false);
    }
  };

  const atMatch = input.match(/@([a-zA-Z0-9_]*)$/);
  const filteredMentions = atMatch
    ? mentionItems.filter((m) => m.label.toLowerCase().includes(atMatch[1].toLowerCase())).slice(0, 8)
    : [];

  return (
    <aside className="fixed inset-y-0 right-0 z-50 w-full sm:w-[400px] lg:static lg:z-auto lg:w-[365px] xl:w-[395px] shrink-0 border-l border-slate-200/85 dark:border-slate-800 bg-gradient-to-b from-white via-white to-slate-50/60 dark:from-slate-900 dark:via-slate-900 dark:to-slate-950 shadow-2xl lg:shadow-none flex flex-col h-full select-text no-print">
      {/* Sleek Executive Chat Header */}
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Sparkles className="w-5 h-5 stroke-[1.9] text-indigo-600 dark:text-indigo-400 shrink-0 drop-shadow-[0_3px_8px_rgba(79,70,229,0.28)]" />
          <div className="min-w-0">
            <div className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white leading-tight flex items-center gap-1.5">
              <span>WonderBot AI</span>
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-bold">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Live
              </span>
            </div>
            <div className="text-[10.5px] text-slate-400 truncate">Analytics · Power Query · Auto-Model</div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0 relative">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            title="Previous Chat Sessions (ChatGPT-style history)"
            className={`px-2 py-1 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer ${
              historyOpen
                ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-indigo-600'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            {sessions.length > 0 && <span className="tabular-nums">{sessions.length}</span>}
          </button>
          <button
            onClick={() => {
              setActiveSessionId(`chat_${Date.now()}`);
              setTurns([]);
              setHistoryOpen(false);
            }}
            title="Start new conversation"
            className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-indigo-600 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onClose}
            title="Close AI Sidecar"
            className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>

          {/* Previous Chat Sessions Popover */}
          {historyOpen && (
            <div className="absolute right-0 top-10 w-72 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl z-40 overflow-hidden wt-fade-up">
              <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Previous Chats</span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSessionId(`chat_${Date.now()}`);
                    setTurns([]);
                    setHistoryOpen(false);
                  }}
                  className="text-[11px] font-bold text-indigo-600 hover:underline cursor-pointer"
                >
                  + New Chat
                </button>
              </div>
              <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
                {sessions.length === 0 ? (
                  <div className="px-3 py-5 text-center text-xs text-slate-400">No saved chat sessions in this project yet.</div>
                ) : (
                  sessions.map((s) => (
                    <div
                      key={s.id}
                      className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl transition ${
                        s.id === activeSessionId
                          ? 'bg-indigo-50/80 dark:bg-indigo-500/15'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/80'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSessionId(s.id);
                          setTurns(
                            s.messages.map((m) => ({
                              id: m.id,
                              role: m.role,
                              text: m.text
                            }))
                          );
                          setHistoryOpen(false);
                        }}
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate" title={stripMarkdown(s.title)}>{stripMarkdown(s.title)}</div>
                        <div className="text-[10px] text-slate-400">
                          {s.messages.length} msgs · {new Date(s.updatedAt).toLocaleDateString()}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/v1/workspaces/${workspaceId}/chat-sessions/${s.id}`, { method: 'DELETE' }).catch(() => {});
                          setSessions((prev) => prev.filter((x) => x.id !== s.id));
                        }}
                        className="p-1 rounded text-slate-300 hover:text-rose-500 opacity-0 group-hover:opacity-100 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Main Body */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-5 flex flex-col">
        {turns.length === 0 ? (
          <div className="flex-1 flex flex-col justify-between">
            {/* Luminous Centered Executive Welcome Hero */}
            <div className="my-auto flex flex-col items-center text-center px-4 py-6 relative">
              <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 w-32 h-32 rounded-full bg-indigo-400/15 blur-2xl" />
              <div className="wt-icon-float relative z-10 mb-3.5">
                <Bot className="w-12 h-12 stroke-[1.7] text-indigo-600 dark:text-indigo-400 drop-shadow-[0_6px_16px_rgba(79,70,229,0.3)]" />
              </div>
              <h3 className="relative z-10 font-display text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                Ask or Transform Your Data
              </h3>
              <p className="relative z-10 text-[12px] text-slate-500 dark:text-slate-400 max-w-[240px] leading-relaxed mt-1">
                Build charts, audit data quality, clean columns, or auto-model relationships in plain English.
              </p>
            </div>

            {/* Dynamic Dataset-Aware Suggestions + Quick AI Actions */}
            <div className="space-y-2.5 mt-4">
              <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400 px-1">
                Suggested for Your Data
              </div>
              <div className="space-y-1.5">
                {starters.map((st, idx) => (
                  <button
                    key={idx}
                    onClick={() => sendPrompt(st)}
                    className="w-full text-left px-3.5 py-2.5 rounded-xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/50 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/10 hover:-translate-y-0.5 text-[12px] font-medium text-slate-700 dark:text-slate-200 transition-all shadow-2xs cursor-pointer flex items-center gap-2"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span className="line-clamp-2">{st}</span>
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {['Audit my data quality', 'Auto-detect relationships', 'Fix all data quality issues'].map((act) => (
                  <button
                    key={act}
                    type="button"
                    onClick={() => sendPrompt(act)}
                    className="px-2.5 py-1 rounded-full bg-indigo-50/80 dark:bg-indigo-500/15 border border-indigo-200/70 dark:border-indigo-500/30 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-600 hover:text-white transition cursor-pointer"
                  >
                    {act}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {turns.map((t) =>
              t.role === 'user' ? (
                <div key={t.id} className="flex justify-end wt-fade-up">
                  <div className="max-w-[86%] px-4 py-2.5 rounded-2xl rounded-br-md bg-gradient-to-r from-indigo-600 to-blue-600 text-white text-[12.5px] font-medium shadow-sm shadow-indigo-500/20 leading-relaxed">
                    {t.text}
                  </div>
                </div>
              ) : (
                <div key={t.id} className="wt-fade-up rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 shadow-2xs space-y-2.5 text-[12.5px] leading-[1.6] text-slate-700 dark:text-slate-200">
                  {t.response?.matchedExistingQuestion && (
                    <div className="px-3 py-1.5 rounded-xl bg-indigo-50/80 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/30 text-[11px] text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 shrink-0 text-indigo-500" />
                      <span>
                        Surfaced verified question: <strong>{t.response.matchedExistingQuestion.name}</strong>
                      </span>
                    </div>
                  )}

                  {t.response?.thinkingSteps && t.response.thinkingSteps.length > 0 && (
                    <div className="space-y-1 text-[11px] text-slate-400 border-l-2 border-indigo-200 dark:border-indigo-500/40 pl-2.5">
                      {t.response.thinkingSteps.map((step, i) => (
                        <p key={i}>{step}</p>
                      ))}
                    </div>
                  )}

                  <div>{renderFormattedText(t.text)}</div>

                  {t.webSearch && t.webSearch.results.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[10.5px] font-bold uppercase text-[#509EE3] inline-flex items-center gap-1">
                        <Globe className="w-3 h-3" /> Live Web ({t.webSearch.providerUsed.toUpperCase()} · {t.webSearch.latencyMs}ms)
                      </div>
                      {t.webSearch.results.map((r, i) => (
                        <a
                          key={i}
                          href={r.url}
                          target="_blank"
                          rel="noreferrer"
                          className="block p-2 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 hover:border-[#509EE3] transition"
                        >
                          <div className="text-[11.5px] font-bold text-[#509EE3] line-clamp-1" title={stripMarkdown(r.title)}>{stripMarkdown(r.title)}</div>
                          <div className="text-[10.5px] text-[#696E7B] dark:text-slate-400 line-clamp-2 mt-0.5">{r.snippet}</div>
                        </a>
                      ))}
                    </div>
                  )}

                  {t.response && (
                    <div className="flex flex-col gap-2 pt-0.5">
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          onClick={() =>
                            onDriveCanvas({
                              title: stripMarkdown(t.response!.chartConfig.title) || 'Exploration',
                              sql: t.response!.sql,
                              result: t.response!.result,
                              chartConfig: t.response!.chartConfig,
                              insight: t.response!.answer
                            })
                          }
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#509EE3] hover:underline cursor-pointer w-fit"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Inspect in Editor
                        </button>
                        <button
                          type="button"
                          onClick={() => setPromotingTurnId(promotingTurnId === t.id ? null : t.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer w-fit"
                        >
                          {promotedTurns[t.id] ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <LayoutDashboard className="w-3.5 h-3.5" />}
                          {promotedTurns[t.id] || 'Add to Dashboard'}
                        </button>
                      </div>

                      {promotingTurnId === t.id && (
                        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-2 text-[11px]">
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              value={promoteKind}
                              onChange={(e) => setPromoteKind(e.target.value as SavedChatInsightKind)}
                              className="px-2 py-1 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                            >
                              <option value="chart_and_insight">Chart + Insight</option>
                              <option value="chart">Chart Only</option>
                              <option value="kpi">KPI Card</option>
                              <option value="table">Data Table</option>
                              <option value="insight">Insight Note</option>
                            </select>
                            <select
                              value={promoteMode}
                              onChange={(e) => setPromoteMode(e.target.value as 'live' | 'snapshot')}
                              className="px-2 py-1 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                            >
                              <option value="live">Live Query</option>
                              <option value="snapshot">Static Snapshot</option>
                            </select>
                          </div>
                          {dashboards.length > 0 && (
                            <select
                              value={promoteDashId}
                              onChange={(e) => setPromoteDashId(e.target.value)}
                              className="w-full px-2 py-1 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                            >
                              <option value="">Save to Insights Library only</option>
                              {dashboards.map((d) => (
                                <option key={d.id} value={d.id}>
                                  Dashboard: {d.name}
                                </option>
                              ))}
                            </select>
                          )}
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPromotingTurnId(null)}
                              className="px-2 py-1 rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => promoteTurnToDashboard(t)}
                              className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-500 cursor-pointer"
                            >
                              Save &amp; Add
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {onLaunchBriefAutopilot &&
                    (() => {
                      const prevUser = [...turns]
                        .slice(0, turns.indexOf(t))
                        .reverse()
                        .find((x) => x.role === 'user')?.text;
                      if (prevUser && isDashboardBrief(prevUser)) {
                        return (
                          <button
                            onClick={() => onLaunchBriefAutopilot(prevUser)}
                            className="w-full px-3 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-2xs cursor-pointer"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            Build Full Multi-Visual Dashboard from Brief
                          </button>
                        );
                      }
                      return null;
                    })()}

                  {t.response && t.response.followUpSuggestions.length > 0 && (
                    <div className="pt-1 space-y-1.5">
                      <div className="text-[11.5px] text-[#696E7B] dark:text-slate-400">
                        Want to refine this further? For example:
                      </div>
                      <ul className="space-y-1 pl-3">
                        {t.response.followUpSuggestions.map((fu, i) => (
                          <li key={i} className="list-disc text-xs">
                            <button
                              onClick={() => sendPrompt(fu)}
                              className="text-left hover:text-[#509EE3] transition cursor-pointer"
                            >
                              <strong className="font-semibold">{fu}</strong>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )
            )}

            {busy && (
              <div className="space-y-1 text-xs text-[#696E7B] dark:text-slate-400">
                <div>Here</div>
                <div className="inline-flex items-center gap-1 text-[#509EE3] font-bold tracking-widest animate-pulse">
                  • • •
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Input Bar with @ Mention Popover (Screenshots 1–3) */}
      <div className="p-3.5 border-t border-[#F0F3F6] dark:border-slate-800 relative">
        {showMentions && filteredMentions.length > 0 && (
          <div className="absolute bottom-16 left-3 right-3 rounded-xl border border-[#E8EDF3] dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1.5 z-30 max-h-48 overflow-y-auto">
            {filteredMentions.map((m, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  setInput((prev) => prev.replace(/@[a-zA-Z0-9_]*$/, `@${m.label} `));
                  setShowMentions(false);
                }}
                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 flex items-center justify-between text-xs cursor-pointer"
              >
                <span className="flex items-center gap-2 font-medium">
                  {m.kind === 'table' && <Database className="w-3.5 h-3.5 text-[#509EE3]" />}
                  {m.kind === 'metric' && <Calculator className="w-3.5 h-3.5 text-[#88BF4D]" />}
                  {m.kind === 'glossary' && <BookOpen className="w-3.5 h-3.5 text-purple-500" />}
                  {m.label}
                </span>
                <span className="text-[10px] uppercase text-slate-400">{m.kind}</span>
              </button>
            ))}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendPrompt();
          }}
          className="flex items-center gap-2 px-3 py-2 rounded-2xl border border-slate-200/90 dark:border-slate-700 focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/15 bg-white dark:bg-slate-950 shadow-sm transition-all"
        >
          <button
            type="button"
            onClick={() => setWebMode((v) => !v)}
            title={webMode ? 'Live Web Search ON (Tavily/Brave/Exa/You.com) — click to switch back to Data Q&A' : 'Switch to Live Web Search (Tavily/Brave/Exa/You.com)'}
            className={`px-2.5 py-1 rounded-xl text-[10.5px] font-bold inline-flex items-center gap-1 shrink-0 transition cursor-pointer ${
              webMode
                ? 'bg-gradient-to-r from-indigo-600 to-blue-600 text-white shadow-xs'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-indigo-600'
            }`}
          >
            {webMode ? <Globe className="w-3 h-3" /> : <Bot className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />}
            {webMode ? 'Web' : 'Data'}
          </button>
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => {
              const v = e.target.value;
              setInput(v);
              setShowMentions(!webMode && /@[a-zA-Z0-9_]*$/.test(v));
              const el = e.target;
              el.style.height = 'auto';
              el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
            }}
            onKeyDown={(e) => {
              const result = handleChatComposerKeyDown(e, {
                value: input,
                busy,
                onSubmit: () => {
                  sendPrompt();
                  if (textareaRef.current) textareaRef.current.style.height = 'auto';
                }
              });
              // Explicitly insert a newline at the cursor for Shift+Enter (reliable across browsers)
              if (result === 'newline' && textareaRef.current) {
                const el = textareaRef.current;
                const start = el.selectionStart ?? 0;
                const end = el.selectionEnd ?? 0;
                setInput(`${input.slice(0, start)}\n${input.slice(end)}`);
                el.selectionStart = start + 1;
                el.selectionEnd = start + 1;
                el.style.height = 'auto';
                el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
              }
            }}
            placeholder={webMode ? 'Search live web... (Shift+Enter for new line)' : 'Ask a question or transform data (@ to mention · Shift+Enter for new line)...'}
            className="flex-1 text-xs bg-transparent text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none resize-none max-h-[140px] leading-relaxed py-0.5"
          />
          <button
            type="submit"
            disabled={!input.trim() || busy}
            className="w-7 h-7 rounded-full bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 disabled:opacity-35 text-white flex items-center justify-center shrink-0 shadow-xs transition cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>
    </aside>
  );
};
