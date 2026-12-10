import React, { useMemo, useState } from 'react';
import {
  FolderKanban,
  Plus,
  Search,
  Database,
  LayoutDashboard,
  MessageSquare,
  FileText,
  ArrowRight,
  Trash2,
  Sparkles,
  Briefcase,
  CheckCircle2
} from 'lucide-react';
import type { Workspace, User } from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalConfirm, swalToast } from '../lib/swal';
import { stripMarkdown } from '../lib/text';

interface ProjectsHubPageProps {
  workspaces: Workspace[];
  activeWorkspaceId: string;
  currentUser: User;
  onSelectProject: (workspaceId: string, targetTab: 'dashboards' | 'data' | 'autopilot') => void;
  onProjectCreated: (workspaceId: string) => void;
  onRefreshWorkspaces: () => Promise<void>;
}

const PROJECT_THEMES = [
  { icon: 'text-indigo-600 dark:text-indigo-400', glow: 'bg-indigo-400/15', pill: 'bg-indigo-50 text-indigo-700 border-indigo-200/70 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30', border: 'hover:border-indigo-300/90' },
  { icon: 'text-emerald-600 dark:text-emerald-400', glow: 'bg-emerald-400/15', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30', border: 'hover:border-emerald-300/90' },
  { icon: 'text-sky-600 dark:text-sky-400', glow: 'bg-sky-400/15', pill: 'bg-sky-50 text-sky-700 border-sky-200/70 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30', border: 'hover:border-sky-300/90' },
  { icon: 'text-violet-600 dark:text-violet-400', glow: 'bg-violet-400/15', pill: 'bg-violet-50 text-violet-700 border-violet-200/70 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30', border: 'hover:border-violet-300/90' },
  { icon: 'text-amber-500 dark:text-amber-400', glow: 'bg-amber-400/15', pill: 'bg-amber-50 text-amber-700 border-amber-200/70 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30', border: 'hover:border-amber-300/90' }
];

export const ProjectsHubPage: React.FC<ProjectsHubPageProps> = ({
  workspaces,
  activeWorkspaceId,
  currentUser,
  onSelectProject,
  onProjectCreated,
  onRefreshWorkspaces
}) => {
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    name: '',
    clientName: '',
    industry: 'Finance & Banking',
    problemStatement: ''
  });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return workspaces;
    return workspaces.filter((w) =>
      [w.name, w.clientName, w.industry, w.problemStatement, w.description].some((s) =>
        (s || '').toLowerCase().includes(q)
      )
    );
  }, [workspaces, query]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setCreating(true);
    try {
      const created = await apiFetch<Workspace>('/api/v1/workspaces', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name.trim(),
          clientName: form.clientName.trim() || currentUser.name,
          industry: form.industry.trim() || 'General',
          problemStatement: form.problemStatement.trim(),
          description: form.problemStatement.trim()
        })
      });
      setCreateOpen(false);
      setForm({ name: '', clientName: '', industry: 'Finance & Banking', problemStatement: '' });
      await onRefreshWorkspaces();
      swalToast(`Created fresh project "${created.name}" — ready to upload data!`, 'success');
      onProjectCreated(created.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to create project', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (ws: Workspace) => {
    const ok = await swalConfirm(
      `Delete Project "${ws.name}"?`,
      'All dashboards, saved chats, models, and Senior Analyst reports in this project will be removed.',
      { confirmText: 'Delete Project', danger: true }
    );
    if (!ok) return;
    await apiFetch(`/api/v1/workspaces/${ws.id}`, { method: 'DELETE' });
    await onRefreshWorkspaces();
    swalToast(`Deleted project "${ws.name}"`, 'info');
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Light Executive Projects Hub Hero */}
      <div className="wt-fade-up wt-card-sheen relative overflow-hidden rounded-2xl bg-gradient-to-br from-white via-slate-50/75 to-indigo-50/60 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/60 border border-slate-200/85 dark:border-slate-800 p-5 sm:p-7 flex flex-col md:flex-row md:items-center justify-between gap-5 shadow-2xs">
        <div className="pointer-events-none absolute -left-10 -top-10 w-44 h-44 rounded-full bg-indigo-400/15 blur-3xl" />
        <div className="relative z-10 flex items-start gap-4">
          <div className="wt-icon-float shrink-0 mt-1 hidden sm:block">
            <FolderKanban className="w-10 h-10 stroke-[1.75] text-indigo-600 dark:text-indigo-400 drop-shadow-[0_6px_14px_rgba(79,70,229,0.28)]" />
          </div>
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/70 dark:border-indigo-500/30 text-[10.5px] font-bold uppercase tracking-widest text-indigo-700 dark:text-indigo-300 mb-2">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
              <span>Account Workspace Vault · {currentUser.name}</span>
            </div>
            <h1 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              My Saved Projects &amp; Client Sessions
            </h1>
            <p className="text-[13px] text-slate-600 dark:text-slate-300 mt-1 max-w-2xl leading-relaxed">
              Every project preserves its isolated DuckDB data, problem statement, dashboards, visuals, WonderBot chats, and Senior Analyst Reports. Re-open any session anytime or start a fresh empty project.
            </p>
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-xs font-bold inline-flex items-center justify-center gap-2 shadow-sm shadow-indigo-500/25 hover:shadow-md hover:-translate-y-0.5 transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Start New Fresh Project
          </button>
        </div>
      </div>

      {/* Search & Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects by name, client, industry, or brief..."
            className="w-full pl-10 pr-4 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-400 shadow-2xs"
          />
        </div>
        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
          Showing {filtered.length} of {workspaces.length} saved project{workspaces.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Saved Projects Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {filtered.map((ws, idx) => {
          const theme = PROJECT_THEMES[idx % PROJECT_THEMES.length];
          const isActive = ws.id === activeWorkspaceId;
          const hasData = (ws.tableCount || 0) > 0;
          const hasDash = (ws.dashboardCount || 0) > 0;

          return (
            <div
              key={ws.id}
              style={{ animationDelay: `${idx * 55}ms` }}
              className={`wt-fade-up group relative overflow-hidden rounded-2xl border bg-white dark:bg-slate-900/95 p-5 flex flex-col justify-between shadow-2xs hover:shadow-xl hover:-translate-y-1 transition-all duration-300 ${
                isActive
                  ? 'border-indigo-400/90 ring-2 ring-indigo-500/15'
                  : `border-slate-200/85 dark:border-slate-800 ${theme.border}`
              }`}
            >
              <div className={`pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full ${theme.glow} blur-2xl opacity-75`} />

              <div className="relative z-10 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Briefcase className={`w-6 h-6 stroke-[1.85] shrink-0 ${theme.icon} transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6`} />
                    <div className="min-w-0">
                      <h3 className="font-display text-[15.5px] font-bold text-slate-900 dark:text-white truncate">
                        {ws.name}
                      </h3>
                      <div className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                        {ws.clientName} · {ws.industry || 'General'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isActive && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold border border-emerald-200/70">
                        <CheckCircle2 className="w-3 h-3" /> Active
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDelete(ws)}
                      title="Delete project"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Saved Problem Statement / Brief */}
                <p className="text-[12.5px] text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-3 min-h-[3.2rem]">
                  {stripMarkdown(ws.problemStatement || ws.description || '') || 'Fresh client project — upload files or connect a live database to begin analysis.'}
                </p>

                {/* Live Saved Assets Pill Strip */}
                <div className="grid grid-cols-4 gap-1.5 pt-1 text-center">
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 py-2 px-1">
                    <div className="font-display text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">{ws.tableCount ?? 0}</div>
                    <div className="text-[9.5px] font-semibold text-slate-400 uppercase flex items-center justify-center gap-0.5">
                      <Database className="w-2.5 h-2.5" /> Tables
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 py-2 px-1">
                    <div className="font-display text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">{ws.dashboardCount ?? 0}</div>
                    <div className="text-[9.5px] font-semibold text-slate-400 uppercase flex items-center justify-center gap-0.5">
                      <LayoutDashboard className="w-2.5 h-2.5" /> Dash
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 py-2 px-1">
                    <div className="font-display text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">{ws.chatSessionCount ?? 0}</div>
                    <div className="text-[9.5px] font-semibold text-slate-400 uppercase flex items-center justify-center gap-0.5">
                      <MessageSquare className="w-2.5 h-2.5" /> Chats
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-100 dark:border-slate-800 py-2 px-1">
                    <div className="font-display text-sm font-extrabold text-slate-900 dark:text-white tabular-nums">{ws.seniorReportCount ?? 0}</div>
                    <div className="text-[9.5px] font-semibold text-slate-400 uppercase flex items-center justify-center gap-0.5">
                      <FileText className="w-2.5 h-2.5" /> Reports
                    </div>
                  </div>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="relative z-10 mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-slate-400">
                  Updated {new Date(ws.updatedAt || ws.createdAt).toLocaleDateString()}
                </span>
                <div className="flex items-center gap-1.5">
                  {hasData && (
                    <button
                      type="button"
                      onClick={() => onSelectProject(ws.id, 'autopilot')}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-indigo-300 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 inline-flex items-center gap-1 cursor-pointer transition"
                    >
                      <Sparkles className="w-3 h-3" /> Autopilot
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectProject(ws.id, hasDash ? 'dashboards' : 'data')}
                    className={`px-3.5 py-1.5 rounded-xl border text-[11.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition ${theme.pill}`}
                  >
                    <span>{hasDash ? 'Open Report' : hasData ? 'Open Data' : 'Upload Data'}</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Start New Fresh Project Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCreateOpen(false);
          }}
        >
          <form
            onSubmit={handleCreate}
            className="wt-fade-up w-full max-w-lg rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4"
          >
            <div>
              <h2 className="font-display text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <FolderKanban className="w-5 h-5 text-indigo-600" /> Start a Fresh Client Project
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Creates a 100% clean, isolated DuckDB workspace ready for new files, live database connections, AI Autopilot, and saved chat sessions.
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-200">Project Name *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g., Q4 Bank Loan Risk Analysis"
                  className="mt-1 w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:border-indigo-400"
                />
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 dark:text-slate-200">Client / Company Name</label>
                  <input
                    value={form.clientName}
                    onChange={(e) => setForm({ ...form, clientName: e.target.value })}
                    placeholder="e.g., Apex Financial"
                    className="mt-1 w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:border-indigo-400"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 dark:text-slate-200">Industry</label>
                  <input
                    value={form.industry}
                    onChange={(e) => setForm({ ...form, industry: e.target.value })}
                    placeholder="e.g., Retail, Finance, SaaS, Healthcare"
                    className="mt-1 w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:border-indigo-400"
                  />
                </div>
              </div>
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-200">Problem Statement / Business Objective (Saved with Project)</label>
                <textarea
                  rows={3}
                  value={form.problemStatement}
                  onChange={(e) => setForm({ ...form, problemStatement: e.target.value })}
                  placeholder="Describe what you want to uncover, predict, or optimize for this client..."
                  className="mt-1 w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs leading-relaxed focus:outline-none focus:border-indigo-400"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || !form.name.trim()}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                {creating ? 'Creating...' : 'Create & Open Data Hub'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
