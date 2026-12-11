import React, { useEffect, useState } from 'react';
import {
  Bot,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  GitBranch,
  Code2,
  LayoutDashboard,
  ShieldCheck,
  Play,
  Info,
  Trash2,
  RotateCcw,
  FileText,
  Wand2,
  Loader2,
  Save
} from 'lucide-react';
import type { AgentSession, Dashboard, ChartType } from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalConfirm, swalToast } from '../lib/swal';
import { VisualRenderer } from '../visuals/VisualRenderer';
import { GovernedAutopilotPanel } from '../components/GovernedAutopilotPanel';
import { MarkdownView, renderInline } from '../components/MarkdownView';
import { isPlainEnter } from '../lib/chatKeyboard';

interface AgentAutopilotPageProps {
  workspaceId: string;
  darkMode: boolean;
  initialBrief?: string;
  onOpenDashboard: (dashboardId: string) => void;
}

interface SuggestedBrief {
  label: string;
  tag: string;
  brief: string;
}

interface SuggestedBriefsResponse {
  hasData: boolean;
  tableCount: number;
  totalRows: number;
  contextSummary: string;
  defaultDashboardName: string;
  defaultBrief: string;
  suggestions: SuggestedBrief[];
}

export const AgentAutopilotPage: React.FC<AgentAutopilotPageProps> = ({
  workspaceId,
  darkMode,
  initialBrief,
  onOpenDashboard
}) => {
  const [brief, setBrief] = useState(initialBrief || '');
  const [dashboardName, setDashboardName] = useState('Executive Intelligence Report');
  const [suggestedBriefs, setSuggestedBriefs] = useState<SuggestedBrief[]>([]);
  const [defaultBriefFromData, setDefaultBriefFromData] = useState('');
  const [contextSummary, setContextSummary] = useState('');
  const [loadingSuggestions, setLoadingSuggestions] = useState(true);
  const [session, setSession] = useState<AgentSession | null>(null);
  const [autopilotMode, setAutopilotMode] = useState<'dashboard' | 'governed'>('dashboard');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Issues found by Autopilot (or typed by the user) fixed before the dashboard is built.
  const [fixBusy, setFixBusy] = useState<string | null>(null);
  const [customIssue, setCustomIssue] = useState('');
  const [fixResults, setFixResults] = useState<{ issue: string; ok: boolean; explanation: string; sql?: string; undone?: boolean }[]>([]);
  /** Notes that describe a problem (not purely informational ones such as the chosen current year). */
  const isFixableNote = (n: string) =>
    !/^(Time intelligence|Grouped "|Mapped "|Skipped AI planning|AI brief quoted|AI narrative quoted|Moved \d+)/i.test(n) &&
    /(warning|none is|duplicate|missing|null|invalid|mismatch|not found|could not|inconsistent|negative|outlier|unparse|text|fan-?out|many-to-many|no order\/sales|failed)/i.test(n);

  /** Plain-English meaning of an Autopilot note and what the user can do about it. */
  const noteHelp = (n: string): string | null => {
    const tm = n.match(/current year = (\d{4}), previous year = (\d{4})/);
    if (tm) return `Information only. Your brief asks for a current-year vs previous-year comparison, so the "CY" KPI cards show ${tm[1]} (the latest year in the data) with the change vs ${tm[2]}. To compare other years, name them in the brief (e.g. "compare ${Number(tm[2])} with ${Number(tm[2]) - 1}") and run again.`;
    if (/AI brief quoted figures not found|AI narrative quoted figures not found/i.test(n))
      return 'Safety check, nothing is wrong with your data. The AI-written summary quoted a number that is not in any verified result, so that text was replaced by a summary written only from verified figures. Every number you see comes from your data.';
    if (/AI brief was incomplete/i.test(n)) return 'The AI-written summary was missing parts, so the summary was written from verified figures instead. Nothing is wrong with your data.';
    if (/^Grouped "/.test(n)) return 'Information only: long category lists were grouped so the chart stays readable. The ungrouped column is still available for slicers and tables.';
    if (/^Mapped "/.test(n)) return 'Information only: location names were placed on the map shown. Locations not on the map are still counted in every total.';
    if (/many-to-many|would duplicate rows/i.test(n)) return 'These joins would count rows more than once, so they were switched off to keep totals correct. Use Fix with AI (or Data Studio) if the tables should link by a different column.';
    if (/AI quota|could not plan/i.test(n)) return 'The AI provider could not plan this part (quota or outage). Run again later, or the built-in planner covers it.';
    return null;
  };
  const isInfoNote = (n: string) => /^(Time intelligence|AI brief quoted|AI narrative quoted|AI brief was incomplete|Grouped "|Mapped ")/i.test(n);

  const fixIssue = async (issue: string) => {
    setFixBusy(issue);
    try {
      const res = await apiFetch<{ ok: boolean; explanation: string; executedSql?: string }>(`/api/v1/workspaces/${workspaceId}/prep/ai-transform`, {
        method: 'POST',
        body: JSON.stringify({
          prompt: `Fix this data issue so the dashboard figures are correct, changing only what is needed and keeping every valid row: ${issue}`
        })
      });
      setFixResults((prev) => [...prev, { issue, ok: res.ok !== false, explanation: res.explanation, sql: res.executedSql }]);
      if (issue === customIssue.trim()) setCustomIssue('');
    } catch (err) {
      setFixResults((prev) => [...prev, { issue, ok: false, explanation: err instanceof Error ? err.message : 'The AI could not fix this issue.' }]);
    } finally {
      setFixBusy(null);
    }
  };

  const undoFix = async (i: number) => {
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/prep/undo`, { method: 'POST', body: JSON.stringify({}) });
      setFixResults((prev) => prev.map((r, j) => (j === i ? { ...r, undone: true } : r)));
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Undo failed', 'error');
    }
  };

  /** Start the pipeline again on the corrected data, with the same brief. */
  const rerunWithFixes = async () => {
    if (!session) return;
    const keepBrief = session.clientBrief || brief;
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/agent/sessions/${session.id}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
    setSession(null);
    setFixResults([]);
    setBrief(keepBrief);
    setBusy(true);
    try {
      const s = await apiFetch<AgentSession>(`/api/v1/workspaces/${workspaceId}/agent/start`, { method: 'POST', body: JSON.stringify({ clientBrief: keepBrief }) });
      setSession(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restart autopilot');
    } finally {
      setBusy(false);
    }
  };
  const [generating, setGenerating] = useState(false);
  // Long markdown briefs read as a formatted document; "Edit" switches back to the raw text box.
  const [briefView, setBriefView] = useState<'edit' | 'preview'>('edit');
  const [generatedInfo, setGeneratedInfo] = useState<{ tables: number; questions: number; dashboards: number; provider: string; usedAI: boolean; note?: string; title: string } | null>(null);

  // No brief from the client: profile every table and write a full problem statement (AI narrative when configured).
  const generateProblemStatement = async () => {
    if (brief.trim().length > 40 && !generatedInfo) {
      const ok = await swalConfirm('Replace the current brief?', 'The generated problem statement will replace the text in the brief box.', { confirmText: 'Generate' });
      if (!ok) return;
    }
    setGenerating(true);
    setError('');
    try {
      const res = await apiFetch<{ statement: string; title: string; tables: number; questions: number; dashboards: number; provider: string; usedAI: boolean; note?: string }>(
        `/api/v1/workspaces/${workspaceId}/agent/generate-problem-statement`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setBrief(res.statement);
      setGeneratedInfo(res);
      setBriefView('preview');
      if (res.title) setDashboardName(`${res.title} — Executive Intelligence Report`);
      swalToast(`Problem statement ready: ${res.questions} questions, ${res.dashboards} dashboard pages`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate a problem statement');
    } finally {
      setGenerating(false);
    }
  };

  const saveProblemStatement = async () => {
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/problem-statement`, { method: 'PUT', body: JSON.stringify({ problemStatement: brief }) });
      swalToast('Saved as this project\'s Problem Statement', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Could not save', 'error');
    }
  };

  // Load workspace-specific dynamic brief suggestions (grounded in real DuckDB tables + saved Problem Statement)
  // AND auto-restore the latest saved Autopilot session for this workspace.
  useEffect(() => {
    let cancelled = false;
    setLoadingSuggestions(true);

    const loadContext = async () => {
      try {
        const [sessionsRes, suggRes] = await Promise.allSettled([
          initialBrief
            ? Promise.resolve([] as AgentSession[])
            : apiFetch<AgentSession[]>(`/api/v1/workspaces/${workspaceId}/agent/sessions`),
          apiFetch<SuggestedBriefsResponse>(`/api/v1/workspaces/${workspaceId}/agent/suggested-briefs`)
        ]);
        if (cancelled) return;

        const latest = sessionsRes.status === 'fulfilled' ? sessionsRes.value[0] || null : null;
        if (!initialBrief) {
          setSession(latest);
        }

        const sugg = suggRes.status === 'fulfilled' ? suggRes.value : null;
        if (sugg) {
          setSuggestedBriefs(sugg.suggestions || []);
          setContextSummary(sugg.contextSummary || '');
          setDefaultBriefFromData(sugg.defaultBrief || '');
          if (!initialBrief && sugg.defaultDashboardName) {
            setDashboardName(sugg.defaultDashboardName);
          }
        } else {
          setSuggestedBriefs([]);
          setContextSummary('');
          setDefaultBriefFromData('');
        }

        if (!initialBrief) {
          if (latest?.clientBrief) {
            setBrief(latest.clientBrief);
          } else if (sugg?.defaultBrief) {
            setBrief(sugg.defaultBrief);
          } else {
            setBrief('');
          }
        }
      } finally {
        if (!cancelled) setLoadingSuggestions(false);
      }
    };

    void loadContext();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, initialBrief]);

  const clearCurrentSession = async () => {
    if (!session) return;
    const ok = await swalConfirm(
      'Start a Fresh Autopilot Session?',
      'Any dashboards you already built remain safely saved in Dashboards & Deliver.',
      { confirmText: 'Start Fresh', danger: true }
    );
    if (!ok) return;
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/agent/sessions/${session.id}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
    setSession(null);
    if (defaultBriefFromData) setBrief(defaultBriefFromData);
    swalToast('Autopilot session cleared', 'info');
  };

  // A brief sent from WonderBot must replace whatever is in the box, and name the dashboard after it.
  useEffect(() => {
    if (!initialBrief) return;
    setBrief(initialBrief);
    setSession(null);
    const firstSentence = initialBrief.split(/[\r\n.]/)[0].replace(/\s+(dashboard|report)\b.*$/i, '').trim();
    if (firstSentence.length >= 6 && firstSentence.length <= 80) {
      setDashboardName(`${firstSentence.replace(/^the\s+/i, '')} Dashboard`);
    }
  }, [initialBrief]);

  const startPipeline = async () => {
    setBusy(true);
    setError('');
    try {
      const s = await apiFetch<AgentSession>(`/api/v1/workspaces/${workspaceId}/agent/start`, {
        method: 'POST',
        body: JSON.stringify({ clientBrief: brief })
      });
      setSession(s);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start autopilot');
    } finally {
      setBusy(false);
    }
  };

  const approveStage1 = async () => {
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      const approvedIds = session.cleaningPlan.filter((c) => c.approved).map((c) => c.id);
      const approvedEnrichmentIds = (session.enrichmentPlan || []).filter((e) => e.approved).map((e) => e.id);
      const next = await apiFetch<AgentSession>(`/api/v1/agent/${session.id}/stage1-approve`, {
        method: 'POST',
        body: JSON.stringify({ approvedIds, approvedEnrichmentIds })
      });
      setSession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stage 1 failed');
    } finally {
      setBusy(false);
    }
  };

  const approveStage2 = async () => {
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      const next = await apiFetch<AgentSession>(`/api/v1/agent/${session.id}/stage2-approve`, {
        method: 'POST',
        body: JSON.stringify({
          relationships: session.proposedRelationships,
          measures: session.proposedMeasures
        })
      });
      setSession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stage 2 planning failed');
    } finally {
      setBusy(false);
    }
  };

  const buildFinalDashboard = async () => {
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ session: AgentSession; dashboard: Dashboard }>(
        `/api/v1/agent/${session.id}/stage3-build`,
        {
          method: 'POST',
          body: JSON.stringify({ items: session.analysisItems, dashboardName })
        }
      );
      setSession(res.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dashboard assembly failed');
    } finally {
      setBusy(false);
    }
  };

  const stages = [
    { num: 1, label: 'Data Audit & Cleaning' },
    { num: 2, label: 'Relationships & Metrics' },
    { num: 3, label: 'Verified DuckDB SQL' },
    { num: 4, label: 'Dashboard & Insights' }
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight flex items-center gap-2 text-[#22242B] dark:text-white">
            <Bot className="w-5 h-5 text-[#509EE3]" /> 5-Stage Agentic Data Analyst (Human-in-the-Loop)
          </h1>
          <p className="text-xs text-[#696E7B] dark:text-slate-400">
            Paste your client&apos;s project brief. WonderBot audits data quality, verifies Star-Schema joins, writes &amp; validates DuckDB SQL on real business measures, and builds a multi-page dashboard under your supervision.
          </p>
        </div>
        {session && (
          <button
            type="button"
            onClick={clearCurrentSession}
            className="px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-rose-100 dark:hover:bg-rose-500/20 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Clear Session / Start Fresh
          </button>
        )}
      </div>

      {/* Mode Switcher: 5-Stage Dashboard Builder vs. Phase 4 Governed Automation Engine */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setAutopilotMode('dashboard')}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition ${
            autopilotMode === 'dashboard'
              ? 'bg-[#509EE3] text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 border border-[#E8EDF3] dark:border-slate-800 text-slate-600 dark:text-slate-300'
          }`}
        >
          5-Stage Executive Dashboard Autopilot
        </button>
        <button
          type="button"
          onClick={() => setAutopilotMode('governed')}
          className={`px-3.5 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition ${
            autopilotMode === 'governed'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 border border-[#E8EDF3] dark:border-slate-800 text-slate-600 dark:text-slate-300'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          Governed Automation, Policies & Verification (Phase 4)
        </button>
      </div>

      {autopilotMode === 'governed' ? (
        <GovernedAutopilotPanel workspaceId={workspaceId} />
      ) : (
        <>
      {/* Stepper */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {stages.map((st) => {
          const active = session ? session.stage >= st.num : st.num === 1;
          const done = session ? session.stage > st.num : false;
          return (
            <div
              key={st.num}
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center gap-2 ${
                done
                  ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                  : active
                    ? 'bg-[#EEF6FC] dark:bg-sky-500/15 border-[#509EE3] text-[#2C6FA8] dark:text-sky-300'
                    : 'bg-white dark:bg-slate-900/50 border-[#E8EDF3] dark:border-slate-800 text-slate-400'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-[#509EE3]/15 flex items-center justify-center text-[11px]">
                {done ? '✓' : st.num}
              </span>
              {st.label}
            </div>
          );
        })}
      </div>

      {error && (
        <div className="px-4 py-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {session && ((session.notes?.length || 0) > 0 || session.stage < 5) && (
        <div className="px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 space-y-2">
          {(session.notes || []).map((n, i) => (
            <div key={i} className={`flex items-start gap-2 ${isInfoNote(n) ? 'text-slate-600 dark:text-slate-300' : ''}`}>
              <Info className={`w-4 h-4 shrink-0 mt-0.5 ${isInfoNote(n) ? 'text-sky-500' : ''}`} />
              <span className="flex-1">
                {isInfoNote(n) && <span className="mr-1 px-1.5 py-px rounded bg-sky-100 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 text-[10px] font-bold uppercase">Info</span>}
                {n}
                {noteHelp(n) && (
                  <details className="mt-0.5">
                    <summary className="cursor-pointer text-[11px] font-semibold opacity-80">What does this mean?</summary>
                    <div className="mt-0.5 text-[11px] leading-relaxed opacity-90">{noteHelp(n)}</div>
                  </details>
                )}
              </span>
              {isFixableNote(n) && session.stage < 5 && (
                <button
                  type="button"
                  disabled={Boolean(fixBusy)}
                  onClick={() => fixIssue(n)}
                  title="Ask the AI to correct the data, columns or measures behind this issue (recorded in Data Prep history; Undo available)"
                  className="shrink-0 px-2 py-0.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {fixBusy === n ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />} Fix with AI
                </button>
              )}
            </div>
          ))}
          {/* Any other issue: paste a warning or describe a problem; it is fixed before the dashboard is built. */}
          {session.stage < 5 && (<div className="flex flex-wrap items-center gap-2 pt-1 border-t border-amber-200/70 dark:border-amber-500/20">
            <input
              value={customIssue}
              onChange={(e) => setCustomIssue(e.target.value)}
              onKeyDown={(e) => isPlainEnter(e) && customIssue.trim() && !fixBusy && fixIssue(customIssue.trim())}
              placeholder="Paste a warning or describe an issue to fix before building (e.g. 'order_id has duplicates', 'discount stored as text')"
              className="flex-1 min-w-[260px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-500/30 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-amber-500"
            />
            <button
              type="button"
              disabled={Boolean(fixBusy) || !customIssue.trim()}
              onClick={() => fixIssue(customIssue.trim())}
              className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              {fixBusy === customIssue.trim() && fixBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />} Fix before building
            </button>
          </div>)}
          {fixResults.map((r, i) => (
            <div key={i} className={`rounded-lg border px-2.5 py-2 ${r.ok ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-200' : 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30 text-rose-800 dark:text-rose-200'}`}>
              <div className="font-bold">{r.ok ? 'Fixed' : 'Not fixed'}: <span className="font-normal">{r.issue}</span></div>
              <div className="mt-0.5">{r.explanation}</div>
              {r.sql && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-[11px] opacity-80">SQL that was run</summary>
                  <pre className="mt-1 p-2 rounded bg-white/70 dark:bg-slate-950 font-mono text-[10.5px] whitespace-pre-wrap">{r.sql}</pre>
                </details>
              )}
              {r.ok && !r.undone && (
                <button type="button" onClick={() => undoFix(i)} className="mt-1 text-[11px] font-bold underline cursor-pointer">
                  Undo this fix
                </button>
              )}
              {r.undone && <div className="mt-1 text-[11px] font-bold">Undone.</div>}
            </div>
          ))}
          {fixResults.some((r) => r.ok && !r.undone) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-[11px]">The data changed. Re-run Autopilot so the audit, model and dashboard use the corrected data.</span>
              <button
                type="button"
                disabled={busy}
                onClick={rerunWithFixes}
                className="px-2.5 py-1 rounded-lg bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3 h-3" /> Re-run Autopilot with fixed data
              </button>
            </div>
          )}
        </div>
      )}

      {!session && (
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xs">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-[#509EE3]">
                Client Project Requirements / Brief
              </label>
              {contextSummary && (
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 px-2.5 py-0.5 rounded-full">
                  <Sparkles className="w-3 h-3 shrink-0" /> {contextSummary}
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-violet-200 dark:border-violet-500/30 bg-violet-50/70 dark:bg-violet-500/10 px-3 py-2.5">
              <FileText className="w-4 h-4 text-violet-600 dark:text-violet-300 shrink-0" />
              <span className="text-[11px] text-violet-900 dark:text-violet-200 flex-1 min-w-[220px]">
                <strong>No problem statement from the client?</strong> Generate a detailed one from your data: background, objectives, KPIs with formulas, every analysable question, predictions and dashboard pages.
              </span>
              <button
                type="button"
                onClick={generateProblemStatement}
                disabled={generating || loadingSuggestions}
                className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {generating ? 'Profiling every table…' : 'Generate Problem Statement'}
              </button>
              {generatedInfo && (
                <button
                  type="button"
                  onClick={saveProblemStatement}
                  title="Save this text as the project's Problem Statement (My Projects)"
                  className="px-3 py-1.5 rounded-lg border border-violet-300 dark:border-violet-500/40 text-violet-700 dark:text-violet-200 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer hover:bg-violet-100 dark:hover:bg-violet-500/20"
                >
                  <Save className="w-3.5 h-3.5" /> Save to Project
                </button>
              )}
            </div>
            {generatedInfo && (
              <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                Generated from {generatedInfo.tables} table{generatedInfo.tables === 1 ? '' : 's'}: {generatedInfo.questions} questions, {generatedInfo.dashboards} dashboard pages · {generatedInfo.usedAI ? `narrative by ${generatedInfo.provider}` : 'built-in data profiler (no AI)'}. Edit anything below before running.
                {generatedInfo.note ? ` ${generatedInfo.note}` : ''}
              </div>
            )}
            {brief.trim().length > 0 && (
              <div className="mt-2 inline-flex rounded-lg border border-[#D8E0EA] dark:border-slate-700 overflow-hidden text-[11px] font-bold">
                {(['preview', 'edit'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setBriefView(v)}
                    className={`px-3 py-1 inline-flex items-center gap-1 cursor-pointer ${
                      briefView === v ? 'bg-[#509EE3] text-white' : 'bg-white dark:bg-slate-900 text-[#4C5773] dark:text-slate-300 hover:bg-[#EEF6FC] dark:hover:bg-slate-800'
                    }`}
                  >
                    {v === 'preview' ? 'Preview' : 'Edit'}
                  </button>
                ))}
              </div>
            )}
            {briefView === 'preview' && brief.trim() ? (
              <div
                className="mt-2 w-full max-h-[560px] overflow-y-auto p-4 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-[13px] text-[#22242B] dark:text-slate-200"
                onDoubleClick={() => setBriefView('edit')}
                title="Double-click to edit"
              >
                <MarkdownView text={brief} />
              </div>
            ) : (
            <textarea
              rows={brief.length > 600 ? 18 : 4}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              placeholder={
                loadingSuggestions
                  ? 'Analyzing your uploaded dataset schema & problem statement...'
                  : 'Describe what you want WonderBot to analyze, or pick one of the tailored dataset briefs below...'
              }
              className="mt-2 w-full p-3.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-sm text-[#22242B] dark:text-white focus:outline-none focus:border-[#509EE3]"
            />
            )}
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {loadingSuggestions ? (
                <span className="text-[11px] text-[#696E7B] dark:text-slate-400">
                  Generating tailored briefs from your dataset...
                </span>
              ) : suggestedBriefs.length > 0 ? (
                suggestedBriefs.map((sb, i) => {
                  const isSelected = brief.trim() === sb.brief.trim();
                  return (
                    <button
                      key={`${sb.label}-${i}`}
                      type="button"
                      onClick={() => setBrief(sb.brief)}
                      title={sb.brief}
                      className={`text-[11px] px-3 py-1.5 rounded-full border inline-flex items-center gap-1.5 transition cursor-pointer ${
                        isSelected
                          ? 'border-[#509EE3] bg-[#EEF6FC] dark:bg-sky-500/15 text-[#2C6FA8] dark:text-sky-300 font-bold'
                          : 'border-[#E2E8F0] dark:border-slate-700 bg-[#F9FBFC] dark:bg-slate-800 hover:border-[#509EE3] text-[#4C5773] dark:text-slate-300 font-medium'
                      }`}
                    >
                      <Sparkles className="w-3 h-3 text-[#509EE3]" />
                      <span>{sb.label}</span>
                      <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-white/80 dark:bg-slate-900/70 text-[#696E7B] dark:text-slate-400 border border-[#E2E8F0] dark:border-slate-700">
                        {sb.tag}
                      </span>
                    </button>
                  );
                })
              ) : (
                <span className="text-[11px] text-amber-700 dark:text-amber-300">
                  Upload a dataset in Data Hub (or add a Problem Statement in My Projects) to get dataset-tailored AI brief suggestions.
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <span className="text-xs text-[#696E7B] dark:text-slate-400">
              Uses your configured AI provider (NVIDIA NIM / Groq / OpenRouter) or the Built-In Smart Semantic Analyst.
            </span>
            <button
              onClick={startPipeline}
              disabled={busy || !brief.trim()}
              className="px-5 py-2.5 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-2 shadow-2xs cursor-pointer disabled:opacity-50"
            >
              <Play className="w-4 h-4" /> {busy ? 'Auditing Tables in DuckDB...' : 'Start Supervised AI Analysis'}
            </button>
          </div>
        </div>
      )}

      {session && session.stage === 1 && (
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-[#22242B] dark:text-white">Checkpoint 1 — Data Audit &amp; Cleaning Plan</h2>
              <p className="text-xs text-[#696E7B] dark:text-slate-400">Engine: {session.providerUsed}</p>
            </div>
            <div className="flex items-center gap-2">
              {session.cleaningPlan.length > 0 && (() => {
                const selectedCount = session.cleaningPlan.filter((r) => r.approved).length;
                const allSelected = selectedCount === session.cleaningPlan.length;
                return (
                  <button
                    type="button"
                    onClick={() =>
                      setSession({
                        ...session,
                        cleaningPlan: session.cleaningPlan.map((r) => ({ ...r, approved: !allSelected }))
                      })
                    }
                    className="px-3 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 bg-[#F9FBFC] dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-[#22242B] dark:text-slate-200 cursor-pointer"
                  >
                    {allSelected ? 'Deselect All' : 'Select All'} ({selectedCount}/{session.cleaningPlan.length})
                  </button>
                );
              })()}
              <button
                onClick={approveStage1}
                disabled={busy}
                className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {busy ? 'Applying...' : 'Approve & Continue'} <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {session.cleaningPlan.length === 0 ? (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" /> DuckDB audit passed! All tables are clean and ready for relationship verification.
            </div>
          ) : (
            <div className="space-y-2">
              {session.cleaningPlan.map((rule, idx) => (
                <label
                  key={rule.id}
                  className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 flex items-start gap-3 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={rule.approved}
                    onChange={(e) => {
                      const next = [...session.cleaningPlan];
                      next[idx] = { ...rule, approved: e.target.checked };
                      setSession({ ...session, cleaningPlan: next });
                    }}
                    className="mt-1 accent-[#509EE3]"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-[#22242B] dark:text-white">{rule.tableName}: {rule.issue}</div>
                    <div className="text-[11px] text-[#696E7B] dark:text-slate-400">{rule.actionDescription}</div>
                    <code className="block mt-1 text-[10px] text-[#509EE3] font-mono truncate">{rule.sql}</code>
                  </div>
                </label>
              ))}
            </div>
          )}

          {/* Smart Power BI Modeling & Enrichments (Date Tables, Calculated Columns, Measures, Reshaping) */}
          {session.enrichmentPlan && session.enrichmentPlan.length > 0 && (
            <div className="pt-4 border-t border-[#E8EDF3] dark:border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold flex items-center gap-1.5 text-[#22242B] dark:text-white">
                    <Sparkles className="w-4 h-4 text-indigo-500" /> Smart Power BI Enrichments &amp; Modeling ({session.enrichmentPlan.length} detected)
                  </h3>
                  <p className="text-[11px] text-[#696E7B] dark:text-slate-400">
                    Autopilot detected Calendar tables, Calculated Columns, Canonical Measures, Derived Tables &amp; Reshaping that strengthen your dashboard. Approve or uncheck any item before continuing.
                  </p>
                </div>
                {(() => {
                  const selectedCount = session.enrichmentPlan.filter((e) => Boolean(e.approved)).length;
                  const allSelected = selectedCount === session.enrichmentPlan.length;
                  return (
                    <button
                      type="button"
                      onClick={() =>
                        setSession({
                          ...session,
                          enrichmentPlan: session.enrichmentPlan!.map((e) => ({ ...e, approved: !allSelected }))
                        })
                      }
                      className="px-3 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-500/5 hover:bg-indigo-500/15 text-xs font-semibold text-indigo-700 dark:text-indigo-300 cursor-pointer shrink-0"
                    >
                      {allSelected ? 'Deselect All' : 'Select All'} ({selectedCount}/{session.enrichmentPlan.length})
                    </button>
                  );
                })()}
              </div>
              <div className="space-y-2 max-h-72 overflow-auto pr-1">
                {session.enrichmentPlan.map((enr, idx) => (
                  <label
                    key={enr.id}
                    className="p-3 rounded-xl bg-indigo-500/5 border border-indigo-500/20 flex items-start gap-3 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(enr.approved)}
                      onChange={(e) => {
                        const next = [...(session.enrichmentPlan || [])];
                        next[idx] = { ...enr, approved: e.target.checked };
                        setSession({ ...session, enrichmentPlan: next });
                      }}
                      className="mt-1 accent-indigo-600"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                          {enr.impactBadge}
                        </span>
                        <span className="text-xs font-bold text-[#22242B] dark:text-white">{enr.title}</span>
                      </div>
                      <div className="text-[11px] text-[#696E7B] dark:text-slate-400 mt-0.5">{enr.rationale}</div>
                      <code className="block mt-1 text-[10px] text-indigo-600 dark:text-sky-300 font-mono truncate">
                        {enr.formulaPreview}
                      </code>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {session && session.stage === 2 && (
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-extrabold flex items-center gap-2 text-[#22242B] dark:text-white">
                <GitBranch className="w-4 h-4 text-[#509EE3]" /> Checkpoint 2 — Verified Star-Schema Joins &amp; Canonical Metrics
              </h2>
              <p className="text-xs text-[#696E7B] dark:text-slate-400">
                Only uniqueness-verified joins (zero row fan-out) are enabled.
              </p>
            </div>
            <button
              onClick={approveStage2}
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {busy ? 'Generating & Verifying SQL...' : 'Approve Model & Generate SQL Plan'} <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold uppercase text-[#696E7B]">
                  Table Relationships ({session.proposedRelationships.length})
                </div>
                {session.proposedRelationships.some((r) => r.valid !== false) && (() => {
                  const validRels = session.proposedRelationships.filter((r) => r.valid !== false);
                  const selectedCount = validRels.filter((r) => r.active).length;
                  const allSelected = selectedCount === validRels.length;
                  return (
                    <button
                      type="button"
                      onClick={() =>
                        setSession({
                          ...session,
                          proposedRelationships: session.proposedRelationships.map((r) =>
                            r.valid === false ? r : { ...r, active: !allSelected }
                          )
                        })
                      }
                      className="px-2.5 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 bg-[#F9FBFC] dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-semibold text-[#22242B] dark:text-slate-200 cursor-pointer"
                    >
                      {allSelected ? 'Deselect All' : 'Select All'} ({selectedCount}/{validRels.length})
                    </button>
                  );
                })()}
              </div>
              {session.proposedRelationships.map((r, idx) => (
                <label
                  key={r.id}
                  className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 flex items-center justify-between text-xs cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={r.active && r.valid !== false}
                      disabled={r.valid === false}
                      onChange={(e) => {
                        const next = [...session.proposedRelationships];
                        next[idx] = { ...r, active: e.target.checked };
                        setSession({ ...session, proposedRelationships: next });
                      }}
                      className="accent-[#509EE3]"
                    />
                    <span className="font-mono font-bold text-[#509EE3] truncate">{r.fromTable}.{r.fromColumn}</span>
                    <span className="text-slate-400">→</span>
                    <span className="font-mono font-bold text-[#88BF4D] truncate">{r.toTable}.{r.toColumn}</span>
                  </div>
                  {r.overlapPercent !== undefined && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 shrink-0 ml-2">
                      {r.overlapPercent}% match
                    </span>
                  )}
                </label>
              ))}
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold uppercase text-[#696E7B]">
                Canonical Business Measures ({session.proposedMeasures.length})
              </div>
              {session.proposedMeasures.map((m) => (
                <div key={m.id} className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 text-xs">
                  <div className="font-bold text-[#22242B] dark:text-emerald-400">{m.name}</div>
                  <div className="font-mono text-[11px] text-[#696E7B] dark:text-slate-400 mt-0.5 truncate">{m.expression}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {session && session.stage === 3 && (
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold flex items-center gap-2 text-[#22242B] dark:text-white">
                <ShieldCheck className="w-5 h-5 text-[#88BF4D]" /> Checkpoint 3 — Review &amp; Supervise Verified SQL ({session.analysisItems.length} Visuals)
              </h2>
              <p className="text-xs text-[#696E7B] dark:text-slate-400">
                Every query has been executed &amp; validated in DuckDB. Inspect or edit any SQL before assembling the dashboard.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {session.analysisItems.length > 0 && (() => {
                const selectedCount = session.analysisItems.filter((i) => i.approved).length;
                const allSelected = selectedCount === session.analysisItems.length;
                return (
                  <button
                    type="button"
                    onClick={() =>
                      setSession({
                        ...session,
                        analysisItems: session.analysisItems.map((i) => ({ ...i, approved: !allSelected }))
                      })
                    }
                    className="px-3 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 bg-[#F9FBFC] dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-[#22242B] dark:text-slate-200 cursor-pointer"
                  >
                    {allSelected ? 'Deselect All' : 'Select All'} ({selectedCount}/{session.analysisItems.length})
                  </button>
                );
              })()}
              <input
                value={dashboardName}
                onChange={(e) => setDashboardName(e.target.value)}
                placeholder="Dashboard Name"
                className="px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-xs w-60 text-[#22242B] dark:text-white"
              />
              <button
                onClick={buildFinalDashboard}
                disabled={busy}
                className="px-4 py-2 rounded-xl bg-[#88BF4D] hover:bg-[#76ad3c] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-4 h-4" /> {busy ? 'Building Dashboard...' : 'Approve & Build Dashboard'}
              </button>
            </div>
          </div>

          <div className="grid lg:grid-cols-2 gap-4 items-start">
            {session.analysisItems.map((item, idx) => {
              const isWide =
                item.chartType === 'map' ||
                item.chartType === 'table' ||
                item.chartType === 'pivot' ||
                item.chartType === 'heatmap' ||
                item.chartType === 'combo' ||
                item.chartType === 'multi_kpi' ||
                item.chartType === 'cards' ||
                (item.chartType === 'bar_horizontal' && (item.previewRows?.length || 0) > 8);
              return (
              <div
                key={item.id}
                className={`${isWide ? 'lg:col-span-2' : ''} rounded-xl border p-4 space-y-3 overflow-hidden ${
                  item.approved
                    ? 'border-[#E2E8F0] dark:border-slate-700 bg-[#F9FBFC] dark:bg-slate-950/60'
                    : 'border-slate-200 dark:border-slate-800 opacity-50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={item.approved}
                      onChange={(e) => {
                        const next = [...session.analysisItems];
                        next[idx] = { ...item, approved: e.target.checked };
                        setSession({ ...session, analysisItems: next });
                      }}
                      className="accent-[#509EE3]"
                    />
                    <span className="text-sm font-bold text-[#22242B] dark:text-white">{item.title}</span>
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={item.chartType}
                      onChange={(e) => {
                        const next = [...session.analysisItems];
                        const ct = e.target.value as ChartType;
                        next[idx] = { ...item, chartType: ct, chartConfig: { ...item.chartConfig, chartType: ct } };
                        setSession({ ...session, analysisItems: next });
                      }}
                      className="text-[11px] px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 text-[#22242B] dark:text-white"
                    >
                      {(['kpi', 'multi_kpi', 'cards', 'map', 'gauge', 'bar', 'bar_horizontal', 'bar_stacked', 'line', 'area', 'combo', 'waterfall', 'donut', 'pie', 'treemap', 'funnel', 'heatmap', 'scatter', 'table', 'pivot'] as ChartType[]).map(
                        (ct) => (
                          <option key={ct} value={ct}>{ct}</option>
                        )
                      )}
                    </select>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1 ${
                        item.verified
                          ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                          : 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {item.verified ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                      {item.verified ? 'Verified' : 'Error'}
                    </span>
                    <button
                      type="button"
                      title="Remove this visual"
                      onClick={() => {
                        const next = session.analysisItems.filter((x) => x.id !== item.id);
                        setSession({ ...session, analysisItems: next });
                      }}
                      className="p-1 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="text-[11px] text-[#696E7B] dark:text-slate-400">{item.verificationNote}</div>

                <details className="text-xs">
                  <summary className="cursor-pointer text-[#509EE3] inline-flex items-center gap-1 font-semibold">
                    <Code2 className="w-3.5 h-3.5" /> Inspect / Edit DuckDB SQL
                  </summary>
                  <textarea
                    rows={3}
                    value={item.sql}
                    onChange={(e) => {
                      const next = [...session.analysisItems];
                      next[idx] = { ...item, sql: e.target.value };
                      setSession({ ...session, analysisItems: next });
                    }}
                    className="mt-2 w-full p-2 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 font-mono text-[11px] text-[#22242B] dark:text-sky-300"
                  />
                </details>

                {item.previewRows && item.columns && item.verified && (
                  <div className="bg-white dark:bg-slate-900 rounded-xl p-3 border border-[#E8EDF3] dark:border-slate-800 overflow-hidden">
                    <VisualRenderer
                      config={item.chartConfig}
                      rows={item.previewRows}
                      columns={item.columns}
                      darkMode={darkMode}
                      height="auto"
                    />
                  </div>
                )}
              </div>
              );
            })}
          </div>
        </div>
      )}

      {session && session.stage === 5 && (
        <div className="rounded-2xl border border-[#88BF4D]/50 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-extrabold text-[#22242B] dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-[#88BF4D]" /> Executive Dashboard Assembled &amp; Interpreted!
              </h2>
              <p className="text-xs text-[#696E7B] dark:text-slate-400">
                All visuals, slicers, What-If sliders, and grounded insights are ready for client delivery.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setSession(null)}
                className="px-3.5 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 text-xs font-semibold cursor-pointer"
              >
                New Brief
              </button>
              {session.createdDashboardId && (
                <button
                  onClick={() => onOpenDashboard(session.createdDashboardId!)}
                  className="px-5 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer shadow-2xs"
                >
                  <LayoutDashboard className="w-4 h-4" /> Open Dashboard &amp; Deliver to Client
                </button>
              )}
            </div>
          </div>

          {session.executiveSummary && (
            <div className="p-4 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 space-y-2">
              <div className="text-xs font-bold uppercase text-[#509EE3]">Grounded Executive Summary</div>
              <MarkdownView text={session.executiveSummary} className="text-sm text-[#22242B] dark:text-slate-200" />
              {session.recommendations && (
                <ul className="pt-2 space-y-1 text-xs text-[#4C5773] dark:text-slate-300 list-disc pl-4">
                  {session.recommendations.map((r, i) => (
                    <li key={i}>{renderInline(r, `rec${i}`)}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
        </>
      )}
    </div>
  );
};
