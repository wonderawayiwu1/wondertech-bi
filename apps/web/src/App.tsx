import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Database,
  GitBranch,
  BarChart3,
  Bot,
  Settings,
  Sun,
  Moon,
  LogOut,
  Plus,
  Upload,
  Menu,
  Search,
  ShieldCheck,
  LayoutGrid,
  ChevronDown,
  BookOpen,
  Calculator,
  Sparkles,
  Terminal,
  Zap,
  FolderKanban
} from 'lucide-react';
import type {
  BrandingSettings,
  User,
  Workspace,
  ChartConfig,
  ChartType,
  SemanticSearchHit,
  QueryResult
} from '@wondertech/shared';
import { apiFetch, getToken, setToken } from './api';
import { ErrorBoundary } from './components/ErrorBoundary';
import { WonderBotSidecar, type CanvasDrivePayload } from './components/WonderBotSidecar';
import { LoginPage } from './pages/LoginPage';
import type { SavedBotVisual } from './pages/WonderBotCanvasPage';

// Pages load on demand: the first paint only downloads the shell, not ECharts/CodeMirror/XLSX for every page.
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const DataSourcesPage = lazy(() => import('./pages/DataSourcesPage').then((m) => ({ default: m.DataSourcesPage })));
const ModelViewPage = lazy(() => import('./pages/ModelViewPage').then((m) => ({ default: m.ModelViewPage })));
const ExploreStudioPage = lazy(() => import('./pages/ExploreStudioPage').then((m) => ({ default: m.ExploreStudioPage })));
const AgentAutopilotPage = lazy(() => import('./pages/AgentAutopilotPage').then((m) => ({ default: m.AgentAutopilotPage })));
const WonderBotCanvasPage = lazy(() => import('./pages/WonderBotCanvasPage').then((m) => ({ default: m.WonderBotCanvasPage })));
const SqlDaxWorkbenchPage = lazy(() => import('./pages/SqlDaxWorkbenchPage').then((m) => ({ default: m.SqlDaxWorkbenchPage })));
const EnterpriseAutomationPage = lazy(() =>
  import('./pages/EnterpriseAutomationPage').then((m) => ({ default: m.EnterpriseAutomationPage }))
);
const GovernanceAndEmbedPage = lazy(() =>
  import('./pages/GovernanceAndEmbedPage').then((m) => ({ default: m.GovernanceAndEmbedPage }))
);
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const PublicSharePage = lazy(() => import('./pages/PublicSharePage').then((m) => ({ default: m.PublicSharePage })));
const ProjectsHubPage = lazy(() => import('./pages/ProjectsHubPage').then((m) => ({ default: m.ProjectsHubPage })));

function PageLoading() {
  return (
    <div role="status" aria-live="polite" className="flex items-center justify-center gap-2 p-12 text-sm text-slate-500 dark:text-slate-400">
      <span className="inline-block w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" aria-hidden="true" />
      Loading…
    </div>
  );
}

type NavTab =
  | 'projects'
  | 'explore'
  | 'dashboards'
  | 'autopilot'
  | 'bot_canvas'
  | 'workbench'
  | 'automation'
  | 'data'
  | 'model'
  | 'governance'
  | 'settings';

const DEFAULT_BRANDING: BrandingSettings = {
  appName: 'WonderTech BI',
  tagline: 'Explore your data with AI & Interactive Analytics',
  logoText: 'WT',
  primaryColor: '#509EE3',
  accentColor: '#88BF4D',
  defaultTheme: 'light',
  freelancerName: 'WonderTech Analytics',
  footerText: 'Delivered with WonderTech BI'
};

export function App() {
  const shareMatch = window.location.pathname.match(/^\/share\/([a-zA-Z0-9_-]+)/);
  if (shareMatch) {
    return (
      <Suspense fallback={<PageLoading />}>
        <PublicSharePage token={shareMatch[1]} />
      </Suspense>
    );
  }

  const [branding, setBranding] = useState<BrandingSettings>(DEFAULT_BRANDING);
  const [darkMode, setDarkMode] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(
    () => localStorage.getItem('wtbi_active_ws') || ''
  );
  const [nav, setNav] = useState<NavTab>(() => {
    const saved = localStorage.getItem('wtbi_active_nav');
    if (!saved || saved === 'ask') return 'dashboards';
    return saved as NavTab;
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidecarOpen, setSidecarOpen] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) return false;
    return localStorage.getItem('wtbi_sidecar_open') !== 'false';
  });
  const [newMenuOpen, setNewMenuOpen] = useState(false);

  // Persistent WonderBot Chat Visuals (shown on dedicated WonderBot Canvas without interrupting Autopilot/Dashboards!)
  const [botVisuals, setBotVisuals] = useState<SavedBotVisual[]>([]);

  // Live Canvas Driving state (for Explore Studio)
  const [drivenPayload, setDrivenPayload] = useState<CanvasDrivePayload | null>(null);
  const [activeCanvasSql, setActiveCanvasSql] = useState<string>('');
  const [activeCanvasCfg, setActiveCanvasCfg] = useState<ChartConfig | undefined>(undefined);

  // Semantic Search state (Screenshots 9 & 10)
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SemanticSearchHit[]>([]);
  const [searchFocused, setSearchFocused] = useState(false);

  const [jumpDashboardId, setJumpDashboardId] = useState<string | undefined>(undefined);
  const [autopilotBrief, setAutopilotBrief] = useState<string | undefined>(undefined);
  const [newWsOpen, setNewWsOpen] = useState(false);
  const [newWsForm, setNewWsForm] = useState({ name: '', clientName: '', industry: 'Retail & E-Commerce' });

  useEffect(() => {
    apiFetch<BrandingSettings>('/api/v1/branding')
      .then((b) => {
        setBranding(b);
        setDarkMode(b.defaultTheme === 'dark');
        document.title = `${b.appName} — ${b.tagline}`;
      })
      .catch(() => {});

    if (getToken()) {
      apiFetch<{ user: User }>('/api/v1/auth/me')
        .then((res) => setUser(res.user))
        .catch(() => setToken(null))
        .finally(() => setCheckingAuth(false));
    } else {
      setCheckingAuth(false);
    }
  }, []);

  const loadWorkspaces = async (selectId?: string) => {
    const list = await apiFetch<Workspace[]>('/api/v1/workspaces');
    setWorkspaces(list);
    const savedWs = localStorage.getItem('wtbi_active_ws') || '';
    if (selectId) setActiveWorkspaceId(selectId);
    else if (activeWorkspaceId && list.some((w) => w.id === activeWorkspaceId)) {
      // keep current
    } else if (savedWs && list.some((w) => w.id === savedWs)) {
      setActiveWorkspaceId(savedWs);
    } else if (list.length > 0) {
      setActiveWorkspaceId(list[0].id);
    }
  };

  useEffect(() => {
    if (activeWorkspaceId) localStorage.setItem('wtbi_active_ws', activeWorkspaceId);
  }, [activeWorkspaceId]);

  useEffect(() => {
    localStorage.setItem('wtbi_active_nav', nav);
  }, [nav]);

  useEffect(() => {
    localStorage.setItem('wtbi_sidecar_open', String(sidecarOpen));
  }, [sidecarOpen]);

  // Restore saved WonderBot Canvas visuals per workspace across refreshes
  useEffect(() => {
    if (!activeWorkspaceId) return;
    try {
      const saved = localStorage.getItem(`wtbi_bot_visuals_${activeWorkspaceId}`);
      const parsed: SavedBotVisual[] = saved ? JSON.parse(saved) : [];
      setBotVisuals(parsed);
      if (parsed[0]) {
        setActiveCanvasSql(parsed[0].sql);
        setActiveCanvasCfg(parsed[0].chartConfig);
      }
    } catch {
      setBotVisuals([]);
    }
  }, [activeWorkspaceId]);

  const persistBotVisuals = (wsId: string, next: SavedBotVisual[]) => {
    setBotVisuals(next);
    try {
      const compact = next.slice(0, 25).map((v) => ({
        ...v,
        result: { ...v.result, rows: v.result.rows.slice(0, 500) }
      }));
      localStorage.setItem(`wtbi_bot_visuals_${wsId}`, JSON.stringify(compact));
    } catch {
      // ignore storage quota
    }
  };

  useEffect(() => {
    if (user) {
      loadWorkspaces().catch(() => {});
    }
  }, [user]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Live AI Semantic Search debounce
  useEffect(() => {
    if (!activeWorkspaceId || !searchQuery.trim()) {
      setSearchHits([]);
      return;
    }
    const timer = setTimeout(() => {
      apiFetch<SemanticSearchHit[]>(
        `/api/v1/workspaces/${activeWorkspaceId}/search?q=${encodeURIComponent(searchQuery.trim())}`
      )
        .then(setSearchHits)
        .catch(() => setSearchHits([]));
    }, 180);
    return () => clearTimeout(timer);
  }, [activeWorkspaceId, searchQuery]);

  const handleSelectSearchHit = async (hit: SemanticSearchHit) => {
    setSearchFocused(false);
    setSearchQuery('');
    if (hit.kind === 'dashboard') {
      setJumpDashboardId(hit.id);
      setNav('dashboards');
    } else if (hit.kind === 'question' && hit.sql && hit.chartConfig) {
      const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${activeWorkspaceId}/query/sql`, {
        method: 'POST',
        body: JSON.stringify({ sql: hit.sql })
      });
      setDrivenPayload({
        title: hit.title,
        sql: hit.sql,
        result: res,
        chartConfig: hit.chartConfig
      });
      setNav('explore');
    } else if (hit.kind === 'table') {
      const sql = `SELECT * FROM "${hit.id.replace(/"/g, '""')}" LIMIT 100`;
      const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${activeWorkspaceId}/query/sql`, {
        method: 'POST',
        body: JSON.stringify({ sql })
      });
      setDrivenPayload({
        title: hit.title,
        sql,
        result: res,
        chartConfig: {
          chartType: 'table',
          title: hit.title,
          yFields: [],
          palette: 'powerbi',
          numberFormat: 'number'
        }
      });
      setNav('explore');
    } else {
      setNav('model');
    }
  };

  const createWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await apiFetch<Workspace>('/api/v1/workspaces', {
      method: 'POST',
      body: JSON.stringify(newWsForm)
    });
    setNewWsOpen(false);
    setNewWsForm({ name: '', clientName: '', industry: 'Retail & E-Commerce' });
    setDrivenPayload(null);
    await loadWorkspaces(created.id);
    setNav('data');
  };

  const importProjectArchive = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const parsed = JSON.parse(text);
    const res = await apiFetch<{ workspaceId: string }>('/api/v1/workspaces/import/project', {
      method: 'POST',
      body: JSON.stringify(parsed)
    });
    setDrivenPayload(null);
    await loadWorkspaces(res.workspaceId);
    setNav('dashboards');
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[#F9FBFC] dark:bg-slate-950 text-slate-500 flex items-center justify-center text-xs font-semibold">
        Loading WonderTech BI...
      </div>
    );
  }

  if (!user) {
    return <LoginPage branding={branding} onAuthenticated={setUser} />;
  }

  const navItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: string }[] = [
    {
      id: 'projects',
      label: 'My Projects',
      icon: <FolderKanban className="w-4 h-4" />,
      badge: workspaces.length > 0 ? String(workspaces.length) : undefined
    },
    { id: 'explore', label: 'Explore & Datasets', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'dashboards', label: 'Dashboards & Deliver', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'autopilot', label: 'AI Autopilot', icon: <Bot className="w-4 h-4" />, badge: '5-Stage' },
    {
      id: 'bot_canvas',
      label: 'WonderBot Canvas',
      icon: <Sparkles className="w-4 h-4" />,
      badge: botVisuals.length > 0 ? String(botVisuals.length) : undefined
    },
    { id: 'workbench', label: 'SQL & DAX Studio', icon: <Terminal className="w-4 h-4" />, badge: 'SQL/DAX' },
    { id: 'automation', label: 'AI Visuals & Alerts', icon: <Zap className="w-4 h-4" />, badge: 'RLS' },
    { id: 'data', label: 'Data Hub & Upload', icon: <Database className="w-4 h-4" /> },
    { id: 'model', label: 'Data Studio (Model)', icon: <GitBranch className="w-4 h-4" /> },
    { id: 'governance', label: 'AI Governance & MCP', icon: <ShieldCheck className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings & Branding', icon: <Settings className="w-4 h-4" /> }
  ];

  return (
    <div className="h-screen flex flex-col bg-[#F9FBFC] dark:bg-slate-950 text-[#22242B] dark:text-slate-100 overflow-hidden">
      {/* ==================================================================== */}
      {/* EXACT METABASE TOP HEADER BAR (Screenshots 1, 2, 3, 9, 10)           */}
      {/* ==================================================================== */}
      <header className="h-14 shrink-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200/80 dark:border-slate-800 px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-3 z-30 no-print">
        {/* Left: Hamburger + Dotted/WT Logo + Workspace Switcher */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            title="Toggle navigation sidebar"
            className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>

          {/* Signature Dotted Grid + Brand Mark */}
          <button
            onClick={() => setNav('explore')}
            className="flex items-center gap-2 cursor-pointer shrink-0"
          >
            <div className="grid grid-cols-3 gap-[2.5px] p-1">
              {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((dot) => (
                <span
                  key={dot}
                  className="w-1.5 h-1.5 rounded-full"
                  style={{
                    backgroundColor: [0, 2, 4, 6, 8, 3, 5].includes(dot) ? branding.primaryColor : '#CBD5E1'
                  }}
                />
              ))}
            </div>
            <span className="font-display text-sm font-extrabold tracking-tight hidden sm:inline text-slate-900 dark:text-white">
              {branding.appName}
            </span>
          </button>

          <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">|</span>

          {/* Workspace Selector Pill */}
          <div className="relative flex items-center min-w-0">
            <select
              value={activeWorkspaceId}
              onChange={(e) => {
                setActiveWorkspaceId(e.target.value);
                setDrivenPayload(null);
                setJumpDashboardId(undefined);
              }}
              className="appearance-none pl-2 pr-6 py-1 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 bg-transparent focus:outline-none cursor-pointer max-w-[130px] sm:max-w-[200px] truncate"
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                  {w.name}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none -ml-5 shrink-0" />
          </div>
        </div>

        {/* Right: AI Semantic Search + [+ New] + [WonderBot Toggle] + Theme + Apps */}
        <div className="flex items-center gap-2.5">
          {/* AI-Powered Semantic Search (Screenshots 9 & 10) */}
          <div className="relative hidden md:block w-64 lg:w-80">
            <Search className="w-3.5 h-3.5 text-[#949AAB] absolute left-3 top-2.5" />
            <input
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 200)}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by meaning (e.g. earnings)..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#F4F6F9] dark:bg-slate-800/90 border border-transparent focus:bg-white dark:focus:bg-slate-950 focus:border-[#509EE3] text-xs text-[#22242B] dark:text-slate-100 placeholder-[#949AAB] focus:outline-none transition"
            />
            {searchFocused && searchHits.length > 0 && (
              <div className="absolute left-0 right-0 top-10 rounded-2xl border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-2 z-50 max-h-80 overflow-y-auto space-y-1">
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#509EE3]">
                  AI Semantic Search Results
                </div>
                {searchHits.map((hit) => (
                  <button
                    key={`${hit.kind}_${hit.id}`}
                    onMouseDown={() => handleSelectSearchHit(hit)}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#EEF6FC] dark:hover:bg-slate-800 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#22242B] dark:text-white truncate">{hit.title}</div>
                      <div className="text-[10.5px] text-[#696E7B] dark:text-slate-400 truncate">{hit.subtitle}</div>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 uppercase shrink-0">
                      {hit.kind === 'measure' && <Calculator className="w-3 h-3 inline mr-0.5 text-[#88BF4D]" />}
                      {hit.kind === 'glossary' && <BookOpen className="w-3 h-3 inline mr-0.5 text-purple-500" />}
                      {hit.kind}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Metabase Blue [+ New] Button & Menu */}
          <div className="relative">
            <button
              onClick={() => setNewMenuOpen(!newMenuOpen)}
              className="px-3.5 py-1.5 rounded-lg bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1 shadow-2xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> New
            </button>
            {newMenuOpen && (
              <div
                onMouseLeave={() => setNewMenuOpen(false)}
                className="absolute right-0 top-10 w-52 rounded-xl border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1.5 z-50 text-xs"
              >
                <button
                  onClick={() => {
                    setNewMenuOpen(false);
                    setDrivenPayload(null);
                    setNav('explore');
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <BarChart3 className="w-3.5 h-3.5 text-[#509EE3]" /> Question / SQL Query
                </button>
                <button
                  onClick={() => {
                    setNewMenuOpen(false);
                    setNav('dashboards');
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <LayoutDashboard className="w-3.5 h-3.5 text-[#88BF4D]" /> Dashboard
                </button>
                <button
                  onClick={() => {
                    setNewMenuOpen(false);
                    setNav('data');
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-purple-500" /> Upload CSV / Excel Files
                </button>
                <button
                  onClick={() => {
                    setNewMenuOpen(false);
                    setNav('autopilot');
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <Bot className="w-3.5 h-3.5 text-[#509EE3]" /> 5-Stage AI Autopilot
                </button>
                <div className="my-1 border-t border-[#F0F3F6] dark:border-slate-800" />
                <button
                  onClick={() => {
                    setNewMenuOpen(false);
                    setNewWsOpen(true);
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-slate-500" /> New Client Workspace
                </button>
              </div>
            )}
          </div>

          {/* Docked WonderBot AI Sidecar Toggle (Exact Screenshot 1-3 [☺] Button!) */}
          <button
            onClick={() => setSidecarOpen(!sidecarOpen)}
            title="Toggle WonderBot AI Assistant"
            className={`p-2 rounded-lg border transition cursor-pointer ${
              sidecarOpen
                ? 'border-[#509EE3] bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                : 'border-[#E2E8F0] dark:border-slate-700 text-[#696E7B] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Bot className="w-4 h-4" />
          </button>

          {/* Governance / Apps Grid Shortcut */}
          <button
            onClick={() => setNav(nav === 'governance' ? 'explore' : 'governance')}
            title="AI Governance, MCP & Embedded SDK"
            className={`hidden sm:inline-flex p-2 rounded-lg border transition cursor-pointer ${
              nav === 'governance'
                ? 'border-[#509EE3] bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                : 'border-[#E2E8F0] dark:border-slate-700 text-[#696E7B] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <LayoutGrid className="w-4 h-4" />
          </button>

          {/* Light / Dark Toggle */}
          <button
            onClick={() => setDarkMode(!darkMode)}
            title="Switch Light / Dark mode"
            className="p-2 rounded-lg border border-[#E2E8F0] dark:border-slate-700 text-[#696E7B] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* ==================================================================== */}
      {/* BODY: RESPONSIVE MOBILE-FIRST DRAWER + MAIN CANVAS + OVERLAY WONDERBOT */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Mobile Backdrop for Left Sidebar */}
        {sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-xs lg:hidden no-print"
          />
        )}

        {/* Left Navigation Drawer (Slide-over on mobile/tablet, docked on lg+) */}
        {sidebarOpen && (
          <aside className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] lg:static lg:z-auto lg:w-60 shrink-0 border-r border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl lg:shadow-none flex flex-col justify-between p-3.5 overflow-y-auto no-print">
            <div className="space-y-4">
              <div className="px-2 pt-1 flex items-center justify-between">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">Navigation</span>
                <label className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer inline-flex items-center gap-1">
                  <Upload className="w-3 h-3" /> Import .wtbi
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => importProjectArchive(e.target.files?.[0])}
                  />
                </label>
              </div>

              <nav className="space-y-1">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => {
                      setNav(item.id);
                      if (window.innerWidth < 1024) setSidebarOpen(false);
                    }}
                    className={`w-full px-3 py-2.5 lg:py-2 rounded-xl text-[13px] lg:text-xs font-semibold flex items-center justify-between transition cursor-pointer ${
                      nav === item.id
                        ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      {item.icon}
                      {item.label}
                    </span>
                    {item.badge && (
                      <span className="text-[9.5px] px-1.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-bold">
                        {item.badge}
                      </span>
                    )}
                  </button>
                ))}
              </nav>
            </div>

            <div className="pt-3 border-t border-[#F0F3F6] dark:border-slate-800 flex items-center justify-between px-2">
              <div className="min-w-0">
                <div className="text-xs font-bold truncate">{user.name}</div>
                <div className="text-[10px] text-[#8D93A5] uppercase">{user.role}</div>
              </div>
              <button
                onClick={() => {
                  setToken(null);
                  setUser(null);
                }}
                title="Sign out"
                className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-400 hover:text-rose-500 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </aside>
        )}

        {/* Quick Icon Rail When Full Sidebar Is Collapsed */}
        {!sidebarOpen && (
          <aside className="hidden sm:flex w-13 shrink-0 border-r border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 flex-col items-center py-3 gap-1.5 no-print">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setNav(item.id)}
                title={item.label}
                className={`p-2.5 rounded-xl transition cursor-pointer ${
                  nav === item.id
                    ? 'bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                    : 'text-[#696E7B] dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {item.icon}
              </button>
            ))}
          </aside>
        )}

        {/* Center Main Workspace Canvas */}
        <main className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-3 sm:p-5 lg:p-6 pb-20 sm:pb-6">
          <ErrorBoundary resetKey={`${activeWorkspaceId}_${nav}`}>
            <Suspense fallback={<PageLoading />}>
            {nav === 'projects' ? (
              <ProjectsHubPage
                workspaces={workspaces}
                activeWorkspaceId={activeWorkspaceId}
                currentUser={user}
                onSelectProject={(wsId, targetTab) => {
                  setActiveWorkspaceId(wsId);
                  setDrivenPayload(null);
                  setJumpDashboardId(undefined);
                  setNav(targetTab);
                }}
                onProjectCreated={(wsId) => {
                  setActiveWorkspaceId(wsId);
                  setDrivenPayload(null);
                  setJumpDashboardId(undefined);
                  setNav('data');
                }}
                onRefreshWorkspaces={async () => {
                  await loadWorkspaces();
                }}
              />
            ) : activeWorkspaceId ? (
              <>
                {nav === 'explore' && (
                  <ExploreStudioPage
                    workspaceId={activeWorkspaceId}
                    darkMode={darkMode}
                    drivenPayload={drivenPayload}
                    onActiveQueryChange={(sql, cfg) => {
                      setActiveCanvasSql(sql);
                      setActiveCanvasCfg(cfg);
                    }}
                  />
                )}
                {nav === 'dashboards' && (
                  <DashboardPage
                    workspaceId={activeWorkspaceId}
                    darkMode={darkMode}
                    initialDashboardId={jumpDashboardId}
                    onNavigate={(target) => setNav(target)}
                  />
                )}
                {nav === 'autopilot' && (
                  <AgentAutopilotPage
                    workspaceId={activeWorkspaceId}
                    darkMode={darkMode}
                    initialBrief={autopilotBrief}
                    onOpenDashboard={(dashId) => {
                      setJumpDashboardId(dashId);
                      setNav('dashboards');
                    }}
                  />
                )}
                {nav === 'bot_canvas' && (
                  <WonderBotCanvasPage
                    workspaceId={activeWorkspaceId}
                    darkMode={darkMode}
                    visuals={botVisuals}
                    onUpdateChartType={(id, nextType: ChartType) => {
                      const next = botVisuals.map((v) =>
                        v.id === id ? { ...v, chartConfig: { ...v.chartConfig, chartType: nextType } } : v
                      );
                      persistBotVisuals(activeWorkspaceId, next);
                    }}
                    onRemoveVisual={(id) => {
                      persistBotVisuals(
                        activeWorkspaceId,
                        botVisuals.filter((v) => v.id !== id)
                      );
                    }}
                    onClearAll={() => persistBotVisuals(activeWorkspaceId, [])}
                    onNavigate={(target) => setNav(target)}
                  />
                )}
                {nav === 'workbench' && (
                  <SqlDaxWorkbenchPage workspaceId={activeWorkspaceId} darkMode={darkMode} />
                )}
                {nav === 'automation' && (
                  <EnterpriseAutomationPage workspaceId={activeWorkspaceId} darkMode={darkMode} />
                )}
                {nav === 'data' && <DataSourcesPage workspaceId={activeWorkspaceId} />}
                {nav === 'model' && <ModelViewPage workspaceId={activeWorkspaceId} />}
                {nav === 'governance' && (
                  <GovernanceAndEmbedPage workspaceId={activeWorkspaceId} darkMode={darkMode} />
                )}
                {nav === 'settings' && (
                  <SettingsPage
                    branding={branding}
                    currentUser={user}
                    onBrandingUpdated={(b) => {
                      setBranding(b);
                      document.title = `${b.appName} — ${b.tagline}`;
                    }}
                  />
                )}
              </>
            ) : (
              <div className="p-12 text-center text-sm text-slate-400">
                Click <strong>+ New → New Client Workspace</strong> to begin.
              </div>
            )}
            </Suspense>
          </ErrorBoundary>
        </main>

        {/* Mobile Backdrop for Right WonderBot Sidecar */}
        {sidecarOpen && activeWorkspaceId && (
          <div
            onClick={() => setSidecarOpen(false)}
            className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-xs lg:hidden no-print"
          />
        )}

        {/* Right Docked WonderBot AI Sidecar (Overlay drawer on < lg, docked on lg+) */}
        {sidecarOpen && activeWorkspaceId && (
          <WonderBotSidecar
            workspaceId={activeWorkspaceId}
            currentSql={activeCanvasSql}
            currentChartConfig={activeCanvasCfg}
            onClose={() => setSidecarOpen(false)}
            onDriveCanvas={(payload) => {
              setActiveCanvasSql(payload.sql);
              setActiveCanvasCfg(payload.chartConfig);
              const entry: SavedBotVisual = {
                id: `bv_${Date.now()}`,
                title: payload.title,
                sql: payload.sql,
                result: payload.result,
                chartConfig: payload.chartConfig,
                insight: payload.insight,
                thinkingSteps: payload.thinkingSteps,
                wonderPrepAudit: payload.wonderPrepAudit,
                wonderPrepEnrichments: payload.wonderPrepEnrichments,
                createdAt: new Date().toISOString()
              };
              persistBotVisuals(activeWorkspaceId, [entry, ...botVisuals]);
              // Route WonderBot chat visuals to their dedicated persistent page without touching Autopilot or Dashboards!
              setNav('bot_canvas');
            }}
            onLaunchBriefAutopilot={(briefText) => {
              setAutopilotBrief(briefText);
              setNav('autopilot');
            }}
          />
        )}
      </div>

      {/* New Client Workspace Modal (Adaptive Light & Dark) */}
      {newWsOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={createWorkspace}
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 shadow-2xl p-6 space-y-4 text-xs"
          >
            <h3 className="text-base font-extrabold text-[#22242B] dark:text-white">New Client Workspace</h3>
            <p className="text-[#696E7B] dark:text-slate-400">
              Each client gets an isolated DuckDB OLAP database (10+ merged files &amp; 10M+ rows).
            </p>
            <div>
              <label className="font-bold text-[#4C5773] dark:text-slate-300">Workspace / Dataset Name</label>
              <input
                required
                value={newWsForm.name}
                onChange={(e) => setNewWsForm({ ...newWsForm, name: e.target.value })}
                placeholder="e.g., b2b-saas-dataset"
                className="mt-1 w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-sm text-[#22242B] dark:text-white"
              />
            </div>
            <div>
              <label className="font-bold text-[#4C5773] dark:text-slate-300">Client Name</label>
              <input
                required
                value={newWsForm.clientName}
                onChange={(e) => setNewWsForm({ ...newWsForm, clientName: e.target.value })}
                placeholder="e.g., Acme SaaS Corp"
                className="mt-1 w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-sm text-[#22242B] dark:text-white"
              />
            </div>
            <div>
              <label className="font-bold text-[#4C5773] dark:text-slate-300">Industry</label>
              <input
                value={newWsForm.industry}
                onChange={(e) => setNewWsForm({ ...newWsForm, industry: e.target.value })}
                className="mt-1 w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-sm text-[#22242B] dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNewWsOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white font-bold cursor-pointer"
              >
                Create Workspace
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Sleek Mobile Bottom Quick-Navigation Bar (< sm phones) */}
      <nav className="sm:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200/85 dark:border-slate-800 px-2 py-1.5 flex items-center justify-around no-print">
        {(
          [
            { id: 'dashboards' as NavTab, label: 'Reports', icon: <LayoutDashboard className="w-4 h-4" /> },
            { id: 'explore' as NavTab, label: 'Explore', icon: <BarChart3 className="w-4 h-4" /> },
            { id: 'autopilot' as NavTab, label: 'Autopilot', icon: <Sparkles className="w-4 h-4" /> },
            { id: 'data' as NavTab, label: 'Data', icon: <Database className="w-4 h-4" /> }
          ]
        ).map((m) => (
          <button
            key={m.id}
            onClick={() => setNav(m.id)}
            className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl text-[10.5px] font-semibold transition cursor-pointer ${
              nav === m.id
                ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-500/15'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {m.icon}
            <span>{m.label}</span>
          </button>
        ))}
        <button
          onClick={() => setSidecarOpen((v) => !v)}
          className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl text-[10.5px] font-semibold transition cursor-pointer ${
            sidecarOpen
              ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-500/15'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Bot className="w-4 h-4" />
          <span>AI Chat</span>
        </button>
      </nav>
    </div>
  );
}

export default App;
