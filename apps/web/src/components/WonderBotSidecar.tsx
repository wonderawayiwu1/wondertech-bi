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
  Globe
} from 'lucide-react';
import type {
  AskAIResponse,
  ChartConfig,
  QueryResult,
  TableSchema,
  CalculatedMeasure,
  GlossaryTerm,
  WebSearchResponse
} from '@wondertech/shared';
import { apiFetch } from '../api';

export interface CanvasDrivePayload {
  title: string;
  sql: string;
  result: QueryResult;
  chartConfig: ChartConfig;
  insight?: string;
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
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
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
  }, [turns, busy, workspaceId]);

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
        title: resp.chartConfig.title || q,
        sql: resp.sql,
        result: resp.result,
        chartConfig: resp.chartConfig,
        insight: resp.answer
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
    <aside className="fixed inset-y-0 right-0 z-50 w-full sm:w-[400px] lg:static lg:z-auto lg:w-[365px] xl:w-[395px] shrink-0 border-l border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl lg:shadow-none flex flex-col h-full select-text no-print">
      {/* Top Metabase-style Disclaimer Header */}
      <div className="px-4 py-3 border-b border-[#F0F3F6] dark:border-slate-800 flex items-center justify-between text-[11.5px] text-[#7C8391] dark:text-slate-400">
        <span>WonderBot isn&apos;t perfect. Double-check results.</span>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setTurns([])}
            title="Start new conversation"
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onClose}
            title="Close AI Sidecar"
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Body */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-5 flex flex-col">
        {turns.length === 0 ? (
          <div className="flex-1 flex flex-col justify-between">
            {/* Friendly Centered Illustration (Screenshot 1) */}
            <div className="my-auto flex flex-col items-center text-center px-6 py-8">
              <div className="w-20 h-20 rounded-full bg-[#F4F6F9] dark:bg-slate-800 flex items-center justify-center mb-4 border border-[#E8EDF3] dark:border-slate-700">
                <Bot className="w-9 h-9 text-[#949AAB] dark:text-slate-400" />
              </div>
              <p className="text-xs font-medium text-[#8D93A5] dark:text-slate-400 max-w-[210px] leading-relaxed">
                I can help you explore your metrics, joins, and verified models.
              </p>
            </div>

            {/* Stacked Starter Prompt Pills Above Input (Screenshot 1) */}
            <div className="space-y-2 mt-4">
              {starters.map((st, idx) => (
                <button
                  key={idx}
                  onClick={() => sendPrompt(st)}
                  className="block w-fit max-w-full text-left px-3.5 py-2 rounded-xl border border-[#E8EDF3] dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:border-[#509EE3] hover:bg-[#EEF6FC]/40 text-xs font-medium text-[#22242B] dark:text-slate-200 transition shadow-2xs cursor-pointer"
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {turns.map((t) =>
              t.role === 'user' ? (
                <div key={t.id} className="flex justify-end">
                  <div className="max-w-[85%] px-4 py-2.5 rounded-2xl bg-[#F2F4F8] dark:bg-slate-800 text-xs font-medium text-[#22242B] dark:text-slate-100">
                    {t.text}
                  </div>
                </div>
              ) : (
                <div key={t.id} className="space-y-3 text-[12.5px] leading-relaxed text-[#3B3F4C] dark:text-slate-200">
                  {t.response?.matchedExistingQuestion && (
                    <div className="px-3 py-2 rounded-xl bg-[#EEF6FC] dark:bg-sky-500/10 border border-[#509EE3]/30 text-[11px] text-[#2C6FA8] dark:text-sky-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 shrink-0 text-[#509EE3]" />
                      <span>
                        Surfaced verified question: <strong>{t.response.matchedExistingQuestion.name}</strong>
                      </span>
                    </div>
                  )}

                  {t.response?.thinkingSteps && t.response.thinkingSteps.length > 0 && (
                    <div className="space-y-1.5 text-[11.5px] text-[#696E7B] dark:text-slate-400">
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
                          <div className="text-[11.5px] font-bold text-[#509EE3] line-clamp-1">{r.title}</div>
                          <div className="text-[10.5px] text-[#696E7B] dark:text-slate-400 line-clamp-2 mt-0.5">{r.snippet}</div>
                        </a>
                      ))}
                    </div>
                  )}

                  {t.response && (
                    <div className="flex flex-col gap-2 pt-0.5">
                      <button
                        onClick={() =>
                          onDriveCanvas({
                            title: t.response!.chartConfig.title || 'Exploration',
                            sql: t.response!.sql,
                            result: t.response!.result,
                            chartConfig: t.response!.chartConfig,
                            insight: t.response!.answer
                          })
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#509EE3] hover:underline cursor-pointer w-fit"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Inspect &amp; verify in Editor ({t.response.chartConfig.title || 'Open query'})
                      </button>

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
          className="flex items-center gap-2 px-3 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 focus-within:border-[#509EE3] bg-white dark:bg-slate-950 shadow-2xs"
        >
          <button
            type="button"
            onClick={() => setWebMode((v) => !v)}
            title={webMode ? 'Live Web Search ON (Tavily/Brave/Exa/You.com) — click to switch back to Data Q&A' : 'Switch to Live Web Search (Tavily/Brave/Exa/You.com)'}
            className={`px-2 py-1 rounded-lg text-[10.5px] font-bold inline-flex items-center gap-1 shrink-0 transition cursor-pointer ${
              webMode
                ? 'bg-[#509EE3] text-white'
                : 'bg-[#F0F4F8] dark:bg-slate-800 text-[#696E7B] dark:text-slate-300 hover:text-[#509EE3]'
            }`}
          >
            {webMode ? <Globe className="w-3 h-3" /> : <Bot className="w-3.5 h-3.5 text-[#509EE3]" />}
            {webMode ? 'Web' : 'Data'}
          </button>
          <input
            value={input}
            onChange={(e) => {
              const v = e.target.value;
              setInput(v);
              setShowMentions(!webMode && /@[a-zA-Z0-9_]*$/.test(v));
            }}
            placeholder={webMode ? 'Search live web (Tavily / Brave / Exa / You)...' : 'How can I help? Type @ to mention items.'}
            className="flex-1 text-xs bg-transparent text-[#22242B] dark:text-slate-100 placeholder-[#949AAB] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!input.trim() || busy}
            className="w-6 h-6 rounded-full bg-[#509EE3] hover:bg-[#3d8bd0] disabled:opacity-35 text-white flex items-center justify-center shrink-0 transition cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>
    </aside>
  );
};
