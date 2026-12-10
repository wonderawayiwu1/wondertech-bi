import React, { useEffect, useState } from 'react';
import {
  Cpu,
  Palette,
  Users,
  Save,
  CheckCircle2,
  Trash2,
  Plus,
  KeyRound,
  Globe,
  Search
} from 'lucide-react';
import type {
  AISettings,
  AIProviderPreset,
  BrandingSettings,
  User,
  UserRole,
  WebSearchSettings,
  WebSearchProviderId,
  WebSearchResponse
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { MarkdownView } from '../components/MarkdownView';

type DualId = 'groq' | 'nvidia';

interface SettingsPageProps {
  branding: BrandingSettings;
  currentUser: User;
  onBrandingUpdated: (next: BrandingSettings) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  branding,
  currentUser,
  onBrandingUpdated
}) => {
  const [tab, setTab] = useState<'ai' | 'search' | 'branding' | 'users'>('ai');
  const [webSearch, setWebSearch] = useState<WebSearchSettings>({
    enabled: true,
    primaryProvider: 'tavily',
    keys: {},
    configured: {}
  });
  const [searchKeyInputs, setSearchKeyInputs] = useState<Record<WebSearchProviderId, string>>({
    tavily: '',
    brave: '',
    exa: '',
    you: ''
  });
  const [testSearchQuery, setTestSearchQuery] = useState('India General Election 2024 final seat tally');
  const [testSearchRes, setTestSearchRes] = useState<WebSearchResponse | null>(null);
  const [testSearchErr, setTestSearchErr] = useState('');
  const [testSearchBusy, setTestSearchBusy] = useState(false);
  const [aiSettings, setAiSettings] = useState<AISettings>({
    provider: 'deterministic',
    baseUrl: '',
    model: 'wondertech-local-heuristics',
    temperature: 0.1
  });
  const [apiKeyInput, setApiKeyInput] = useState('');
  // Groq + NVIDIA each keep their own key/model; one is primary, the other the automatic fallback.
  const [dualKeys, setDualKeys] = useState<Record<DualId, string>>({ groq: '', nvidia: '' });
  const [dualModels, setDualModels] = useState<Record<DualId, string>>({ groq: '', nvidia: '' });
  const [presets, setPresets] = useState<AIProviderPreset[]>([]);
  const [brandForm, setBrandForm] = useState<BrandingSettings>(branding);
  const [users, setUsers] = useState<User[]>([]);
  const [newUser, setNewUser] = useState({ name: '', email: '', password: '', role: 'viewer' as UserRole });
  const [savedMsg, setSavedMsg] = useState('');

  useEffect(() => {
    apiFetch<{ settings: AISettings; presets: AIProviderPreset[] }>('/api/v1/settings/ai')
      .then((res) => {
        setAiSettings(res.settings);
        setPresets(res.presets);
        setDualModels({
          groq: res.settings.profiles?.groq?.model || res.presets.find((p) => p.id === 'groq')?.defaultModel || '',
          nvidia: res.settings.profiles?.nvidia?.model || res.presets.find((p) => p.id === 'nvidia')?.defaultModel || ''
        });
      })
      .catch(() => {});

    apiFetch<WebSearchSettings>('/api/v1/settings/web-search')
      .then((res) => setWebSearch(res))
      .catch(() => {});

    if (currentUser.role === 'admin') {
      apiFetch<User[]>('/api/v1/users').then(setUsers).catch(() => {});
    }
  }, [currentUser.role]);

  useEffect(() => {
    setBrandForm(branding);
  }, [branding]);

  const applyPreset = (p: AIProviderPreset) => {
    setAiSettings((prev) => ({
      ...prev,
      provider: p.id,
      baseUrl: p.baseUrl,
      model: p.defaultModel
    }));
  };

  const isDual = aiSettings.provider === 'groq' || aiSettings.provider === 'nvidia';

  const saveAI = async (e?: React.FormEvent, override?: Partial<AISettings>) => {
    e?.preventDefault();
    const next = { ...aiSettings, ...(override || {}) };
    const nextDual = next.provider === 'groq' || next.provider === 'nvidia';
    const res = await apiFetch<AISettings>('/api/v1/settings/ai', {
      method: 'PUT',
      body: JSON.stringify({
        provider: next.provider,
        temperature: next.temperature,
        fallbackProvider: next.fallbackProvider,
        // Generic fields only for non Groq/NVIDIA providers (those use the two provider cards)
        ...(nextDual
          ? {}
          : { baseUrl: next.baseUrl, model: next.model, apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : '__KEEP__' }),
        profiles: Object.fromEntries(
          (['groq', 'nvidia'] as DualId[]).map((id) => [
            id,
            {
              baseUrl: presets.find((p) => p.id === id)?.baseUrl,
              model: dualModels[id],
              apiKey: dualKeys[id].trim() ? dualKeys[id].trim() : '__KEEP__'
            }
          ])
        )
      })
    });
    setAiSettings(res);
    setApiKeyInput('');
    setDualKeys({ groq: '', nvidia: '' });
    const fb = res.fallbackProvider && res.fallbackProvider !== 'none' ? ` · fallback: ${res.fallbackProvider}` : '';
    setSavedMsg(`Saved AI provider: ${res.provider} (${res.model})${fb}`);
  };

  /** Make one of Groq / NVIDIA the primary; the other automatically becomes the fallback. */
  const setPrimary = (id: DualId) => {
    const other: DualId = id === 'groq' ? 'nvidia' : 'groq';
    const preset = presets.find((p) => p.id === id);
    setAiSettings((prev) => ({ ...prev, provider: id, baseUrl: preset?.baseUrl || prev.baseUrl, model: dualModels[id], fallbackProvider: other }));
  };

  const saveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    const next = await apiFetch<BrandingSettings>('/api/v1/settings/branding', {
      method: 'PUT',
      body: JSON.stringify(brandForm)
    });
    onBrandingUpdated(next);
    setSavedMsg('Saved White-Label Branding settings!');
  };

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/v1/users', { method: 'POST', body: JSON.stringify(newUser) });
    setNewUser({ name: '', email: '', password: '', role: 'viewer' });
    setUsers(await apiFetch<User[]>('/api/v1/users'));
    setSavedMsg('Created user account!');
  };

  const saveWebSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const keysPayload: Partial<Record<WebSearchProviderId, string>> = {};
    for (const id of ['tavily', 'brave', 'exa', 'you'] as WebSearchProviderId[]) {
      keysPayload[id] = searchKeyInputs[id].trim() ? searchKeyInputs[id].trim() : '__KEEP__';
    }
    const res = await apiFetch<WebSearchSettings>('/api/v1/settings/web-search', {
      method: 'PUT',
      body: JSON.stringify({
        enabled: webSearch.enabled,
        primaryProvider: webSearch.primaryProvider,
        keys: keysPayload
      })
    });
    setWebSearch(res);
    setSearchKeyInputs({ tavily: '', brave: '', exa: '', you: '' });
    setSavedMsg(`Saved Web Search settings (Primary: ${res.primaryProvider.toUpperCase()}).`);
  };

  const runTestSearch = async () => {
    setTestSearchBusy(true);
    setTestSearchErr('');
    setTestSearchRes(null);
    try {
      const res = await apiFetch<WebSearchResponse>('/api/v1/search/web', {
        method: 'POST',
        body: JSON.stringify({ query: testSearchQuery, maxResults: 3 })
      });
      setTestSearchRes(res);
    } catch (err) {
      setTestSearchErr(err instanceof Error ? err.message : String(err));
    } finally {
      setTestSearchBusy(false);
    }
  };

  const activePreset = presets.find((p) => p.id === aiSettings.provider);

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight">Studio Settings (All Enterprise Features Free)</h1>
        <p className="text-xs text-slate-400">
          Configure free AI keys (Groq, NVIDIA NIM, OpenRouter, Ollama), customize White-Label branding for your freelance business, and manage RBAC users.
        </p>
      </div>

      <div className="flex gap-2">
        <button
          onClick={() => setTab('ai')}
          className={`px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
            tab === 'ai' ? 'bg-blue-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
          }`}
        >
          <Cpu className="w-4 h-4" /> AI Providers (NVIDIA / Groq)
        </button>
        <button
          onClick={() => setTab('search')}
          className={`px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
            tab === 'search' ? 'bg-blue-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
          }`}
        >
          <Globe className="w-4 h-4" /> Web Search APIs (Tavily / Brave / Exa / You)
        </button>
        <button
          onClick={() => setTab('branding')}
          className={`px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
            tab === 'branding' ? 'bg-blue-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
          }`}
        >
          <Palette className="w-4 h-4" /> White-Label Branding
        </button>
        {currentUser.role === 'admin' && (
          <button
            onClick={() => setTab('users')}
            className={`px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'users' ? 'bg-blue-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300'
            }`}
          >
            <Users className="w-4 h-4" /> Users &amp; RBAC
          </button>
        )}
      </div>

      {savedMsg && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs text-emerald-300 flex items-center justify-between">
          <span className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4" /> {savedMsg}</span>
          <button onClick={() => setSavedMsg('')} className="cursor-pointer">✕</button>
        </div>
      )}

      {tab === 'ai' && (
        <form onSubmit={saveAI} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-6 space-y-5">
          {/* Groq <-> NVIDIA primary / fallback */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase text-slate-400">Primary AI provider (the other one is the automatic fallback)</div>
              <div className="inline-flex rounded-xl border border-slate-300 dark:border-slate-700 overflow-hidden">
                {(['groq', 'nvidia'] as DualId[]).map((id) => (
                  <button
                    type="button"
                    key={id}
                    onClick={() => setPrimary(id)}
                    className={`px-4 py-1.5 text-xs font-bold cursor-pointer ${
                      aiSettings.provider === id ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-950 text-slate-500'
                    }`}
                  >
                    {id === 'groq' ? 'Groq' : 'NVIDIA'}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid md:grid-cols-2 gap-3">
              {(['groq', 'nvidia'] as DualId[]).map((id) => {
                const role =
                  aiSettings.provider === id ? 'Primary' : isDual && aiSettings.fallbackProvider === id ? 'Fallback' : 'Standby';
                const preset = presets.find((p) => p.id === id);
                const hasKey = !!aiSettings.profiles?.[id]?.hasApiKey;
                return (
                  <div
                    key={id}
                    className={`p-4 rounded-xl border space-y-2.5 text-xs ${
                      role === 'Primary' ? 'border-blue-500 bg-blue-500/5' : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-extrabold">{preset?.label || id}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          role === 'Primary' ? 'bg-blue-600 text-white' : role === 'Fallback' ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300' : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                        }`}
                      >
                        {role}
                      </span>
                    </div>
                    <div>
                      <label className="font-bold text-slate-400">Model</label>
                      <input
                        value={dualModels[id]}
                        onChange={(e) => setDualModels((m) => ({ ...m, [id]: e.target.value }))}
                        list={`models-${id}`}
                        className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                      />
                      <datalist id={`models-${id}`}>
                        {(preset?.suggestedModels || []).map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="font-bold text-slate-400 flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-amber-400" /> API key
                        {hasKey && <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500">Key saved</span>}
                      </label>
                      <input
                        type="password"
                        autoComplete="off"
                        value={dualKeys[id]}
                        onChange={(e) => setDualKeys((k) => ({ ...k, [id]: e.target.value }))}
                        placeholder={hasKey ? 'Leave blank to keep the saved key' : id === 'groq' ? 'Paste your Groq key (gsk_...)' : 'Paste your NVIDIA key (nvapi-...)'}
                        className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                      />
                    </div>
                    <div className="text-[10.5px] text-slate-400">{preset?.freeTierNote}</div>
                  </div>
                );
              })}
            </div>
            {isDual && (
              <label className="flex items-center gap-2 text-xs text-slate-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiSettings.fallbackProvider !== 'none'}
                  onChange={(e) =>
                    setAiSettings((prev) => ({
                      ...prev,
                      fallbackProvider: e.target.checked ? (prev.provider === 'groq' ? 'nvidia' : 'groq') : 'none'
                    }))
                  }
                />
                Automatically retry on the other provider when the primary fails (rate limit, daily quota, outage)
              </label>
            )}
          </div>

          <div>
            <div className="text-xs font-bold uppercase text-slate-400 mb-2">Other providers (1-Click Presets)</div>
            <div className="grid sm:grid-cols-2 md:grid-cols-4 gap-2">
              {presets.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  onClick={() => applyPreset(p)}
                  className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                    aiSettings.provider === p.id
                      ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                      : 'bg-slate-100 dark:bg-slate-950 border-slate-200 dark:border-slate-800 hover:border-blue-500/40'
                  }`}
                >
                  <div className="text-xs font-extrabold">{p.id.toUpperCase()}</div>
                  <div className="text-[10.5px] text-slate-400 mt-0.5 line-clamp-2">{p.label}</div>
                </button>
              ))}
            </div>
          </div>

          {activePreset && (
            <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/25 text-xs text-cyan-200">
              {activePreset.freeTierNote}
            </div>
          )}

          {aiSettings.provider !== 'deterministic' && !isDual && (
            <div className="grid md:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="font-bold text-slate-400">API Base URL (OpenAI Compatible)</label>
                <input
                  value={aiSettings.baseUrl}
                  onChange={(e) => setAiSettings({ ...aiSettings, baseUrl: e.target.value })}
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                />
              </div>
              <div>
                <label className="font-bold text-slate-400">Model ID</label>
                <input
                  value={aiSettings.model}
                  onChange={(e) => setAiSettings({ ...aiSettings, model: e.target.value })}
                  list="model-suggestions"
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                />
                <datalist id="model-suggestions">
                  {(activePreset?.suggestedModels || []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
              <div className="md:col-span-2">
                <label className="font-bold text-slate-400 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-amber-400" /> API Key
                  {aiSettings.hasApiKey && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">
                      Key Stored Safely Locally
                    </span>
                  )}
                </label>
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={aiSettings.hasApiKey ? 'Leave blank to keep existing key, or paste a new key...' : 'Paste your Groq / NVIDIA NIM / OpenRouter API key...'}
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4" /> Save AI Provider Settings
          </button>
        </form>
      )}

      {tab === 'search' && (
        <div className="space-y-4">
          <form onSubmit={saveWebSearch} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-6 space-y-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold">Live Web Search Connectors (Automatic Failover)</h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Connect Tavily, Brave Search, Exa, or You.com to let WonderBot enrich analyses with live external context while keeping your DuckDB numbers 100% verified.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={webSearch.enabled}
                  onChange={(e) => setWebSearch((w) => ({ ...w, enabled: e.target.checked }))}
                  className="accent-blue-600 w-4 h-4"
                />
                Enable Live Web Search
              </label>
            </div>

            <div className="grid md:grid-cols-2 gap-3">
              {(
                [
                  { id: 'tavily', name: 'Tavily Search API', placeholder: 'tvly-...', note: 'AI-native search with direct answer synthesis (1,000 free/mo).' },
                  { id: 'brave', name: 'Brave Search API', placeholder: 'BSA...', note: 'Independent privacy-first web index (2,000 free/mo).' },
                  { id: 'exa', name: 'Exa Neural Search', placeholder: 'exa-...', note: 'Semantic neural search for research & benchmarks.' },
                  { id: 'you', name: 'You.com Search API', placeholder: 'ydc-...', note: 'Real-time web snippets & news retrieval.' }
                ] as { id: WebSearchProviderId; name: string; placeholder: string; note: string }[]
              ).map((p) => {
                const isPrimary = webSearch.primaryProvider === p.id;
                const isSaved = Boolean(webSearch.configured?.[p.id]);
                return (
                  <div
                    key={p.id}
                    className={`p-4 rounded-xl border space-y-2.5 ${
                      isPrimary ? 'border-blue-500 bg-blue-500/5' : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold">{p.name}</span>
                      <div className="flex items-center gap-1.5">
                        {isSaved && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 font-bold">
                            Key saved
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setWebSearch((w) => ({ ...w, primaryProvider: p.id }))}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer ${
                            isPrimary ? 'bg-blue-600 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-500'
                          }`}
                        >
                          {isPrimary ? 'Primary' : 'Set Primary'}
                        </button>
                      </div>
                    </div>
                    <input
                      type="password"
                      autoComplete="off"
                      value={searchKeyInputs[p.id]}
                      onChange={(e) => setSearchKeyInputs((prev) => ({ ...prev, [p.id]: e.target.value }))}
                      placeholder={isSaved ? 'Leave blank to keep saved key' : `Paste ${p.name} key (${p.placeholder})`}
                      className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
                    />
                    <div className="text-[10.5px] text-slate-400">{p.note}</div>
                  </div>
                );
              })}
            </div>

            <button
              type="submit"
              className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" /> Save Web Search API Keys
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-5 space-y-3 text-xs">
            <div className="font-extrabold flex items-center gap-1.5">
              <Search className="w-4 h-4 text-blue-500" /> Test Live Web Search Connection
            </div>
            <div className="flex gap-2">
              <input
                value={testSearchQuery}
                onChange={(e) => setTestSearchQuery(e.target.value)}
                placeholder="Enter a test query..."
                className="flex-1 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <button
                type="button"
                disabled={testSearchBusy}
                onClick={runTestSearch}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer disabled:opacity-50"
              >
                {testSearchBusy ? 'Searching...' : 'Test Search'}
              </button>
            </div>
            {testSearchErr && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400">{testSearchErr}</div>
            )}
            {testSearchRes && (
              <div className="space-y-2 pt-1">
                <div className="text-[11px] text-emerald-500 font-bold">
                  Answered via {testSearchRes.providerUsed.toUpperCase()} in {testSearchRes.latencyMs}ms ({testSearchRes.results.length} sources)
                </div>
                {testSearchRes.answer && (
                  <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/20 text-slate-700 dark:text-slate-200">
                    <MarkdownView text={testSearchRes.answer} compact />
                  </div>
                )}
                {testSearchRes.results.map((r, i) => (
                  <a
                    key={i}
                    href={r.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-blue-500"
                  >
                    <div className="font-bold text-blue-500">{r.title}</div>
                    <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">{r.snippet}</div>
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'branding' && (
        <form onSubmit={saveBranding} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-6 space-y-4 text-xs">
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <label className="font-bold text-slate-400">Application / Brand Name</label>
              <input
                value={brandForm.appName}
                onChange={(e) => setBrandForm({ ...brandForm, appName: e.target.value })}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
            </div>
            <div>
              <label className="font-bold text-slate-400">Logo Badge Monogram (2–3 chars)</label>
              <input
                value={brandForm.logoText}
                maxLength={4}
                onChange={(e) => setBrandForm({ ...brandForm, logoText: e.target.value })}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
            </div>
            <div>
              <label className="font-bold text-slate-400">Freelancer / Agency Name (shown on client exports)</label>
              <input
                value={brandForm.freelancerName}
                onChange={(e) => setBrandForm({ ...brandForm, freelancerName: e.target.value })}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
            </div>
            <div>
              <label className="font-bold text-slate-400">Tagline</label>
              <input
                value={brandForm.tagline}
                onChange={(e) => setBrandForm({ ...brandForm, tagline: e.target.value })}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
            </div>
            <div>
              <label className="font-bold text-slate-400">Primary Brand Color</label>
              <input
                type="color"
                value={brandForm.primaryColor}
                onChange={(e) => setBrandForm({ ...brandForm, primaryColor: e.target.value })}
                className="mt-1 h-10 w-24 rounded-lg cursor-pointer"
              />
            </div>
            <div>
              <label className="font-bold text-slate-400">Accent Brand Color</label>
              <input
                type="color"
                value={brandForm.accentColor}
                onChange={(e) => setBrandForm({ ...brandForm, accentColor: e.target.value })}
                className="mt-1 h-10 w-24 rounded-lg cursor-pointer"
              />
            </div>
            <div className="md:col-span-2">
              <label className="font-bold text-slate-400">Client Report Footer Text</label>
              <input
                value={brandForm.footerText}
                onChange={(e) => setBrandForm({ ...brandForm, footerText: e.target.value })}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
            </div>
          </div>
          <button
            type="submit"
            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4" /> Save White-Label Branding
          </button>
        </form>
      )}

      {tab === 'users' && currentUser.role === 'admin' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/75 p-6 space-y-4">
          <h3 className="text-sm font-bold">Team &amp; Client Portal Users ({users.length})</h3>
          <div className="space-y-2">
            {users.map((u) => (
              <div key={u.id} className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
                <div>
                  <div className="font-bold">{u.name} <span className="ml-2 px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-400 uppercase text-[10px]">{u.role}</span></div>
                  <div className="text-slate-400">{u.email}</div>
                </div>
                {u.id !== currentUser.id && (
                  <button
                    onClick={async () => {
                      await apiFetch(`/api/v1/users/${u.id}`, { method: 'DELETE' });
                      setUsers(await apiFetch<User[]>('/api/v1/users'));
                    }}
                    className="text-slate-500 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={createUser} className="pt-4 border-t border-slate-200 dark:border-slate-800 grid sm:grid-cols-4 gap-2 text-xs">
            <input
              value={newUser.name}
              onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
              required
              placeholder="Name"
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-700"
            />
            <input
              type="email"
              value={newUser.email}
              onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
              required
              placeholder="Email"
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-700"
            />
            <input
              type="password"
              value={newUser.password}
              onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
              required
              placeholder="Password"
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-700"
            />
            <select
              value={newUser.role}
              onChange={(e) => setNewUser({ ...newUser, role: e.target.value as UserRole })}
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-700"
            >
              <option value="viewer">Viewer (Client)</option>
              <option value="editor">Editor (Analyst)</option>
              <option value="admin">Admin</option>
            </select>
            <button type="submit" className="sm:col-span-4 py-2 rounded-xl bg-blue-600 text-white font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer">
              <Plus className="w-4 h-4" /> Add User
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
