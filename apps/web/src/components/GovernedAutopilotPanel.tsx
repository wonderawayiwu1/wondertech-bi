import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Sparkles,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Play,
  Sliders,
  FileCheck2,
  RefreshCw,
  Trash2,
  Save,
  Clock,
  Lock
} from 'lucide-react';
import type {
  AutopilotAutomationLevel,
  AutopilotExecution,
  AutopilotPlan,
  AutopilotPlanStep,
  AutopilotPolicy,
  AutopilotStalenessReport,
  TableSchema
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalToast } from '../lib/swal';

const LEVEL_META: Record<AutopilotAutomationLevel, { title: string; subtitle: string }> = {
  1: { title: 'Level 1 — Assisted Analysis', subtitle: 'Inspect, profile & recommend only. Blocks automatic data changes.' },
  2: { title: 'Level 2 — Supervised Automation', subtitle: 'Reversible ops after plan approval; explicit approval for destructive/output ops.' },
  3: { title: 'Level 3 — Controlled Automation', subtitle: 'Policy-allowlisted ops run automatically; destructive ops still require approval.' },
  4: { title: 'Level 4 — Advanced Governed', subtitle: 'Full multi-step DAG workflow within server-side policies & verification.' }
};

export const GovernedAutopilotPanel: React.FC<{ workspaceId: string }> = ({ workspaceId }) => {
  const [tables, setTables] = useState<TableSchema[]>([]);
  const [selectedDatasets, setSelectedDatasets] = useState<string[]>([]);
  const [objective, setObjective] = useState('Clean duplicate records, normalize text, impute missing numeric values, and validate output');
  const [level, setLevel] = useState<AutopilotAutomationLevel>(2);
  const [subTab, setSubTab] = useState<'workspace' | 'executions' | 'policies'>('workspace');

  const [plans, setPlans] = useState<AutopilotPlan[]>([]);
  const [activePlan, setActivePlan] = useState<AutopilotPlan | null>(null);
  const [editableSteps, setEditableSteps] = useState<AutopilotPlanStep[]>([]);
  const [staleness, setStaleness] = useState<AutopilotStalenessReport | null>(null);
  const [executions, setExecutions] = useState<AutopilotExecution[]>([]);
  const [activeExec, setActiveExec] = useState<AutopilotExecution | null>(null);
  const [policies, setPolicies] = useState<AutopilotPolicy[]>([]);
  const [busy, setBusy] = useState(false);

  const loadAll = async (keepPlanId?: string) => {
    try {
      const [tRes, pRes, eRes, polRes] = await Promise.all([
        apiFetch<TableSchema[]>(`/api/v1/workspaces/${workspaceId}/tables`),
        apiFetch<{ plans: AutopilotPlan[] }>(`/api/v1/workspaces/${workspaceId}/autopilot/plans`),
        apiFetch<{ executions: AutopilotExecution[] }>(`/api/v1/workspaces/${workspaceId}/autopilot/executions`),
        apiFetch<{ policies: AutopilotPolicy[] }>(`/api/v1/workspaces/${workspaceId}/autopilot/policies`)
      ]);
      const tList = Array.isArray(tRes) ? tRes : [];
      setTables(tList);
      if (selectedDatasets.length === 0 && tList[0]) setSelectedDatasets([tList[0].name]);

      const planList = pRes.plans || [];
      setPlans(planList);
      setExecutions(eRes.executions || []);
      setPolicies(polRes.policies || []);

      const targetId = keepPlanId || activePlan?.id || planList[0]?.id;
      const found = targetId ? planList.find((p) => p.id === targetId) || null : null;
      if (found) {
        setActivePlan(found);
        setEditableSteps(found.steps);
        try {
          const s = await apiFetch<AutopilotStalenessReport>(
            `/api/v1/workspaces/${workspaceId}/autopilot/plans/${found.id}/staleness`
          );
          setStaleness(s);
        } catch {
          setStaleness(null);
        }
      }
      if (!activeExec && (eRes.executions || []).length > 0) {
        setActiveExec(eRes.executions[0]);
      }
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to load Autopilot state', 'error');
    }
  };

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const handleAnalyze = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ plan: AutopilotPlan }>(
        `/api/v1/workspaces/${workspaceId}/autopilot/analyze`,
        {
          method: 'POST',
          body: JSON.stringify({
            objective,
            datasets: selectedDatasets,
            automationLevel: level
          })
        }
      );
      setActivePlan(res.plan);
      setEditableSteps(res.plan.steps);
      swalToast(
        res.plan.clarificationNeeded
          ? 'Clarification required before building execution plan'
          : `Generated governed plan v${res.plan.version} (${res.plan.steps.length} steps)`,
        res.plan.clarificationNeeded ? 'warning' : 'success'
      );
      await loadAll(res.plan.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Analysis failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEditedPlan = async (refreshFingerprint = false) => {
    if (!activePlan) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ plan: AutopilotPlan }>(
        `/api/v1/workspaces/${workspaceId}/autopilot/plans/${activePlan.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            steps: editableSteps,
            automationLevel: level,
            refreshFingerprint,
            changeNote: refreshFingerprint ? 'Revalidated dataset fingerprint' : 'Edited plan steps'
          })
        }
      );
      setActivePlan(res.plan);
      setEditableSteps(res.plan.steps);
      swalToast(`Saved plan v${res.plan.version} (revalidated)`, 'success');
      await loadAll(res.plan.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Plan validation failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!activePlan) return;
    setBusy(true);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/autopilot/plans/${activePlan.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ comment: 'Approved via Governed Autopilot UI' })
      });
      swalToast('Plan approved for execution', 'success');
      await loadAll(activePlan.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Approval blocked', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!activePlan) return;
    setBusy(true);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/autopilot/plans/${activePlan.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Rejected by analyst during review' })
      });
      swalToast('Plan rejected', 'warning');
      await loadAll(activePlan.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Rejection failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExecute = async () => {
    if (!activePlan) return;
    setBusy(true);
    try {
      const exec = await apiFetch<AutopilotExecution>(
        `/api/v1/workspaces/${workspaceId}/autopilot/plans/${activePlan.id}/execute`,
        {
          method: 'POST',
          body: JSON.stringify({ idempotencyKey: `ui_${activePlan.id}_v${activePlan.version}_${Date.now()}` })
        }
      );
      setActiveExec(exec);
      setSubTab('executions');
      swalToast(
        `Execution ${exec.status.toUpperCase()} (${exec.verificationReport?.passedChecks ?? 0} verification check(s) passed)`,
        exec.status === 'completed' ? 'success' : exec.status === 'completed_with_warnings' ? 'warning' : 'error'
      );
      await loadAll(activePlan.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Execution blocked', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePolicyLevel = async (pol: AutopilotPolicy, nextLevel: AutopilotAutomationLevel) => {
    setBusy(true);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/autopilot/policies/${pol.id}`, {
        method: 'PUT',
        body: JSON.stringify({ automationLevel: nextLevel })
      });
      swalToast(`Updated "${pol.name}" to Level ${nextLevel}`, 'success');
      await loadAll(activePlan?.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Policy update failed (admin required)', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1.5 text-xs">
          {(
            [
              ['workspace', 'Autopilot Planner & Approvals', Sparkles],
              ['executions', `Executions & Verification (${executions.length})`, FileCheck2],
              ['policies', `Automation Policies (${policies.length})`, Sliders]
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                subTab === id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void loadAll(activePlan?.id)}
          className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-100 dark:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {/* A, B, C, D: Workspace, Inspection, Editable Plan & Approval */}
      {subTab === 'workspace' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="md:col-span-2">
                <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                  Analytical Objective
                </label>
                <textarea
                  rows={2}
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                  placeholder="Describe what you want Autopilot to inspect, clean, transform, or verify…"
                />
              </div>
              <div className="space-y-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                    Automation Level
                  </label>
                  <select
                    value={level}
                    onChange={(e) => setLevel(Number(e.target.value) as AutopilotAutomationLevel)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-semibold"
                  >
                    {([1, 2, 3, 4] as AutopilotAutomationLevel[]).map((lvl) => (
                      <option key={lvl} value={lvl}>{LEVEL_META[lvl].title}</option>
                    ))}
                  </select>
                  <p className="text-[10px] text-slate-400 mt-0.5">{LEVEL_META[level].subtitle}</p>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">Target Dataset</label>
                  <select
                    value={selectedDatasets[0] || ''}
                    onChange={(e) => setSelectedDatasets(e.target.value ? [e.target.value] : [])}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                  >
                    {tables.map((t) => (
                      <option key={t.name} value={t.name}>
                        {t.name} ({t.rowCount.toLocaleString()} rows)
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleAnalyze()}
                disabled={busy}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {busy ? 'Inspecting & Planning…' : 'Inspect Dataset & Generate Governed Plan'}
              </button>

              {plans.length > 0 && (
                <select
                  value={activePlan?.id || ''}
                  onChange={(e) => void loadAll(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                >
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} v{p.version} ({p.status.toUpperCase()}) — {p.objective.slice(0, 40)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {activePlan && (
            <div className="space-y-4">
              {/* Clarification Questions */}
              {activePlan.clarificationNeeded && activePlan.clarificationQuestions && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 space-y-1">
                  <div className="font-bold">Clarification Needed Before Planning:</div>
                  {activePlan.clarificationQuestions.map((q, i) => (
                    <div key={i}>• {q}</div>
                  ))}
                </div>
              )}

              {/* Stale Plan Banner */}
              {staleness?.isStale && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
                  <div>
                    <strong>Stale Plan Detected:</strong> {staleness.reasons.join(' ')}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveEditedPlan(true)}
                    disabled={busy}
                    className="px-3 py-1 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer"
                  >
                    Revalidate & Refresh Fingerprints
                  </button>
                </div>
              )}

              {/* B. Real Dataset Inspection Summary */}
              {activePlan.inspections.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  {activePlan.inspections.map((ins) => (
                    <div key={ins.tableName} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-3 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold">{ins.tableName}</span>
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 text-[10px] font-mono uppercase">
                          {ins.profileMode}
                        </span>
                      </div>
                      <div className="text-slate-500">
                        {ins.rowCount.toLocaleString()} rows · {ins.columnCount} cols · Completeness {ins.completenessPct}%
                      </div>
                      <div className="text-slate-500">
                        Duplicates: <strong>{ins.duplicateRowCount}</strong> · Audit: <strong>{ins.auditScore}/100</strong> · Rules: <strong>{ins.activeValidationRules}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* C & D. Editable Plan Steps + Approval Controls */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <ShieldCheck className="w-4 h-4 text-indigo-500" />
                    <span className="font-bold text-sm">
                      Execution Plan v{activePlan.version} — Status:{' '}
                      <span className="uppercase text-indigo-500">{activePlan.status}</span>
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold">
                      Risk: {activePlan.riskAssessment.overallRisk.toUpperCase()}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => void handleSaveEditedPlan(false)}
                      disabled={busy}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" /> Save Edits
                    </button>
                    {activePlan.status !== 'approved' && !activePlan.riskAssessment.blockedByPolicy && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleApprove()}
                          disabled={busy || staleness?.isStale}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Approve Plan
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleReject()}
                          disabled={busy}
                          className="px-3 py-1.5 rounded-lg bg-rose-600/15 text-rose-600 hover:bg-rose-600/25 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" /> Reject
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleExecute()}
                      disabled={
                        busy ||
                        staleness?.isStale ||
                        activePlan.riskAssessment.blockedByPolicy ||
                        (activePlan.riskAssessment.requiresApproval && activePlan.status !== 'approved')
                      }
                      className="px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      <Play className="w-3.5 h-3.5" /> Execute DAG
                    </button>
                  </div>
                </div>

                {activePlan.riskAssessment.riskFactors.length > 0 && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5">
                    {activePlan.riskAssessment.riskFactors.map((rf, i) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {rf}
                      </div>
                    ))}
                  </div>
                )}

                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {editableSteps.map((step, idx) => (
                    <div key={step.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={step.enabled}
                          disabled={step.nodeType === 'source_table'}
                          onChange={(e) =>
                            setEditableSteps((prev) =>
                              prev.map((s, i) => (i === idx ? { ...s, enabled: e.target.checked } : s))
                            )
                          }
                          className="mt-1"
                        />
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold">{idx + 1}. {step.label}</span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">
                              {step.nodeType} · {step.engine}
                            </span>
                            {step.destructive && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 text-[10px] font-bold">
                                DESTRUCTIVE
                              </span>
                            )}
                            {step.policyEvaluation && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  step.policyEvaluation.decision === 'prohibited'
                                    ? 'bg-rose-500/20 text-rose-600'
                                    : step.policyEvaluation.requiresApproval
                                    ? 'bg-amber-500/15 text-amber-600'
                                    : 'bg-emerald-500/15 text-emerald-600'
                                }`}
                              >
                                {step.policyEvaluation.decision.replace('_', ' ')}
                              </span>
                            )}
                          </div>
                          <div className="text-slate-500 text-[11px]">{step.description}</div>
                          {step.expectedRowImpact && (
                            <div className="text-[10px] font-mono text-slate-400">Impact: {step.expectedRowImpact}</div>
                          )}
                        </div>
                      </div>
                      {step.nodeType !== 'source_table' && step.nodeType !== 'output_table' && (
                        <button
                          type="button"
                          onClick={() => setEditableSteps((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-slate-400 hover:text-rose-500 cursor-pointer"
                          title="Remove step"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* E & F: Execution Monitor & Deterministic Verification Report */}
      {subTab === 'executions' && (
        <div className="space-y-4">
          {executions.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-8 text-center text-xs text-slate-400">
              No Autopilot executions recorded yet. Generate and approve a plan first.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-3 space-y-2 text-xs">
                <h4 className="font-bold text-slate-400 uppercase text-[11px]">Execution History</h4>
                {executions.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setActiveExec(ex)}
                    className={`w-full text-left p-2.5 rounded-xl border cursor-pointer ${
                      activeExec?.id === ex.id
                        ? 'border-indigo-500 bg-indigo-500/10'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold font-mono">{ex.id}</span>
                      <span className="text-[10px] font-bold uppercase">{ex.status}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5 inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {new Date(ex.startedAt).toLocaleString()} · {ex.durationMs ?? 0}ms
                    </div>
                  </button>
                ))}
              </div>

              <div className="lg:col-span-2 space-y-3">
                {activeExec && (
                  <>
                    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <h4 className="font-bold text-sm">Execution {activeExec.id} (Level {activeExec.automationLevel})</h4>
                        <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-600 font-bold uppercase text-[11px]">
                          {activeExec.status}
                        </span>
                      </div>
                      {activeExec.groundedSummary && (
                        <p className="text-slate-600 dark:text-slate-300">{activeExec.groundedSummary}</p>
                      )}
                      {activeExec.errorMessage && (
                        <div className="p-2 rounded bg-rose-500/10 text-rose-600 font-semibold">{activeExec.errorMessage}</div>
                      )}
                      <div className="space-y-1 pt-2 border-t border-slate-100 dark:border-slate-800">
                        {activeExec.steps.map((st) => (
                          <div key={st.stepId} className="flex items-center justify-between text-[11px]">
                            <span>{st.label} ({st.nodeType})</span>
                            <span className="font-mono text-slate-400">
                              {st.inputRowCount ?? '-'} → {st.outputRowCount ?? '-'} rows · {st.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {activeExec.verificationReport && (
                      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-2.5 text-xs">
                        <div className="flex items-center justify-between">
                          <h4 className="font-bold text-sm flex items-center gap-1.5">
                            <FileCheck2 className="w-4 h-4 text-emerald-500" />
                            Post-Execution Deterministic Verification Report
                          </h4>
                          <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-600 font-bold uppercase text-[10px]">
                            {activeExec.verificationReport.overallStatus} ({activeExec.verificationReport.passedChecks} passed / {activeExec.verificationReport.warningChecks} warn / {activeExec.verificationReport.failedChecks} fail)
                          </span>
                        </div>
                        <div className="divide-y divide-slate-100 dark:divide-slate-800">
                          {activeExec.verificationReport.checks.map((c) => (
                            <div key={c.id} className="py-2 flex items-start justify-between gap-2">
                              <div>
                                <div className="font-semibold">{c.checkName}</div>
                                <div className="text-[11px] text-slate-500">
                                  Expected: {c.expected} · Actual: {c.actual}
                                </div>
                                <div className="text-[10px] text-slate-400">{c.evidence}</div>
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                                  c.status === 'passed'
                                    ? 'bg-emerald-500/15 text-emerald-600'
                                    : c.status === 'warning'
                                    ? 'bg-amber-500/15 text-amber-600'
                                    : 'bg-rose-500/15 text-rose-600'
                                }`}
                              >
                                {c.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* G: Automation Policy Settings */}
      {subTab === 'policies' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-3 text-xs">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-indigo-500" />
            <h4 className="font-bold text-sm">Workspace Automation Policies (Server-Side Enforced)</h4>
          </div>
          {policies.map((pol) => (
            <div key={pol.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-bold">{pol.name}</span>{' '}
                  <span className="text-slate-400 font-mono">v{pol.version}</span>
                </div>
                <select
                  value={pol.automationLevel}
                  onChange={(e) => void handleUpdatePolicyLevel(pol, Number(e.target.value) as AutopilotAutomationLevel)}
                  className="px-2 py-1 rounded bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-semibold"
                >
                  {([1, 2, 3, 4] as AutopilotAutomationLevel[]).map((lvl) => (
                    <option key={lvl} value={lvl}>{LEVEL_META[lvl].title}</option>
                  ))}
                </select>
              </div>
              <div className="text-slate-500">{pol.description}</div>
              <div className="flex flex-wrap gap-3 text-[11px] text-slate-400">
                <span>Max Affected Rows: <strong>{(pol.maxAffectedRows || 0).toLocaleString()}</strong></span>
                <span>Schema Changes: <strong>{pol.allowSchemaChanges ? 'Allowed' : 'Prohibited'}</strong></span>
                <span>SourceVault Required: <strong>{pol.requireRollbackVault ? 'Yes' : 'No'}</strong></span>
                <span>Post-Verification: <strong>{pol.requirePostVerification ? 'Required' : 'Optional'}</strong></span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
