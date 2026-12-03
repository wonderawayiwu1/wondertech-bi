import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  X,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  Target,
  Copy,
  Check,
  RefreshCw,
  FileText,
  Clock
} from 'lucide-react';
import type { SeniorAnalystReport } from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalToast } from '../lib/swal';

interface SeniorAnalystReportModalProps {
  workspaceId: string;
  dashboardId?: string;
  dashboardName?: string;
  onClose: () => void;
}

export const SeniorAnalystReportModal: React.FC<SeniorAnalystReportModalProps> = ({
  workspaceId,
  dashboardId,
  dashboardName,
  onClose
}) => {
  const [reports, setReports] = useState<SeniorAnalystReport[]>([]);
  const [activeReport, setActiveReport] = useState<SeniorAnalystReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [customBrief, setCustomBrief] = useState('');
  const [copied, setCopied] = useState(false);

  const loadReports = async () => {
    setLoading(true);
    try {
      const list = await apiFetch<SeniorAnalystReport[]>(`/api/v1/workspaces/${workspaceId}/senior-reports`);
      setReports(list);
      if (list.length > 0 && !activeReport) {
        setActiveReport(list[0]);
      }
    } catch {
      setReports([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReports();
  }, [workspaceId]);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const created = await apiFetch<SeniorAnalystReport>(`/api/v1/workspaces/${workspaceId}/senior-reports/generate`, {
        method: 'POST',
        body: JSON.stringify({
          dashboardId,
          problemStatement: customBrief.trim() || undefined,
          title: dashboardName ? `${dashboardName} — Senior Analyst Report` : undefined
        })
      });
      setReports((prev) => [created, ...prev]);
      setActiveReport(created);
      setCustomBrief('');
      swalToast('Generated Senior Analyst Intelligence & Forecast Report!', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to generate report', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const copyMarkdown = () => {
    if (!activeReport) return;
    const md = [
      `# ${activeReport.title}`,
      `Generated: ${new Date(activeReport.createdAt).toLocaleString()} | ${activeReport.dataCoverageSummary}`,
      '',
      '## Executive Overview',
      activeReport.executiveOverview,
      '',
      '## Key Findings',
      ...activeReport.keyFindings.map((f, i) => `${i + 1}. **${f.headline}**${f.metricHighlight ? ` (${f.metricHighlight})` : ''}: ${f.detail}`),
      '',
      '## Predictions & Scenario Forecasts',
      ...activeReport.predictions.map(
        (p) =>
          `- **${p.metric}**: Current ${p.currentValue} → Base Forecast ${p.baseCase} (${p.growthRatePct >= 0 ? '+' : ''}${p.growthRatePct}%) | Conservative: ${p.conservative} | Optimistic: ${p.optimistic} (${p.methodology})`
      ),
      '',
      '## Risks & Anomalies',
      ...activeReport.risksAndAnomalies.map((r) => `- **[${r.severity}] ${r.title}**: ${r.detail}`),
      '',
      '## Prioritized Strategic Roadmap',
      ...activeReport.strategicRoadmap.map((s) => `- **${s.horizon}**: ${s.action} — *Impact:* ${s.expectedImpact} (*KPI:* ${s.kpiToTrack})`)
    ].join('\n');
    navigator.clipboard.writeText(md);
    setCopied(true);
    swalToast('Copied full Senior Analyst Report as Markdown!', 'success');
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-5 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="wt-fade-up w-full max-w-5xl max-h-[92vh] rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-50 via-white to-indigo-50/70 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/50 border-b border-slate-100 dark:border-slate-800 px-5 sm:px-7 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Sparkles className="w-7 h-7 stroke-[1.85] text-indigo-600 dark:text-indigo-400 shrink-0 drop-shadow-[0_4px_10px_rgba(79,70,229,0.28)]" />
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
                Senior Data Analyst — Deep Insights &amp; Predictions
              </h2>
              <p className="text-[12px] text-slate-500 dark:text-slate-400 truncate">
                Grounded DuckDB statistical findings, regression/scenario forecasts, risks, and 30/90-day action roadmap.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeReport && (
              <button
                type="button"
                onClick={copyMarkdown}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-indigo-400 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy Report'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Action & Saved History Bar */}
        <div className="px-5 sm:px-7 py-3 bg-slate-50/80 dark:bg-slate-950/50 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2.5">
          <input
            value={customBrief}
            onChange={(e) => setCustomBrief(e.target.value)}
            placeholder="Optional focus question or problem statement for this Senior Report..."
            className="flex-1 min-w-[220px] px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:border-indigo-400"
          />
          <button
            type="button"
            disabled={generating}
            onClick={handleGenerate}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
            {generating ? 'Running Deep Analysis & Forecasts...' : activeReport ? 'Generate Fresh Report' : 'Generate Senior Analyst Report'}
          </button>

          {reports.length > 1 && (
            <select
              value={activeReport?.id || ''}
              onChange={(e) => setActiveReport(reports.find((r) => r.id === e.target.value) || null)}
              className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
            >
              {reports.map((r, i) => (
                <option key={r.id} value={r.id}>
                  Report #{reports.length - i} · {new Date(r.createdAt).toLocaleDateString()}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Report Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-7 space-y-6">
          {loading ? (
            <div className="py-16 text-center text-xs text-slate-400 animate-pulse">Loading saved Senior Analyst reports...</div>
          ) : !activeReport ? (
            <div className="py-14 text-center space-y-3 max-w-md mx-auto">
              <FileText className="w-12 h-12 text-indigo-500 mx-auto opacity-80" />
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Ready for Deep Senior Analyst Synthesis
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Click <strong>Generate Senior Analyst Report</strong> above to run live DuckDB statistical aggregations, regression/scenario forecasts, risk diagnostics, and a 30/90-day strategic roadmap tailored to this project.
              </p>
            </div>
          ) : (
            <>
              {/* Meta Banner */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-600 dark:text-indigo-400">
                  <CheckCircle2 className="w-3.5 h-3.5" /> {activeReport.dataCoverageSummary}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" /> {new Date(activeReport.createdAt).toLocaleString()} · {activeReport.providerUsed}
                </span>
              </div>

              {/* 1. Executive Overview */}
              <div className="rounded-2xl bg-gradient-to-r from-indigo-50/80 via-slate-50/70 to-transparent dark:from-indigo-950/40 dark:via-slate-900 dark:to-transparent border-l-4 border-indigo-600 p-5">
                <div className="text-[10.5px] font-bold uppercase tracking-widest text-indigo-600 dark:text-indigo-400 mb-1.5">
                  Executive Overview
                </div>
                <p className="text-[14px] leading-[1.72] text-slate-800 dark:text-slate-100 font-medium">
                  {activeReport.executiveOverview}
                </p>
              </div>

              {/* 2. Data-Backed Predictions & Scenario Forecasts */}
              {activeReport.predictions.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-emerald-600" />
                    <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                      Predictive Forecasts &amp; Scenario Modeling
                    </h3>
                  </div>
                  <div className="grid md:grid-cols-2 gap-4">
                    {activeReport.predictions.map((p, i) => (
                      <div
                        key={i}
                        className="rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-4.5 space-y-3 shadow-2xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-display text-sm font-bold text-slate-900 dark:text-white capitalize">
                              {p.metric}
                            </div>
                            <div className="text-[11px] text-slate-400">Current: {p.currentValue}</div>
                          </div>
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-bold ${
                              p.growthRatePct >= 0
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                                : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                            }`}
                          >
                            {p.growthRatePct >= 0 ? '+' : ''}
                            {p.growthRatePct}% Base ({p.confidence})
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2 border border-slate-100 dark:border-slate-800">
                            <div className="text-[9.5px] font-bold uppercase text-slate-400">Conservative</div>
                            <div className="font-display text-xs font-extrabold text-slate-700 dark:text-slate-200 mt-0.5 tabular-nums">{p.conservative}</div>
                          </div>
                          <div className="rounded-xl bg-indigo-50/80 dark:bg-indigo-500/15 p-2 border border-indigo-200/70 dark:border-indigo-500/30">
                            <div className="text-[9.5px] font-bold uppercase text-indigo-600 dark:text-indigo-300">Base Case</div>
                            <div className="font-display text-xs font-extrabold text-indigo-700 dark:text-indigo-200 mt-0.5 tabular-nums">{p.baseCase}</div>
                          </div>
                          <div className="rounded-xl bg-emerald-50/80 dark:bg-emerald-500/15 p-2 border border-emerald-200/70 dark:border-emerald-500/30">
                            <div className="text-[9.5px] font-bold uppercase text-emerald-600 dark:text-emerald-300">Optimistic</div>
                            <div className="font-display text-xs font-extrabold text-emerald-700 dark:text-emerald-200 mt-0.5 tabular-nums">{p.optimistic}</div>
                          </div>
                        </div>
                        <p className="text-[12px] text-slate-600 dark:text-slate-300 leading-relaxed">{p.commentary}</p>
                        <div className="text-[10.5px] text-slate-400 italic">{p.methodology}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 3. Deep Key Findings */}
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-600" />
                  <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                    Deep Key Findings ({activeReport.keyFindings.length})
                  </h3>
                </div>
                <div className="grid md:grid-cols-2 gap-3.5">
                  {activeReport.keyFindings.map((f, i) => (
                    <div
                      key={i}
                      className="rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-4 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white">{f.headline}</span>
                        {f.metricHighlight && (
                          <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10.5px] font-bold shrink-0 tabular-nums">
                            {f.metricHighlight}
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] text-slate-600 dark:text-slate-300 leading-[1.62]">{f.detail}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* 4. Risks & Anomalies */}
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                  <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                    Risks, Concentrations &amp; Anomalies
                  </h3>
                </div>
                <div className="grid md:grid-cols-3 gap-3.5">
                  {activeReport.risksAndAnomalies.map((r, i) => (
                    <div
                      key={i}
                      className="rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-1.5"
                    >
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          r.severity === 'High'
                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        }`}
                      >
                        {r.severity} Risk
                      </span>
                      <div className="font-display text-[13px] font-bold text-slate-900 dark:text-white">{r.title}</div>
                      <p className="text-[12px] text-slate-600 dark:text-slate-300 leading-relaxed">{r.detail}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* 5. Prioritized Strategic Action Roadmap */}
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Target className="w-4 h-4 text-indigo-600" />
                  <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white">
                    Prioritized Strategic Action Roadmap
                  </h3>
                </div>
                <div className="grid md:grid-cols-3 gap-3.5">
                  {activeReport.strategicRoadmap.map((s, i) => (
                    <div
                      key={i}
                      className="rounded-2xl border border-indigo-200/70 dark:border-indigo-500/30 bg-white dark:bg-slate-950/60 p-4 space-y-2 shadow-2xs"
                    >
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10.5px] font-bold">
                        {s.horizon}
                      </span>
                      <p className="text-[12.5px] font-medium text-slate-800 dark:text-slate-100 leading-relaxed">{s.action}</p>
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] space-y-0.5">
                        <div className="text-emerald-600 dark:text-emerald-400 font-semibold">Impact: {s.expectedImpact}</div>
                        <div className="text-slate-400">Track KPI: {s.kpiToTrack}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
