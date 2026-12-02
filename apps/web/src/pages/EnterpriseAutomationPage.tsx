import React, { useEffect, useState } from 'react';
import {
  Bell,
  Shield,
  Sparkles,
  Play,
  Trash2,
  Plus,
  GitFork,
  TrendingUp,
  Grid2X2,
  CalendarRange,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';
import type {
  AlertEvent,
  AlertRule,
  QueryResult,
  RlsRule,
  TableSchema,
  UserRole
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { VisualRenderer } from '../visuals/VisualRenderer';

interface EnterpriseAutomationPageProps {
  workspaceId: string;
  darkMode: boolean;
}

export const EnterpriseAutomationPage: React.FC<EnterpriseAutomationPageProps> = ({
  workspaceId,
  darkMode
}) => {
  const [subTab, setSubTab] = useState<'ai_visuals' | 'alerts' | 'rls'>('ai_visuals');
  const [tables, setTables] = useState<TableSchema[]>([]);
  const [statusMsg, setStatusMsg] = useState('');

  // #3 & #7 Signature AI Visuals state
  const [visKind, setVisKind] = useState<'decomp_tree' | 'key_influencers' | 'small_multiples' | 'cohort'>('key_influencers');
  const [selTable, setSelTable] = useState('');
  const [targetCol, setTargetCol] = useState('');
  const [direction, setDirection] = useState<'increase' | 'decrease'>('increase');
  const [entityCol, setEntityCol] = useState('');
  const [dateCol, setDateCol] = useState('');
  const [visResult, setVisResult] = useState<QueryResult | null>(null);
  const [visBusy, setVisBusy] = useState(false);

  // #4 Alerts state
  const [alertRules, setAlertRules] = useState<AlertRule[]>([]);
  const [alertEvents, setAlertEvents] = useState<AlertEvent[]>([]);
  const [newAlert, setNewAlert] = useState({
    name: 'KPI Threshold Alert',
    sql: '',
    operator: '<' as AlertRule['operator'],
    threshold: 100,
    schedule: 'daily' as AlertRule['schedule'],
    webhookUrl: '',
    emailTo: ''
  });

  // #5 RLS state
  const [rlsRules, setRlsRules] = useState<RlsRule[]>([]);
  const [newRls, setNewRls] = useState({
    name: 'Regional Viewer Scope',
    tableName: '',
    columnName: '',
    valuesText: '',
    appliesToRoles: ['viewer'] as UserRole[],
    emailsText: ''
  });

  const loadAll = async () => {
    const [tList, alertsResp, rlsList] = await Promise.all([
      apiFetch<TableSchema[]>(`/api/v1/workspaces/${workspaceId}/tables`).catch(() => []),
      apiFetch<{ rules: AlertRule[]; events: AlertEvent[] }>(`/api/v1/workspaces/${workspaceId}/alerts`).catch(() => ({ rules: [], events: [] })),
      apiFetch<RlsRule[]>(`/api/v1/workspaces/${workspaceId}/rls`).catch(() => [])
    ]);
    setTables(tList);
    setAlertRules(alertsResp.rules || []);
    setAlertEvents(alertsResp.events || []);
    setRlsRules(rlsList || []);

    if (tList[0]) {
      const first = tList[0];
      setSelTable((prev) => (prev && tList.some((x) => x.name === prev) ? prev : first.name));
      setNewRls((prev) => (prev.tableName ? prev : { ...prev, tableName: first.name, columnName: first.columns[0]?.name || '' }));
      const numCol = first.columns.find((c) => c.isMeasure || c.semanticType === 'numeric')?.name || first.columns[0]?.name || '';
      setTargetCol((prev) => prev || numCol);
      const idCol = first.columns.find((c) => c.semanticType === 'id' || c.semanticType === 'categorical')?.name || first.columns[0]?.name || '';
      setEntityCol((prev) => prev || idCol);
      const dtCol = first.columns.find((c) => c.semanticType === 'date')?.name || first.columns[0]?.name || '';
      setDateCol((prev) => prev || dtCol);
      setNewAlert((prev) =>
        prev.sql ? prev : { ...prev, sql: `SELECT COUNT(*) AS metric_val FROM "${first.name}"` }
      );
    }
  };

  useEffect(() => {
    setVisResult(null);
    loadAll();
  }, [workspaceId]);

  const activeSchema = tables.find((t) => t.name === selTable);

  const runSignatureVisual = async () => {
    if (!selTable) return;
    setVisBusy(true);
    setStatusMsg('');
    try {
      if (visKind === 'key_influencers') {
        const resp = await apiFetch<{ result: QueryResult; overallAverage: number }>(
          `/api/v1/workspaces/${workspaceId}/analytics/key-influencers`,
          {
            method: 'POST',
            body: JSON.stringify({ tableName: selTable, targetColumn: targetCol, direction })
          }
        );
        setVisResult(resp.result);
        setStatusMsg(`Computed Key Influencers for ${selTable}.${targetCol} (overall mean: ${resp.overallAverage}).`);
      } else if (visKind === 'cohort') {
        const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/analytics/cohort`, {
          method: 'POST',
          body: JSON.stringify({ tableName: selTable, entityColumn: entityCol, dateColumn: dateCol })
        });
        setVisResult(res);
        setStatusMsg(`Computed Cohort Retention Matrix (${res.rowCount} monthly cohorts).`);
      } else {
        const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/query/sql`, {
          method: 'POST',
          body: JSON.stringify({ sql: `SELECT * FROM "${selTable.replace(/"/g, '""')}" LIMIT 600` })
        });
        setVisResult(res);
        setStatusMsg(`Loaded ${res.rowCount} rows into ${visKind === 'decomp_tree' ? 'Decomposition Tree' : 'Small Multiples'}.`);
      }
    } catch (err) {
      setStatusMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setVisBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-4 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
        <div>
          <h1 className="text-base md:text-lg font-extrabold tracking-tight flex items-center gap-2 text-[#22242B] dark:text-white">
            <Sparkles className="w-5 h-5 text-[#509EE3]" /> Enterprise AI Visuals, Alerts &amp; Row-Level Security
          </h1>
          <p className="text-xs text-[#696E7B] dark:text-slate-400">
            Power BI Decomposition Tree, Key Influencers, Tableau Small Multiples, Auto Cohort Retention, Scheduled KPI Alerts &amp; Multi-Client Row-Level Security.
          </p>
        </div>

        <div className="inline-flex rounded-xl p-1 bg-[#F0F4F8] dark:bg-slate-950 border border-[#E2E8F0] dark:border-slate-800">
          <button
            type="button"
            onClick={() => setSubTab('ai_visuals')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'ai_visuals' ? 'bg-[#509EE3] text-white' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <GitFork className="w-3.5 h-3.5" /> Signature AI Visuals
          </button>
          <button
            type="button"
            onClick={() => setSubTab('alerts')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'alerts' ? 'bg-[#509EE3] text-white' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <Bell className="w-3.5 h-3.5" /> KPI Alerts ({alertRules.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('rls')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'rls' ? 'bg-[#509EE3] text-white' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <Shield className="w-3.5 h-3.5" /> Row-Level Security ({rlsRules.length})
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="px-4 py-2 rounded-xl bg-[#EEF6FC] dark:bg-sky-500/15 border border-[#509EE3]/30 text-xs text-[#2C6FA8] dark:text-sky-300 flex items-center justify-between">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="cursor-pointer font-bold">✕</button>
        </div>
      )}

      {/* ================================================================ */}
      {/* TAB 1: Signature AI Visuals (#3 & #7)                            */}
      {/* ================================================================ */}
      {subTab === 'ai_visuals' && (
        <div className="space-y-4">
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { id: 'key_influencers' as const, label: 'Key Influencers', desc: 'What drives a KPI up or down?', icon: <TrendingUp className="w-4 h-4" /> },
              { id: 'decomp_tree' as const, label: 'Decomposition Tree', desc: 'Interactive root-to-leaf AI drilldown', icon: <GitFork className="w-4 h-4" /> },
              { id: 'small_multiples' as const, label: 'Small Multiples', desc: 'Tableau synchronized trellis grid', icon: <Grid2X2 className="w-4 h-4" /> },
              { id: 'cohort' as const, label: 'Cohort Retention', desc: 'Month 0 → Month 6 retention heatmap', icon: <CalendarRange className="w-4 h-4" /> }
            ].map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setVisKind(v.id);
                  setVisResult(null);
                }}
                className={`p-4 rounded-2xl border text-left transition cursor-pointer ${
                  visKind === v.id
                    ? 'border-[#509EE3] bg-[#EEF6FC]/60 dark:bg-sky-500/10 shadow-2xs'
                    : 'border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-[#509EE3]/50'
                }`}
              >
                <div className="text-[#509EE3] mb-1.5">{v.icon}</div>
                <div className="text-xs font-extrabold text-[#22242B] dark:text-white">{v.label}</div>
                <div className="text-[11px] text-[#696E7B] dark:text-slate-400 mt-0.5">{v.desc}</div>
              </button>
            ))}
          </div>

          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-end gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-bold text-[#696E7B]">Table</span>
              <select
                value={selTable}
                onChange={(e) => {
                  setSelTable(e.target.value);
                  const t = tables.find((x) => x.name === e.target.value);
                  if (t) {
                    setTargetCol(t.columns.find((c) => c.isMeasure || c.semanticType === 'numeric')?.name || t.columns[0]?.name || '');
                    setEntityCol(t.columns.find((c) => c.semanticType === 'id' || c.semanticType === 'categorical')?.name || t.columns[0]?.name || '');
                    setDateCol(t.columns.find((c) => c.semanticType === 'date')?.name || t.columns[0]?.name || '');
                  }
                }}
                className="block px-3 py-1.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                {tables.map((t) => (
                  <option key={t.name} value={t.name}>{t.name}</option>
                ))}
              </select>
            </label>

            {visKind === 'key_influencers' && activeSchema && (
              <>
                <label className="space-y-1">
                  <span className="font-bold text-[#696E7B]">Target Metric</span>
                  <select
                    value={targetCol}
                    onChange={(e) => setTargetCol(e.target.value)}
                    className="block px-3 py-1.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
                  >
                    {activeSchema.columns
                      .filter((c) => c.isMeasure || c.semanticType === 'numeric')
                      .map((c) => (
                        <option key={c.name} value={c.name}>{c.name}</option>
                      ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-bold text-[#696E7B]">Explain What Drives It</span>
                  <select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as 'increase' | 'decrease')}
                    className="block px-3 py-1.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
                  >
                    <option value="increase">Increase (High Drivers)</option>
                    <option value="decrease">Decrease (Low Drivers)</option>
                  </select>
                </label>
              </>
            )}

            {visKind === 'cohort' && activeSchema && (
              <>
                <label className="space-y-1">
                  <span className="font-bold text-[#696E7B]">Customer / Entity ID Column</span>
                  <select
                    value={entityCol}
                    onChange={(e) => setEntityCol(e.target.value)}
                    className="block px-3 py-1.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
                  >
                    {activeSchema.columns.map((c) => (
                      <option key={c.name} value={c.name}>{c.name}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-bold text-[#696E7B]">Date / Timestamp Column</span>
                  <select
                    value={dateCol}
                    onChange={(e) => setDateCol(e.target.value)}
                    className="block px-3 py-1.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
                  >
                    {activeSchema.columns.map((c) => (
                      <option key={c.name} value={c.name}>{c.name}</option>
                    ))}
                  </select>
                </label>
              </>
            )}

            <button
              type="button"
              disabled={visBusy || !selTable}
              onClick={runSignatureVisual}
              className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              <Play className="w-3.5 h-3.5 fill-current" /> {visBusy ? 'Computing...' : 'Run Visual'}
            </button>
          </div>

          {visResult && (
            <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xs">
              <VisualRenderer
                config={{
                  chartType: visKind,
                  title: `${visKind.replace('_', ' ')} — ${selTable}`,
                  yFields: targetCol ? [targetCol] : [],
                  palette: 'powerbi',
                  numberFormat: 'number'
                }}
                rows={visResult.rows}
                columns={visResult.columns}
                darkMode={darkMode}
                height="auto"
              />
            </div>
          )}
        </div>
      )}

      {/* ================================================================ */}
      {/* TAB 2: Scheduled KPI Alerts & Subscriptions (#4)                 */}
      {/* ================================================================ */}
      {subTab === 'alerts' && (
        <div className="grid lg:grid-cols-2 gap-4 text-xs">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await apiFetch(`/api/v1/workspaces/${workspaceId}/alerts`, {
                method: 'POST',
                body: JSON.stringify(newAlert)
              });
              setStatusMsg(`Created scheduled KPI alert "${newAlert.name}".`);
              await loadAll();
            }}
            className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
          >
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#509EE3]" /> New Scheduled KPI Alert / Subscription
            </h3>
            <input
              required
              value={newAlert.name}
              onChange={(e) => setNewAlert({ ...newAlert, name: e.target.value })}
              placeholder="Alert Name (e.g. Daily Revenue Drop Alert)"
              className="w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
            />
            <textarea
              required
              rows={3}
              value={newAlert.sql}
              onChange={(e) => setNewAlert({ ...newAlert, sql: e.target.value })}
              placeholder="SQL returning 1 numeric KPI value (e.g. SELECT SUM(revenue) FROM orders)"
              className="w-full px-3 py-2 rounded-xl bg-[#0F172A] text-sky-300 font-mono border border-slate-700"
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={newAlert.operator}
                onChange={(e) => setNewAlert({ ...newAlert, operator: e.target.value as AlertRule['operator'] })}
                className="px-2.5 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="<">Drops Below (&lt;)</option>
                <option value=">">Exceeds (&gt;)</option>
                <option value="<=">&lt;=</option>
                <option value=">=">&gt;=</option>
                <option value="=">Equals (=)</option>
              </select>
              <input
                type="number"
                step="any"
                value={newAlert.threshold}
                onChange={(e) => setNewAlert({ ...newAlert, threshold: Number(e.target.value) })}
                placeholder="Threshold"
                className="px-2.5 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              />
              <select
                value={newAlert.schedule}
                onChange={(e) => setNewAlert({ ...newAlert, schedule: e.target.value as AlertRule['schedule'] })}
                className="px-2.5 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="hourly">Every Hour</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="manual">Manual Only</option>
              </select>
            </div>
            <input
              value={newAlert.webhookUrl}
              onChange={(e) => setNewAlert({ ...newAlert, webhookUrl: e.target.value })}
              placeholder="Optional Slack / Teams / Discord / n8n Webhook URL"
              className="w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 font-mono"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Create Alert Rule
            </button>
          </form>

          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h3 className="text-sm font-bold">Active Alert Rules ({alertRules.length})</h3>
            {alertRules.length === 0 ? (
              <div className="text-slate-400 py-4">No alert rules created yet.</div>
            ) : (
              <div className="space-y-2">
                {alertRules.map((r) => (
                  <div key={r.id} className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">{r.name}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-800 text-[10px] uppercase font-bold">
                          {r.schedule}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            const ev = await apiFetch<AlertEvent>(`/api/v1/workspaces/${workspaceId}/alerts/${r.id}/run`, { method: 'POST' });
                            setStatusMsg(ev.message);
                            await loadAll();
                          }}
                          className="px-2 py-0.5 rounded-lg bg-emerald-600 text-white font-bold cursor-pointer inline-flex items-center gap-1"
                        >
                          <Play className="w-3 h-3" /> Test Now
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/v1/workspaces/${workspaceId}/alerts/${r.id}`, { method: 'DELETE' });
                            await loadAll();
                          }}
                          className="text-slate-400 hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="font-mono text-[11px] text-slate-400 truncate">{r.sql}</div>
                    {r.lastMessage && (
                      <div className={`text-[11px] font-semibold flex items-center gap-1 ${r.status === 'triggered' ? 'text-amber-500' : 'text-emerald-500'}`}>
                        {r.status === 'triggered' ? <AlertTriangle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                        {r.lastMessage}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {alertEvents.length > 0 && (
              <div className="pt-3 border-t border-[#E8EDF3] dark:border-slate-800 space-y-1.5">
                <div className="font-bold text-slate-400 uppercase text-[10.5px]">Recent Alert Runs</div>
                <div className="max-h-40 overflow-y-auto space-y-1">
                  {alertEvents.slice(0, 10).map((ev) => (
                    <div key={ev.id} className="text-[11px] px-2.5 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 flex justify-between gap-2">
                      <span className="truncate">{ev.message}</span>
                      <span className="text-slate-400 shrink-0">{new Date(ev.createdAt).toLocaleTimeString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* TAB 3: Row-Level Security (RLS) (#5)                             */}
      {/* ================================================================ */}
      {subTab === 'rls' && (
        <div className="grid lg:grid-cols-2 gap-4 text-xs">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await apiFetch(`/api/v1/workspaces/${workspaceId}/rls`, {
                method: 'POST',
                body: JSON.stringify({
                  name: newRls.name,
                  tableName: newRls.tableName,
                  columnName: newRls.columnName,
                  values: newRls.valuesText.split(',').map((s) => s.trim()).filter(Boolean),
                  appliesToRoles: newRls.appliesToRoles,
                  appliesToEmails: newRls.emailsText.split(',').map((s) => s.trim()).filter(Boolean),
                  active: true
                })
              });
              setStatusMsg(`Added Row-Level Security rule "${newRls.name}". Non-admin users matching this rule are automatically filtered in DuckDB.`);
              setNewRls({ ...newRls, valuesText: '', emailsText: '' });
              await loadAll();
            }}
            className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3"
          >
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#509EE3]" /> Create Row-Level Security (RLS) Rule
            </h3>
            <p className="text-[11px] text-slate-400">
              Automatically restrict rows seen by client viewers or specific user emails across all dashboards and queries. Admins always see 100% of rows.
            </p>
            <input
              required
              value={newRls.name}
              onChange={(e) => setNewRls({ ...newRls, name: e.target.value })}
              placeholder="Rule Name (e.g. West Region Client Scope)"
              className="w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newRls.tableName}
                onChange={(e) => {
                  const t = tables.find((x) => x.name === e.target.value);
                  setNewRls({ ...newRls, tableName: e.target.value, columnName: t?.columns[0]?.name || '' });
                }}
                className="px-2.5 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                {tables.map((t) => (
                  <option key={t.name} value={t.name}>{t.name}</option>
                ))}
              </select>
              <select
                value={newRls.columnName}
                onChange={(e) => setNewRls({ ...newRls, columnName: e.target.value })}
                className="px-2.5 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                {(tables.find((t) => t.name === newRls.tableName)?.columns || []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </div>
            <input
              required
              value={newRls.valuesText}
              onChange={(e) => setNewRls({ ...newRls, valuesText: e.target.value })}
              placeholder="Allowed values (comma-separated, e.g. Maharashtra, Gujarat)"
              className="w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
            />
            <input
              value={newRls.emailsText}
              onChange={(e) => setNewRls({ ...newRls, emailsText: e.target.value })}
              placeholder="Apply to specific emails (optional, comma-separated, e.g. client@acme.com)"
              className="w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Save RLS Rule
            </button>
          </form>

          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <h3 className="text-sm font-bold">Active RLS Rules ({rlsRules.length})</h3>
            {rlsRules.length === 0 ? (
              <div className="text-slate-400 py-4">No Row-Level Security rules defined yet.</div>
            ) : (
              <div className="space-y-2">
                {rlsRules.map((r) => (
                  <div key={r.id} className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold">{r.name}</div>
                      <div className="font-mono text-[11px] text-[#509EE3] mt-0.5">
                        {r.tableName}.{r.columnName} IN ({r.values.join(', ')})
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Roles: {r.appliesToRoles.join(', ')} {r.appliesToEmails.length > 0 ? `· Emails: ${r.appliesToEmails.join(', ')}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/v1/workspaces/${workspaceId}/rls/${r.id}`, { method: 'DELETE' });
                        await loadAll();
                      }}
                      className="text-slate-400 hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
