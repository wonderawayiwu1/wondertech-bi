import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  Palette,
  Image as ImageIcon,
  Layout,
  Monitor,
  Tablet,
  Smartphone,
  Upload,
  Save,
  X,
  FileCode2,
  FolderArchive,
  Printer,
  FileSpreadsheet,
  RotateCcw,
  Trash2,
  Wand2,
  MessageSquareText,
  Plus,
  RefreshCw
} from 'lucide-react';
import type {
  Dashboard,
  DashboardDesignConfig,
  DashboardTemplateDefinition,
  ReportTemplateStyle,
  SavedChatInsight,
  VisualAssetRecord,
  VisualRecommendation,
  VisualThemeDefinition
} from '@wondertech/shared';
import { apiDownloadBlob, apiFetch } from '../api';
import { swalToast } from '../lib/swal';
import { MetricIcon } from '../design-system/MetricIcon';

interface DashboardDesignStudioProps {
  workspaceId: string;
  dashboard: Dashboard;
  onClose: () => void;
  onSaved: (updated: Dashboard) => void;
}

const DEFAULT_CONFIG: DashboardDesignConfig = {
  themeId: 'executive-dark',
  reportStyle: 'executive',
  coverAssetId: 'cover-general-executive',
  coverOpacity: 0.92,
  coverHeightPx: 148,
  backgroundMode: 'pattern',
  backgroundAssetId: 'pattern-grid-subtle',
  backgroundOverlayOpacity: 0.14,
  showCoverHeader: true,
  showDecorativeImagery: true,
  kpiCardStyle: 'accent-top',
  responsive: { desktopCols: 12, tabletCols: 6, mobileCols: 1 }
};

export const DashboardDesignStudio: React.FC<DashboardDesignStudioProps> = ({
  workspaceId,
  dashboard,
  onClose,
  onSaved
}) => {
  const [config, setConfig] = useState<DashboardDesignConfig>(dashboard.designConfig || DEFAULT_CONFIG);
  const [themes, setThemes] = useState<VisualThemeDefinition[]>([]);
  const [templates, setTemplates] = useState<DashboardTemplateDefinition[]>([]);
  const [assets, setAssets] = useState<VisualAssetRecord[]>([]);
  const [assetSearch, setAssetSearch] = useState('');
  const [leftTab, setLeftTab] = useState<'themes' | 'templates' | 'assets' | 'insights'>('themes');
  const [chatInsights, setChatInsights] = useState<SavedChatInsight[]>([]);
  const [viewport, setViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [stylePrompt, setStylePrompt] = useState('');
  const [recommendation, setRecommendation] = useState<VisualRecommendation | null>(null);
  const [busy, setBusy] = useState(false);

  const loadCatalog = async () => {
    try {
      const [tRes, aRes, iRes] = await Promise.all([
        apiFetch<{ themes: VisualThemeDefinition[]; templates: DashboardTemplateDefinition[] }>(
          `/api/v1/workspaces/${workspaceId}/visual/themes`
        ),
        apiFetch<{ assets: VisualAssetRecord[] }>(`/api/v1/workspaces/${workspaceId}/visual/assets`),
        apiFetch<{ insights: SavedChatInsight[] }>(`/api/v1/workspaces/${workspaceId}/chat-insights`).catch(() => ({ insights: [] }))
      ]);
      setThemes(tRes.themes || []);
      setTemplates(tRes.templates || []);
      setAssets(aRes.assets || []);
      setChatInsights(iRes.insights || []);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to load visual catalog', 'error');
    }
  };

  const handlePromoteInsight = async (insightId: string) => {
    try {
      const res = await apiFetch<{ alreadyOnDashboard: boolean; insight: SavedChatInsight }>(
        `/api/v1/workspaces/${workspaceId}/chat-insights/${insightId}/promote`,
        { method: 'POST', body: JSON.stringify({ dashboardId: dashboard.id }) }
      );
      setChatInsights((prev) => prev.map((x) => (x.id === insightId ? res.insight : x)));
      swalToast(res.alreadyOnDashboard ? 'Already on this dashboard' : 'Added chat insight to dashboard!', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to add insight', 'error');
    }
  };

  const handleRemoveInsightFromDash = async (insightId: string) => {
    try {
      const res = await apiFetch<{ insight?: SavedChatInsight }>(
        `/api/v1/workspaces/${workspaceId}/chat-insights/${insightId}/dashboards/${dashboard.id}`,
        { method: 'DELETE' }
      );
      if (res.insight) setChatInsights((prev) => prev.map((x) => (x.id === insightId ? res.insight! : x)));
      swalToast('Removed from this dashboard', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to remove insight', 'error');
    }
  };

  const handleRefreshInsight = async (insightId: string) => {
    try {
      const res = await apiFetch<{ insight: SavedChatInsight; refreshed: boolean; error?: string }>(
        `/api/v1/workspaces/${workspaceId}/chat-insights/${insightId}/refresh`,
        { method: 'POST' }
      );
      setChatInsights((prev) => prev.map((x) => (x.id === insightId ? res.insight : x)));
      swalToast(res.error ? `Refresh failed: ${res.error}` : res.refreshed ? 'Live insight refreshed' : 'Snapshot preserved', res.error ? 'error' : 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Refresh failed', 'error');
    }
  };

  useEffect(() => {
    void loadCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const activeTheme = themes.find((t) => t.id === config.themeId) || themes[0];

  const handleAutoRecommend = async () => {
    setBusy(true);
    try {
      const rec = await apiFetch<VisualRecommendation>(`/api/v1/workspaces/${workspaceId}/visual/recommend`, {
        method: 'POST',
        body: JSON.stringify({ objective: dashboard.name })
      });
      setRecommendation(rec);
      setConfig(rec.suggestedDesignConfig);
      swalToast(`AI detected "${rec.domain}" context (${Math.round(rec.confidence * 100)}% confidence)`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Auto-recommendation failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyPrompt = async () => {
    if (!stylePrompt.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ config: DashboardDesignConfig; changes: string[] }>(
        `/api/v1/workspaces/${workspaceId}/visual/apply-prompt`,
        {
          method: 'POST',
          body: JSON.stringify({ currentConfig: config, instruction: stylePrompt.trim() })
        }
      );
      setConfig(res.config);
      setStylePrompt('');
      swalToast(res.changes[0] || 'Updated visual design', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to apply styling prompt', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const reader = new FileReader();
      const dataBase64: string = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{ asset: VisualAssetRecord }>(
        `/api/v1/workspaces/${workspaceId}/visual/assets/upload`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: file.name.replace(/\.[^.]+$/, ''),
            filename: file.name,
            dataBase64,
            visualRoles: ['dashboard-cover', 'section-header', 'logo']
          })
        }
      );
      setConfig((prev) => ({ ...prev, coverAssetId: res.asset.id, showCoverHeader: true, showDecorativeImagery: true }));
      await loadCatalog();
      swalToast(`Uploaded & applied "${res.asset.name}"`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Image upload failed', 'error');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleDeleteAsset = async (assetId: string) => {
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/visual/assets/${assetId}`, { method: 'DELETE' });
      await loadCatalog();
      swalToast('Deleted custom workspace asset', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  };

  const handleSave = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ dashboard: Dashboard }>(`/api/v1/dashboards/${dashboard.id}/design`, {
        method: 'PUT',
        body: JSON.stringify({ designConfig: config })
      });
      onSaved(res.dashboard);
      swalToast(`Saved visual design v${res.dashboard.designConfig?.version ?? 1}`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to save design', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreVersion = async (version: number) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ dashboard: Dashboard }>(`/api/v1/dashboards/${dashboard.id}/design/restore`, {
        method: 'POST',
        body: JSON.stringify({ version })
      });
      if (res.dashboard.designConfig) setConfig(res.dashboard.designConfig);
      onSaved(res.dashboard);
      swalToast(`Restored design v${version}`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Restore failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (kind: 'html' | 'zip' | 'pdf' | 'excel') => {
    setBusy(true);
    try {
      if (kind === 'html') {
        await apiDownloadBlob(`/api/v1/dashboards/${dashboard.id}/export/themed-html`, `${dashboard.name}_offline.html`);
      } else if (kind === 'pdf') {
        await apiDownloadBlob(
          `/api/v1/dashboards/${dashboard.id}/export/themed-html?printMode=true`,
          `${dashboard.name}_print_pdf.html`
        );
      } else if (kind === 'zip') {
        await apiDownloadBlob(`/api/v1/dashboards/${dashboard.id}/export/offline-zip`, `${dashboard.name}_offline_package.zip`);
      } else {
        await apiDownloadBlob(`/api/v1/dashboards/${dashboard.id}/export/styled-excel`, `${dashboard.name}_executive.xlsx`);
      }
      swalToast(`Exported ${kind.toUpperCase()} report`, 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Export failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const filteredAssets = assets.filter((a) =>
    !assetSearch.trim()
      ? true
      : a.name.toLowerCase().includes(assetSearch.toLowerCase()) ||
        a.category.toLowerCase().includes(assetSearch.toLowerCase()) ||
        a.tags.some((t) => t.toLowerCase().includes(assetSearch.toLowerCase()))
  );

  const previewWidth = viewport === 'desktop' ? '100%' : viewport === 'tablet' ? '768px' : '375px';
  const coverUrl = config.coverAssetId
    ? `/api/v1/workspaces/${workspaceId}/visual/assets/${config.coverAssetId}/file`
    : null;
  const patternUrl =
    config.backgroundMode === 'pattern' && config.backgroundAssetId
      ? `/api/v1/workspaces/${workspaceId}/visual/assets/${config.backgroundAssetId}/file`
      : null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3">
      <div className="w-full max-w-[1440px] h-[92vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
        {/* Top Studio Bar */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Palette className="w-5 h-5 text-indigo-500" />
            <div>
              <h2 className="text-sm font-bold leading-tight">WonderTech Visual Design Studio — {dashboard.name}</h2>
              <p className="text-[11px] text-slate-400">AI Contextual Styling, Centralized Asset Library, Responsive Preview & Unified Offline Exports</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => void handleAutoRecommend()}
              disabled={busy}
              className="px-3 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-500 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> AI Auto-Style from Data
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Save Design
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
              aria-label="Close Design Studio"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Three-Panel Body */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* LEFT PANEL: Themes, Templates & Asset Library */}
          <div className="lg:col-span-3 border-r border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden text-xs">
            <div className="p-2 border-b border-slate-200 dark:border-slate-800 flex gap-1">
              {(
                [
                  ['themes', 'Themes', Palette],
                  ['templates', 'Templates', Layout],
                  ['assets', 'Assets', ImageIcon],
                  ['insights', `Chat (${chatInsights.length})`, MessageSquareText]
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setLeftTab(id)}
                  className={`flex-1 py-1.5 rounded-lg font-semibold inline-flex items-center justify-center gap-1 cursor-pointer ${
                    leftTab === id ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-900 text-slate-500'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {/* Natural-language styling box */}
              <div className="flex gap-1">
                <input
                  type="text"
                  value={stylePrompt}
                  onChange={(e) => setStylePrompt(e.target.value)}
                  placeholder='e.g. "Transportation theme" or "Print style"'
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => void handleApplyPrompt()}
                  disabled={busy}
                  className="px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white cursor-pointer"
                  title="Apply natural-language style"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {leftTab === 'themes' &&
                themes.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        themeId: t.id,
                        coverAssetId: t.coverAssetId || prev.coverAssetId,
                        backgroundAssetId: t.backgroundPatternId || prev.backgroundAssetId
                      }))
                    }
                    className={`w-full text-left p-2.5 rounded-xl border cursor-pointer transition ${
                      config.themeId === t.id
                        ? 'border-indigo-500 bg-indigo-500/10'
                        : 'border-slate-200 dark:border-slate-800 hover:border-indigo-400/50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold">{t.name}</span>
                      <span className="text-[10px] uppercase text-slate-400">{t.mode}</span>
                    </div>
                    <p className="text-[10px] text-slate-500 mt-0.5">{t.description}</p>
                    <div className="flex gap-1 mt-2">
                      {t.chartPalette.slice(0, 6).map((hex) => (
                        <span key={hex} className="w-4 h-4 rounded-full border border-white/20" style={{ background: hex }} />
                      ))}
                    </div>
                  </button>
                ))}

              {leftTab === 'templates' &&
                templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        templateId: tpl.id,
                        themeId: tpl.themeId,
                        reportStyle: tpl.reportStyle,
                        coverAssetId: tpl.coverAssetId,
                        backgroundAssetId: tpl.backgroundPatternId,
                        kpiCardStyle: tpl.kpiCardStyle,
                        showCoverHeader: true,
                        showDecorativeImagery: true
                      }))
                    }
                    className={`w-full text-left p-2.5 rounded-xl border cursor-pointer ${
                      config.templateId === tpl.id
                        ? 'border-indigo-500 bg-indigo-500/10'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="font-bold">{tpl.name}</div>
                    <div className="text-[10px] text-slate-400 uppercase">{tpl.category} · {tpl.reportStyle}</div>
                    <p className="text-[10px] text-slate-500 mt-0.5">{tpl.description}</p>
                  </button>
                ))}

              {leftTab === 'assets' && (
                <div className="space-y-2">
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={assetSearch}
                      onChange={(e) => setAssetSearch(e.target.value)}
                      placeholder="Search cars, banking, health…"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-[11px]"
                    />
                    <label className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" /> Upload
                      <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={handleUploadImage} className="hidden" />
                    </label>
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    {filteredAssets.map((a) => (
                      <div key={a.id} className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                        <img
                          src={`/api/v1/workspaces/${workspaceId}/visual/assets/${a.id}/file`}
                          alt={a.altText}
                          loading="lazy"
                          className="w-full h-16 object-cover rounded-lg bg-slate-900"
                        />
                        <div className="flex items-center justify-between gap-1">
                          <div className="truncate">
                            <div className="font-bold truncate">{a.name}</div>
                            <div className="text-[10px] text-slate-400">{a.category} · {a.license.split(' ')[0]}</div>
                          </div>
                          <div className="flex gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setConfig((prev) =>
                                  a.type === 'pattern'
                                    ? { ...prev, backgroundMode: 'pattern', backgroundAssetId: a.id }
                                    : { ...prev, coverAssetId: a.id, showCoverHeader: true, showDecorativeImagery: true }
                                )
                              }
                              className="px-2 py-1 rounded bg-indigo-600 text-white text-[10px] font-semibold cursor-pointer"
                            >
                              Use
                            </button>
                            {a.scope === 'workspace' && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteAsset(a.id)}
                                className="p-1 text-slate-400 hover:text-rose-500 cursor-pointer"
                                title="Delete custom asset"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {leftTab === 'insights' && (
                <div className="space-y-2.5">
                  <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    Chat Insights &amp; Saved Analytics ({chatInsights.length})
                  </div>
                  {chatInsights.length === 0 ? (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                      No saved chat insights yet. Use &ldquo;Add to Dashboard&rdquo; on any WonderBot or Ask AI answer to save charts, KPIs, or insights here.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {chatInsights.map((ins) => {
                        const onDash = (ins.dashboardIds || []).includes(dashboard.id);
                        return (
                          <div
                            key={ins.id}
                            className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1.5"
                          >
                            <div className="font-bold text-slate-800 dark:text-slate-100 line-clamp-2">{ins.title}</div>
                            <div className="flex flex-wrap items-center gap-1 text-[10px]">
                              <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-semibold">
                                {ins.kind}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {ins.mode}
                              </span>
                              {!ins.verified && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold">
                                  Unverified
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 pt-1">
                              {onDash ? (
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveInsightFromDash(ins.id)}
                                  className="flex-1 px-2 py-1 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[10.5px] font-semibold cursor-pointer"
                                >
                                  Remove from Dashboard
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void handlePromoteInsight(ins.id)}
                                  className="flex-1 px-2 py-1 rounded bg-indigo-600 text-white text-[10.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" /> Add to Dashboard
                                </button>
                              )}
                              {ins.mode === 'live' && (
                                <button
                                  type="button"
                                  onClick={() => void handleRefreshInsight(ins.id)}
                                  title="Refresh live SQL"
                                  className="p-1 rounded bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 cursor-pointer"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* CENTER PANEL: Live Responsive Preview Canvas */}
          <div className="lg:col-span-6 bg-slate-100 dark:bg-slate-900/50 flex flex-col overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <div className="flex items-center gap-1">
                {(
                  [
                    ['desktop', 'Desktop (1440px)', Monitor],
                    ['tablet', 'Tablet (768px)', Tablet],
                    ['mobile', 'Mobile (375px)', Smartphone]
                  ] as const
                ).map(([v, label, Icon]) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setViewport(v)}
                    className={`px-2.5 py-1 rounded-lg inline-flex items-center gap-1 font-semibold cursor-pointer ${
                      viewport === v ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" /> {label}
                  </button>
                ))}
              </div>
              {recommendation && (
                <span className="text-[11px] font-semibold text-purple-600 dark:text-purple-400">
                  Detected: {recommendation.domain} ({Math.round(recommendation.confidence * 100)}%)
                </span>
              )}
            </div>

            <div className="flex-1 overflow-auto p-4 flex justify-center">
              <div
                style={{
                  width: previewWidth,
                  maxWidth: '100%',
                  backgroundColor: activeTheme?.colors.background || '#0B1120',
                  backgroundImage: patternUrl ? `url("${patternUrl}")` : undefined,
                  color: activeTheme?.colors.textPrimary || '#F8FAFC',
                  fontFamily: activeTheme?.typography.fontFamily
                }}
                className="rounded-2xl border border-slate-300 dark:border-slate-700 p-4 space-y-4 transition-all shadow-lg self-start"
              >
                {config.showCoverHeader && (
                  <div
                    style={{
                      backgroundColor: activeTheme?.colors.surface,
                      borderColor: activeTheme?.colors.border,
                      borderRadius: activeTheme?.radius.card
                    }}
                    className="overflow-hidden border"
                  >
                    {config.showDecorativeImagery && coverUrl && (
                      <img
                        src={coverUrl}
                        alt="Dashboard cover"
                        style={{ height: config.coverHeightPx || 148, opacity: config.coverOpacity ?? 0.92 }}
                        className="w-full object-cover block"
                      />
                    )}
                    <div className="p-4 flex items-center justify-between gap-2 flex-wrap">
                      <div>
                        <h3 className="text-lg font-extrabold">{dashboard.name}</h3>
                        <p className="text-xs opacity-70">
                          {config.organizationBranding?.orgName || 'WonderTech BI'} · {activeTheme?.name || config.themeId}
                        </p>
                      </div>
                      <span
                        style={{
                          backgroundColor: `${activeTheme?.colors.primary || '#38BDF8'}22`,
                          color: activeTheme?.colors.primary || '#38BDF8'
                        }}
                        className="px-2.5 py-1 rounded-full text-[11px] font-bold uppercase"
                      >
                        {config.reportStyle} Report
                      </span>
                    </div>
                  </div>
                )}

                {/* Live Dashboard Cards Preview */}
                <div className={`grid gap-3 ${viewport === 'mobile' ? 'grid-cols-1' : viewport === 'tablet' ? 'grid-cols-2' : 'grid-cols-3'}`}>
                  {(dashboard.pages[0]?.cards || []).slice(0, 6).map((card, idx) => (
                    <div
                      key={card.id}
                      style={{
                        backgroundColor: activeTheme?.colors.cardBg,
                        borderColor: activeTheme?.colors.border,
                        borderRadius: activeTheme?.radius.card,
                        borderTop:
                          config.kpiCardStyle === 'accent-top'
                            ? `3px solid ${activeTheme?.chartPalette[idx % (activeTheme?.chartPalette.length || 1)] || '#38BDF8'}`
                            : undefined
                      }}
                      className="p-3.5 border space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        <MetricIcon
                          name={card.title || card.id}
                          domain={recommendation?.domain || activeTheme?.category}
                          className="w-4 h-4 shrink-0"
                          style={{ color: activeTheme?.colors.primary }}
                        />
                        <span className="text-xs font-bold truncate">{card.title || `Visual Card ${idx + 1}`}</span>
                      </div>
                      <div className="h-10 flex items-end gap-1 pt-2">
                        {(activeTheme?.chartPalette || ['#38BDF8', '#818CF8', '#34D399', '#FBBF24']).slice(0, 5).map((c, j) => (
                          <div
                            key={j}
                            style={{ backgroundColor: c, height: `${35 + ((idx * 17 + j * 23) % 65)}%` }}
                            className="flex-1 rounded-t opacity-85"
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT PANEL: Properties Inspector, Versioning & Unified Exports */}
          <div className="lg:col-span-3 border-l border-slate-200 dark:border-slate-800 p-3.5 overflow-y-auto space-y-4 text-xs">
            <div className="space-y-2">
              <h4 className="font-bold uppercase text-[11px] text-slate-400">Visual Properties</h4>
              <label className="flex items-center justify-between">
                <span>Show Cover Header</span>
                <input
                  type="checkbox"
                  checked={config.showCoverHeader}
                  onChange={(e) => setConfig((p) => ({ ...p, showCoverHeader: e.target.checked }))}
                />
              </label>
              <label className="flex items-center justify-between">
                <span>Show Decorative Imagery</span>
                <input
                  type="checkbox"
                  checked={config.showDecorativeImagery}
                  onChange={(e) => setConfig((p) => ({ ...p, showDecorativeImagery: e.target.checked }))}
                />
              </label>
              <div>
                <label className="block text-[10px] text-slate-400 uppercase mb-1">Background Mode</label>
                <select
                  value={config.backgroundMode}
                  onChange={(e) => setConfig((p) => ({ ...p, backgroundMode: e.target.value as DashboardDesignConfig['backgroundMode'] }))}
                  className="w-full px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                >
                  <option value="pattern">Subtle Pattern</option>
                  <option value="solid">Clean Solid</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 uppercase mb-1">Report Style Template</label>
                <select
                  value={config.reportStyle}
                  onChange={(e) => setConfig((p) => ({ ...p, reportStyle: e.target.value as ReportTemplateStyle }))}
                  className="w-full px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                >
                  <option value="executive">Executive Report</option>
                  <option value="financial">Financial Report</option>
                  <option value="government">Government / Official Statistics</option>
                  <option value="healthcare">Healthcare Clinical</option>
                  <option value="transportation">Transportation & Road Safety</option>
                  <option value="research">Research / Academic</option>
                  <option value="operational">Operational</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 uppercase mb-1">Organization Name (Branding)</label>
                <input
                  type="text"
                  value={config.organizationBranding?.orgName || ''}
                  onChange={(e) =>
                    setConfig((p) => ({
                      ...p,
                      organizationBranding: { ...(p.organizationBranding || {}), orgName: e.target.value }
                    }))
                  }
                  placeholder="e.g. WonderTech Analytics"
                  className="w-full px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700"
                />
              </div>
            </div>

            {/* Unified Offline Export Actions */}
            <div className="space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <h4 className="font-bold uppercase text-[11px] text-slate-400">Unified Offline Exports</h4>
              <button
                type="button"
                onClick={() => void handleExport('html')}
                disabled={busy}
                className="w-full py-2 px-3 rounded-lg bg-slate-100 dark:bg-slate-900 hover:bg-indigo-600 hover:text-white font-semibold flex items-center gap-2 cursor-pointer"
              >
                <FileCode2 className="w-4 h-4" /> Single-File Offline HTML
              </button>
              <button
                type="button"
                onClick={() => void handleExport('zip')}
                disabled={busy}
                className="w-full py-2 px-3 rounded-lg bg-slate-100 dark:bg-slate-900 hover:bg-indigo-600 hover:text-white font-semibold flex items-center gap-2 cursor-pointer"
              >
                <FolderArchive className="w-4 h-4" /> Offline HTML Package (.zip)
              </button>
              <button
                type="button"
                onClick={() => void handleExport('pdf')}
                disabled={busy}
                className="w-full py-2 px-3 rounded-lg bg-slate-100 dark:bg-slate-900 hover:bg-indigo-600 hover:text-white font-semibold flex items-center gap-2 cursor-pointer"
              >
                <Printer className="w-4 h-4" /> Executive PDF / Print Report
              </button>
              <button
                type="button"
                onClick={() => void handleExport('excel')}
                disabled={busy}
                className="w-full py-2 px-3 rounded-lg bg-slate-100 dark:bg-slate-900 hover:bg-indigo-600 hover:text-white font-semibold flex items-center gap-2 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" /> Styled Executive Excel (.xlsx)
              </button>
            </div>

            {/* Design Version History */}
            {(dashboard.designHistory || []).length > 0 && (
              <div className="space-y-1.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <h4 className="font-bold uppercase text-[11px] text-slate-400">Saved Design Versions</h4>
                {(dashboard.designHistory || []).slice(0, 5).map((h) => (
                  <div key={h.version} className="flex items-center justify-between text-[11px] py-1">
                    <span>v{h.version} · {h.config.themeId}</span>
                    <button
                      type="button"
                      onClick={() => void handleRestoreVersion(h.version)}
                      className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Restore
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
