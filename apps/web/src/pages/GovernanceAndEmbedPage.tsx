import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Plug,
  Code,
  Copy,
  Check,
  Plus,
  Trash2,
  Play,
  Lock,
  Sparkles
} from 'lucide-react';
import type {
  AIGovernanceSettings,
  AIAuditLogEntry,
  AgentApiKey,
  Dashboard
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { VisualRenderer } from '../visuals/VisualRenderer';

interface GovernanceAndEmbedPageProps {
  workspaceId: string;
  darkMode: boolean;
}

export const GovernanceAndEmbedPage: React.FC<GovernanceAndEmbedPageProps> = ({
  workspaceId,
  darkMode
}) => {
  const [tab, setTab] = useState<'governance' | 'mcp' | 'embed'>('governance');
  const [gov, setGov] = useState<AIGovernanceSettings>({
    scopedAccess: true,
    curatedOnlyMode: false,
    dailyTokenLimit: 500000,
    enableMcpServer: true,
    auditLoggingEnabled: true
  });
  const [stats, setStats] = useState<{
    totalInteractions: number;
    totalTokensEstimate: number;
    bySource: { source: string; count: number }[];
    byDay: { day: string; conversations: number; tokens: number }[];
    recentLogs: AIAuditLogEntry[];
  }>({ totalInteractions: 0, totalTokensEstimate: 0, bySource: [], byDay: [], recentLogs: [] });

  const [keys, setKeys] = useState<AgentApiKey[]>([]);
  const [newKeyName, setNewKeyName] = useState('Claude / Cursor MCP Agent');
  const [generatedSecret, setGeneratedSecret] = useState('');
  const [mcpTestOutput, setMcpTestOutput] = useState('');
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [copiedId, setCopiedId] = useState('');
  const [notice, setNotice] = useState('');

  const loadAll = async () => {
    // Load independently: a viewer may not see governance or agent keys, but must still see dashboards.
    const [gSet, kSet, dSet] = await Promise.allSettled([
      apiFetch<{
        governance: AIGovernanceSettings;
        totalInteractions: number;
        totalTokensEstimate: number;
        bySource: { source: string; count: number }[];
        byDay: { day: string; conversations: number; tokens: number }[];
        recentLogs: AIAuditLogEntry[];
      }>('/api/v1/ai/governance'),
      apiFetch<AgentApiKey[]>('/api/v1/agent-keys'),
      apiFetch<Dashboard[]>(`/api/v1/workspaces/${workspaceId}/dashboards`)
    ]);
    if (gSet.status === 'fulfilled') {
      setGov(gSet.value.governance);
      setStats(gSet.value);
    }
    if (kSet.status === 'fulfilled') setKeys(kSet.value);
    if (dSet.status === 'fulfilled') setDashboards(dSet.value);
    const firstErr = [gSet, kSet, dSet].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    setNotice(firstErr ? `Some sections could not load: ${firstErr.reason instanceof Error ? firstErr.reason.message : String(firstErr.reason)}` : '');
  };

  useEffect(() => {
    loadAll().catch(() => {});
  }, [workspaceId]);

  const updateGov = async (patch: Partial<AIGovernanceSettings>) => {
    try {
      const next = await apiFetch<AIGovernanceSettings>('/api/v1/ai/governance', {
        method: 'PUT',
        body: JSON.stringify(patch)
      });
      setGov(next);
      setNotice('');
    } catch (err) {
      setNotice(`Could not update governance settings: ${err instanceof Error ? err.message : String(err)} (administrators only).`);
    }
  };

  const createKey = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ key: AgentApiKey; rawSecret: string }>('/api/v1/agent-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newKeyName, workspaceId })
      });
      setGeneratedSecret(res.rawSecret);
      setNotice('');
      await loadAll();
    } catch (err) {
      setNotice(`Could not create the key: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const testMcpEndpoint = async () => {
    // The MCP endpoint only accepts Agent API keys (never the browser session).
    if (!generatedSecret) {
      setMcpTestOutput('Generate an Agent API key below first: MCP requests are authenticated with "Authorization: Bearer wtbi_...".');
      return;
    }
    try {
      const resp = await fetch('/api/v1/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${generatedSecret}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      });
      const json = await resp.json().catch(() => ({ error: resp.statusText }));
      setMcpTestOutput(JSON.stringify(json, null, 2));
    } catch (err) {
      setMcpTestOutput(`MCP request failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const copyText = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 1800);
  };

  const mcpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        'wondertech-bi': {
          url: `${window.location.origin}/api/v1/mcp`,
          headers: { Authorization: `Bearer ${generatedSecret || '<YOUR_AGENT_API_KEY>'}` }
        }
      }
    },
    null,
    2
  );

  const reactSdkSnippet = `import { WonderTechProvider, InteractiveDashboard, WonderBotQuestion } from '@wondertech/embed-sdk';

export function ClientAnalyticsPage({ authConfig, theme }) {
  return (
    <WonderTechProvider instanceUrl="${window.location.origin}" authConfig={authConfig} theme={theme}>
      <InteractiveDashboard dashboardId="${dashboards[0]?.id || 'dash_demo_exec'}" />
      <WonderBotQuestion workspaceId="${workspaceId}" />
    </WonderTechProvider>
  );
}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight text-[#22242B] dark:text-white">
            AI Governance, Official MCP Server &amp; Embedded Analytics
          </h1>
          <p className="text-xs text-[#696E7B] dark:text-slate-400">
            Stay in control over what AI can see and do, connect external AI clients via MCP, or embed interactive analytics &amp; WonderBot into client apps.
          </p>
        </div>

        {notice && (
          <div role="alert" className="w-full rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            {notice}
          </div>
        )}
        <div className="inline-flex rounded-xl bg-[#E8EDF3] dark:bg-slate-800 p-1 text-xs font-bold">
          <button
            onClick={() => setTab('governance')}
            className={`px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'governance' ? 'bg-white dark:bg-slate-900 text-[#509EE3] shadow-2xs' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" /> AI Governance &amp; Usage
          </button>
          <button
            onClick={() => setTab('mcp')}
            className={`px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'mcp' ? 'bg-white dark:bg-slate-900 text-[#509EE3] shadow-2xs' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <Plug className="w-3.5 h-3.5" /> MCP &amp; Agent API
          </button>
          <button
            onClick={() => setTab('embed')}
            className={`px-3.5 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'embed' ? 'bg-white dark:bg-slate-900 text-[#509EE3] shadow-2xs' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <Code className="w-3.5 h-3.5" /> Embedded Analytics SDK
          </button>
        </div>
      </div>

      {/* ================================================================== */}
      {/* TAB 1: AI GOVERNANCE & USAGE STATS (Exact Screenshot 6)            */}
      {/* ================================================================== */}
      {tab === 'governance' && (
        <div className="grid lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-base font-extrabold text-[#22242B] dark:text-white">
              Stay in control over what AI can see and do
            </h2>
            <p className="text-xs text-[#696E7B] dark:text-slate-400">
              Governance is built in, for WonderBot and for the agents you connect through MCP.
            </p>

            <div className="space-y-3 text-xs pt-2">
              <label className="flex items-start gap-3 p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={gov.scopedAccess}
                  onChange={(e) => updateGov({ scopedAccess: e.target.checked })}
                  className="mt-0.5 accent-[#509EE3]"
                />
                <div>
                  <div className="font-bold text-[#22242B] dark:text-white">Scoped access</div>
                  <div className="text-[#696E7B] dark:text-slate-400 mt-0.5">
                    AI never sees more than the active Client Workspace and user role permissions.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={gov.curatedOnlyMode}
                  onChange={(e) => updateGov({ curatedOnlyMode: e.target.checked })}
                  className="mt-0.5 accent-[#509EE3]"
                />
                <div>
                  <div className="font-bold text-[#22242B] dark:text-white">Surface verified content first</div>
                  <div className="text-[#696E7B] dark:text-slate-400 mt-0.5">
                    Prioritize curated Metrics, Glossary definitions, and verified Saved Questions.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-3 p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={gov.auditLoggingEnabled}
                  onChange={(e) => updateGov({ auditLoggingEnabled: e.target.checked })}
                  className="mt-0.5 accent-[#509EE3]"
                />
                <div>
                  <div className="font-bold text-[#22242B] dark:text-white">Audit logs</div>
                  <div className="text-[#696E7B] dark:text-slate-400 mt-0.5">
                    Record conversation logs, SQL queries, token estimates, and MCP analytics.
                  </div>
                </div>
              </label>

              <div className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 flex items-center justify-between">
                <div>
                  <div className="font-bold text-[#22242B] dark:text-white">Daily token budget</div>
                  <div className="text-[#696E7B] dark:text-slate-400">Cap AI token usage across your studio</div>
                </div>
                <input
                  type="number"
                  value={gov.dailyTokenLimit}
                  onChange={(e) => updateGov({ dailyTokenLimit: Number(e.target.value) })}
                  className="w-28 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 font-mono text-right"
                />
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#22242B] dark:text-white">Usage stats</h3>
              <div className="flex items-center gap-3 text-xs text-[#696E7B]">
                <span><strong>{stats.totalInteractions}</strong> interactions</span>
                <span>•</span>
                <span><strong>{stats.totalTokensEstimate.toLocaleString()}</strong> est. tokens</span>
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div className="p-3.5 rounded-xl border border-[#F0F3F6] dark:border-slate-800">
                <div className="text-xs font-bold mb-2">Conversations per day</div>
                <VisualRenderer
                  config={{
                    chartType: 'area',
                    xField: 'day',
                    yFields: ['conversations'],
                    palette: 'powerbi',
                    numberFormat: 'integer',
                    showLegend: false,
                    smoothLine: true
                  }}
                  rows={stats.byDay}
                  columns={[
                    { name: 'day', type: 'VARCHAR' },
                    { name: 'conversations', type: 'INTEGER' }
                  ]}
                  darkMode={darkMode}
                  height={170}
                />
              </div>

              <div className="p-3.5 rounded-xl border border-[#F0F3F6] dark:border-slate-800">
                <div className="text-xs font-bold mb-2">Conversations by source</div>
                <VisualRenderer
                  config={{
                    chartType: 'bar',
                    xField: 'source',
                    yFields: ['count'],
                    palette: 'powerbi',
                    numberFormat: 'integer',
                    showLegend: false
                  }}
                  rows={stats.bySource}
                  columns={[
                    { name: 'source', type: 'VARCHAR' },
                    { name: 'count', type: 'INTEGER' }
                  ]}
                  darkMode={darkMode}
                  height={170}
                />
              </div>
            </div>

            <div>
              <div className="text-xs font-bold mb-2">Recent AI &amp; MCP Audit Log</div>
              <div className="max-h-48 overflow-y-auto rounded-xl border border-[#E8EDF3] dark:border-slate-800">
                <table className="w-full text-[11px] text-left">
                  <thead className="bg-[#F9FBFC] dark:bg-slate-800 sticky top-0">
                    <tr>
                      <th className="px-3 py-2">Source</th>
                      <th className="px-3 py-2">Prompt</th>
                      <th className="px-3 py-2">Provider</th>
                      <th className="px-3 py-2">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0F3F6] dark:divide-slate-800">
                    {stats.recentLogs.map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-1.5 font-semibold text-[#509EE3] uppercase">{l.source}</td>
                        <td className="px-3 py-1.5 max-w-[240px] truncate">{l.prompt}</td>
                        <td className="px-3 py-1.5 text-slate-400">{l.provider}</td>
                        <td className="px-3 py-1.5">{l.latencyMs}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 2: OFFICIAL MCP SERVER & AGENT WORKSPACE API (Screenshot 11)   */}
      {/* ================================================================== */}
      {tab === 'mcp' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-[#22242B] dark:text-white">Official MCP Server</h2>
              <button
                onClick={testMcpEndpoint}
                className="px-3 py-1.5 rounded-lg bg-[#509EE3] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Test Live MCP Endpoint
              </button>
            </div>
            <p className="text-xs text-[#696E7B] dark:text-slate-400">
              Connect Claude Desktop, Cursor, or Antigravity directly to WonderTech BI. Query semantic schemas, run verified DuckDB SQL, and ask WonderBot from your AI client.
            </p>
            <div className="relative">
              <pre className="p-4 rounded-xl bg-slate-950 text-sky-300 font-mono text-[11px] overflow-x-auto">
                {mcpConfigSnippet}
              </pre>
              <button
                onClick={() => copyText('mcp', mcpConfigSnippet)}
                className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-lg bg-slate-800 text-white text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedId === 'mcp' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'mcp' ? 'Copied' : 'Copy'}
              </button>
            </div>
            {mcpTestOutput && (
              <pre className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 text-[10.5px] font-mono max-h-44 overflow-auto">
                {mcpTestOutput}
              </pre>
            )}
          </div>

          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-base font-extrabold text-[#22242B] dark:text-white">Agent Workspace API Keys</h2>
            <p className="text-xs text-[#696E7B] dark:text-slate-400">
              Programmatic access to build custom data agents on top of WonderTech BI.
            </p>
            <form onSubmit={createKey} className="flex gap-2 text-xs">
              <input
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="Agent key label..."
                className="flex-1 px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              />
              <button type="submit" className="px-4 py-2 rounded-xl bg-[#509EE3] text-white font-bold inline-flex items-center gap-1 cursor-pointer">
                <Plus className="w-3.5 h-3.5" /> Generate Key
              </button>
            </form>

            {generatedSecret && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-700 text-xs space-y-1">
                <div className="font-bold text-emerald-700 dark:text-emerald-300">Copy your new Agent API Key now:</div>
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="truncate">{generatedSecret}</span>
                  <button onClick={() => copyText('secret', generatedSecret)} className="px-2 py-1 rounded bg-emerald-600 text-white cursor-pointer">
                    {copiedId === 'secret' ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              {keys.map((k) => (
                <div key={k.id} className="p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-bold">{k.name}</div>
                    <div className="font-mono text-[11px] text-slate-400">{k.keyPrefix}</div>
                  </div>
                  <button
                    onClick={async () => {
                      await apiFetch(`/api/v1/agent-keys/${k.id}`, { method: 'DELETE' });
                      loadAll();
                    }}
                    className="text-slate-400 hover:text-rose-500 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 3: EMBEDDED ANALYTICS SDK & PORTAL PREVIEW (Screenshot 15)     */}
      {/* ================================================================== */}
      {tab === 'embed' && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
            {/* Browser Mockup Top Bar (Screenshot 15) */}
            <div className="px-4 py-2.5 bg-[#F4F6F9] dark:bg-slate-950 border-b border-[#E8EDF3] dark:border-slate-800 flex items-center justify-between text-xs">
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-400" />
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
              </div>
              <div className="px-4 py-1 rounded-md bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 text-[11px] text-slate-500 flex items-center gap-1.5">
                <Lock className="w-3 h-3" /> app.yourclient.com/analytics
              </div>
              <span className="text-[11px] font-semibold text-[#509EE3]">Interactive SDK Preview</span>
            </div>

            <div className="grid lg:grid-cols-12">
              <div className="lg:col-span-8 p-6 bg-[#F9FBFC] dark:bg-slate-950/50 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-base font-extrabold">Client Portal Analytics</h3>
                    <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1">
                      <Lock className="w-3 h-3" /> Row-Scoped Tenant Data
                    </span>
                  </div>
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-[#E8EDF3] dark:border-slate-800">
                    <div className="text-xs font-semibold text-slate-500 mb-2">Active Subscriptions</div>
                    <div className="text-3xl font-extrabold">1,420</div>
                    <div className="text-xs text-emerald-600 font-semibold mt-1">↑ +24.5% vs. previous quarter</div>
                  </div>
                  <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-[#E8EDF3] dark:border-slate-800">
                    <div className="text-xs font-semibold text-slate-500 mb-1">Revenue by Tier</div>
                    <VisualRenderer
                      config={{
                        chartType: 'bar_horizontal',
                        xField: 'tier',
                        yFields: ['revenue'],
                        palette: 'powerbi',
                        numberFormat: 'currency',
                        showLegend: false,
                        showLabels: true
                      }}
                      rows={[
                        { tier: 'Enterprise', revenue: 85400 },
                        { tier: 'Growth', revenue: 62100 },
                        { tier: 'Starter', revenue: 34900 }
                      ]}
                      columns={[
                        { name: 'tier', type: 'VARCHAR' },
                        { name: 'revenue', type: 'DOUBLE' }
                      ]}
                      darkMode={darkMode}
                      height={140}
                    />
                  </div>
                </div>
              </div>

              <div className="lg:col-span-4 p-5 border-t lg:border-t-0 lg:border-l border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col justify-between space-y-4">
                <div className="space-y-3">
                  <div className="text-xs font-bold flex items-center gap-1.5 text-[#509EE3]">
                    <Sparkles className="w-3.5 h-3.5" /> Embedded AI Assistant
                  </div>
                  <div className="ml-auto w-fit px-3 py-1.5 rounded-xl bg-[#F2F4F8] dark:bg-slate-800 text-xs">
                    Which tier is growing fastest?
                  </div>
                  <p className="text-xs text-[#4C5773] dark:text-slate-300 leading-relaxed">
                    <strong>Enterprise</strong> leads with <strong>$85.4K</strong> in recurring revenue, ahead of Growth at $62.1K.
                  </p>
                </div>
                <div className="relative">
                  <pre className="p-3 rounded-xl bg-slate-950 text-amber-200 font-mono text-[10.5px] overflow-x-auto">
                    {reactSdkSnippet}
                  </pre>
                  <button
                    onClick={() => copyText('sdk', reactSdkSnippet)}
                    className="absolute top-2 right-2 px-2 py-1 rounded bg-slate-800 text-white text-[10px] cursor-pointer"
                  >
                    {copiedId === 'sdk' ? 'Copied!' : 'Copy SDK'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
