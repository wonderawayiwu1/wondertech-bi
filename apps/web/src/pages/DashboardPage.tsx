import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Plus,
  Send,
  FileCode2,
  FileSpreadsheet,
  Printer,
  Share2,
  Package,
  Sliders,
  Maximize2,
  Trash2,
  Copy,
  Check,
  Lock,
  Sparkles,
  FilterX,
  Bot,
  BarChart3,
  X,
  Home,
  Table2,
  ChevronRight,
  RotateCcw,
  Bookmark,
  Presentation,
  Palette,
  GripVertical,
  PieChart,
  MapPin,
  Globe2,
  Target,
  ArrowRight,
  TrendingUp,
  Compass,
  ShieldCheck,
  CheckCircle2,
  Lightbulb,
  ChevronDown,
  Percent,
  DollarSign,
  Users,
  Award,
  Activity
} from 'lucide-react';
import type { Dashboard, DashboardBookmark, SavedQuestion, QueryResult, ShareLink, AISummaryResponse, ChartType, ColorPaletteId } from '@wondertech/shared';
import { apiFetch, apiDownloadBlob } from '../api';
import { swalConfirm, swalPrompt, swalToast } from '../lib/swal';
import { VisualRenderer } from '../visuals/VisualRenderer';
import { SeniorAnalystReportModal } from '../components/SeniorAnalystReportModal';
import { DashboardDesignStudio } from '../components/DashboardDesignStudio';

interface DashboardPageProps {
  workspaceId: string;
  darkMode: boolean;
  initialDashboardId?: string;
  onNavigate?: (tab: 'explore' | 'autopilot' | 'data') => void;
}

/** Splits an executive summary into readable sentences without breaking acronyms like I.N.D.I.A. or U.S. */
function splitExecutiveSentences(text: string): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const parts = cleaned.split(/(?<![A-Z])(?<=[.!?])\s+(?=[A-Z0-9$€£₹])/);
  return parts.map((s) => s.trim()).filter(Boolean);
}

/** Highlights numeric figures, percentages, and currency metrics for fast executive scanning */
function highlightMetrics(text: string): React.ReactNode {
  const regex = /(\(?[+-]?(?:[$€£₹]\s?)?\d[\d,]*(?:\.\d+)?%?(?:\s?(?:million|billion|thousand|seats|votes|units|orders|customers|users|days|months|years|share))?\)?)/gi;
  const parts = text.split(regex);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (/^\(?[+-]?(?:[$€£₹]\s?)?\d/.test(part)) {
      return (
        <span
          key={idx}
          className="font-semibold tabular-nums text-slate-900 dark:text-white bg-indigo-50/75 dark:bg-indigo-500/15 px-1.5 py-0.5 rounded-md mx-0.5"
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/** Universal jewel-tone accent pattern shared across all dashboard cards on every project */
const CARD_THEMES = [
  {
    iconColor: 'text-indigo-600 dark:text-indigo-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(79,70,229,0.25)] group-hover/card:drop-shadow-[0_6px_14px_rgba(79,70,229,0.42)]',
    glow: 'bg-indigo-400/12',
    hoverBorder: 'hover:border-indigo-300/85 dark:hover:border-indigo-500/45',
    hoverShadow: 'hover:shadow-indigo-500/8',
    pill: 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border-indigo-200/70 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30',
    accentBar: 'from-indigo-500 to-blue-500'
  },
  {
    iconColor: 'text-emerald-600 dark:text-emerald-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(5,150,105,0.25)] group-hover/card:drop-shadow-[0_6px_14px_rgba(5,150,105,0.42)]',
    glow: 'bg-emerald-400/12',
    hoverBorder: 'hover:border-emerald-300/85 dark:hover:border-emerald-500/45',
    hoverShadow: 'hover:shadow-emerald-500/8',
    pill: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
    accentBar: 'from-emerald-500 to-teal-500'
  },
  {
    iconColor: 'text-sky-600 dark:text-sky-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(2,132,199,0.25)] group-hover/card:drop-shadow-[0_6px_14px_rgba(2,132,199,0.42)]',
    glow: 'bg-sky-400/12',
    hoverBorder: 'hover:border-sky-300/85 dark:hover:border-sky-500/45',
    hoverShadow: 'hover:shadow-sky-500/8',
    pill: 'bg-sky-50 text-sky-700 hover:bg-sky-100 border-sky-200/70 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
    accentBar: 'from-sky-500 to-cyan-500'
  },
  {
    iconColor: 'text-violet-600 dark:text-violet-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(124,58,237,0.25)] group-hover/card:drop-shadow-[0_6px_14px_rgba(124,58,237,0.42)]',
    glow: 'bg-violet-400/12',
    hoverBorder: 'hover:border-violet-300/85 dark:hover:border-violet-500/45',
    hoverShadow: 'hover:shadow-violet-500/8',
    pill: 'bg-violet-50 text-violet-700 hover:bg-violet-100 border-violet-200/70 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30',
    accentBar: 'from-violet-500 to-purple-500'
  },
  {
    iconColor: 'text-amber-500 dark:text-amber-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(245,158,11,0.28)] group-hover/card:drop-shadow-[0_6px_14px_rgba(245,158,11,0.45)]',
    glow: 'bg-amber-400/12',
    hoverBorder: 'hover:border-amber-300/85 dark:hover:border-amber-500/45',
    hoverShadow: 'hover:shadow-amber-500/8',
    pill: 'bg-amber-50 text-amber-700 hover:bg-amber-100 border-amber-200/70 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
    accentBar: 'from-amber-500 to-orange-500'
  },
  {
    iconColor: 'text-rose-600 dark:text-rose-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(225,29,72,0.25)] group-hover/card:drop-shadow-[0_6px_14px_rgba(225,29,72,0.42)]',
    glow: 'bg-rose-400/12',
    hoverBorder: 'hover:border-rose-300/85 dark:hover:border-rose-500/45',
    hoverShadow: 'hover:shadow-rose-500/8',
    pill: 'bg-rose-50 text-rose-700 hover:bg-rose-100 border-rose-200/70 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30',
    accentBar: 'from-rose-500 to-pink-500'
  }
];

/** Format YYYY-MM (e.g. "2021-12") as "Dec 2021" for Month Period slicers and KPI context pills. */
function formatMonthOption(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!m) return ym;
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const idx = Number(m[2]) - 1;
  return idx >= 0 && idx < 12 ? `${names[idx]} ${m[1]}` : ym;
}

/** Universal contextual React icon picker for any metric or visual across any domain */
function pickCardIcon(title: string, chartType?: ChartType) {
  const t = title.toLowerCase();
  if (chartType === 'map' || /map|state|country|region|geo|location/.test(t)) return Globe2;
  if (chartType === 'table' || chartType === 'pivot' || /detail|grid|table|record|list/.test(t)) return Table2;
  if (chartType === 'pie' || chartType === 'donut' || /breakdown|distribution/.test(t)) return PieChart;
  if (chartType === 'line' || chartType === 'area' || /trend|growth|forecast|over time|monthly|yearly/.test(t)) return TrendingUp;
  if (/%|share|pct|percent|rate|ratio|margin/.test(t)) return Percent;
  if (/revenue|sales|profit|cost|price|budget|income|spend|amount|\$/.test(t)) return DollarSign;
  if (/candidate|user|customer|employee|people|member|voter|audience/.test(t)) return Users;
  if (/seat|won|win|winner|leader|podium|top|award|champion/.test(t)) return Award;
  if (/target|goal|constituency|focus|score|gauge/.test(t)) return Target;
  if (chartType === 'kpi' || chartType === 'multi_kpi') return Activity;
  return BarChart3;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  workspaceId,
  darkMode,
  initialDashboardId,
  onNavigate
}) => {
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [activeDashId, setActiveDashId] = useState<string>(
    () => initialDashboardId || localStorage.getItem(`wtbi_dash_${workspaceId}`) || ''
  );
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [designStudioOpen, setDesignStudioOpen] = useState(false);
  const [questions, setQuestions] = useState<SavedQuestion[]>([]);
  const [slicerValues, setSlicerValues] = useState<Record<string, string[]>>({});
  const [activePageIdx, setActivePageIdx] = useState(0);

  // Slicer selections sync across pages by default (Power BI Sync Slicers), with toggle to isolate per page.
  const [syncFiltersAcrossPages, setSyncFiltersAcrossPages] = useState(true);
  const [showAllSlicers, setShowAllSlicers] = useState(false);
  const [filtersByPage, setFiltersByPage] = useState<Record<string, Record<string, string>>>({});
  const currentPage = dashboard?.pages[activePageIdx] || dashboard?.pages[0];
  // Where a page's slicer selections live: one shared bucket when Sync Slicers is on, else per page.
  const filterKeyFor = (pageId: string) => (syncFiltersAcrossPages ? '__global__' : pageId);
  const pageKey = filterKeyFor(currentPage?.id || '');
  const selectedFilters = filtersByPage[pageKey] || {};
  const setSelectedFilters = (
    next: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)
  ) =>
    setFiltersByPage((prev) => ({
      ...prev,
      [pageKey]: typeof next === 'function' ? next(prev[pageKey] || {}) : next
    }));
  const [crossFilter, setCrossFilter] = useState<{ col: string; val: string } | null>(null);
  const [drillNote, setDrillNote] = useState('');
  const [whatIfPct, setWhatIfPct] = useState(0);
  const [cardResults, setCardResults] = useState<Record<string, QueryResult>>({});
  const [loadingCards, setLoadingCards] = useState(false);

  // One-click AI Summary & Bookmarks Popover
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [aiSummary, setAiSummary] = useState<AISummaryResponse | null>(null);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);

  // Modals
  const [deliverOpen, setDeliverOpen] = useState(false);
  const [lineage, setLineage] = useState<{ title: string; calc: NonNullable<SavedQuestion['calculation']> } | null>(null);
  const [htmlPassword, setHtmlPassword] = useState('');
  const [htmlClientName, setHtmlClientName] = useState('');
  const [sharePassword, setSharePassword] = useState('');
  const [shareExpiry, setShareExpiry] = useState(30);
  const [createdShare, setCreatedShare] = useState<ShareLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [deliverMsg, setDeliverMsg] = useState('');
  const [seniorReportOpen, setSeniorReportOpen] = useState(false);

  const [focusCard, setFocusCard] = useState<{ cardId: string; title: string; question: SavedQuestion; result: QueryResult } | null>(null);
  const [addCardOpen, setAddCardOpen] = useState(false);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [formatCardId, setFormatCardId] = useState<string | null>(null);

  const loadList = async () => {
    const list = await apiFetch<Dashboard[]>(`/api/v1/workspaces/${workspaceId}/dashboards`);
    setDashboards(list);
    const savedId = localStorage.getItem(`wtbi_dash_${workspaceId}`) || '';
    if (initialDashboardId && list.some((d) => d.id === initialDashboardId)) {
      setActiveDashId(initialDashboardId);
    } else if (activeDashId && list.some((d) => d.id === activeDashId)) {
      // keep current
    } else if (savedId && list.some((d) => d.id === savedId)) {
      setActiveDashId(savedId);
    } else if (list.length > 0) {
      setActiveDashId(list[0].id);
    } else {
      setDashboard(null);
      setActiveDashId('');
    }
  };

  useEffect(() => {
    if (activeDashId) {
      localStorage.setItem(`wtbi_dash_${workspaceId}`, activeDashId);
    }
  }, [workspaceId, activeDashId]);

  useEffect(() => {
    loadList().catch(() => {});
  }, [workspaceId, initialDashboardId]);

  useEffect(() => {
    if (!activeDashId) return;
    apiFetch<{ dashboard: Dashboard; questions: SavedQuestion[]; slicerValues: Record<string, string[]> }>(
      `/api/v1/workspaces/${workspaceId}/dashboards/${activeDashId}`
    )
      .then((res) => {
        setDashboard(res.dashboard);
        setQuestions(res.questions);
        setSlicerValues(res.slicerValues);
        setActivePageIdx(0);
        setFiltersByPage({});
        setCrossFilter(null);
        setDrillNote('');
        setWhatIfPct(0);
        setAiSummary(null);
      })
      .catch(() => {});
  }, [workspaceId, activeDashId]);

  useEffect(() => {
    if (!dashboard) return;
    const page = dashboard.pages[activePageIdx] || dashboard.pages[0];
    if (!page) return;

    const filterPayload: { column: string; values: string[]; table?: string }[] = [];
    const pageFilters = filtersByPage[filterKeyFor(page.id)] || {};
    for (const [col, val] of Object.entries(pageFilters)) {
      // Keys are "table.column" (slicers / drill-through) or a bare column name.
      const dot = col.indexOf('.');
      const table = dot > 0 ? col.slice(0, dot) : undefined;
      const column = dot > 0 ? col.slice(dot + 1) : col;
      if (val && val !== 'ALL') filterPayload.push({ column, values: [val], table });
    }
    // Single-entity pages ("select a state") wait until their default selection is applied.
    if (page.slicers.some((sl) => sl.defaultFirst && !pageFilters[`${sl.table}.${sl.column}`] && (slicerValues[sl.column] || []).length > 0)) {
      return;
    }
    if (crossFilter) {
      filterPayload.push({ column: crossFilter.col, values: [crossFilter.val] });
    }

    setLoadingCards(true);
    Promise.all(
      page.cards.map(async (card) => {
        if (card.kind !== 'question' || !card.questionId) return null;
        const q = questions.find((x) => x.id === card.questionId);
        if (!q) return null;
        try {
          const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/query/sql`, {
            method: 'POST',
            body: JSON.stringify({ sql: q.sql, filters: filterPayload })
          });
          return [card.id, res] as const;
        } catch {
          return null;
        }
      })
    ).then((entries) => {
      const next: Record<string, QueryResult> = {};
      for (const e of entries) {
        if (e) next[e[0]] = e[1];
      }
      setCardResults(next);
      setLoadingCards(false);
    });
  }, [dashboard, activePageIdx, questions, filtersByPage, crossFilter, workspaceId, slicerValues, syncFiltersAcrossPages]);

  // Apply "select the first value" defaults (e.g. the first state on a Political Landscape page).
  useEffect(() => {
    if (!currentPage) return;
    const missing = currentPage.slicers.filter(
      (sl) => sl.defaultFirst && !(filtersByPage[filterKeyFor(currentPage.id)] || {})[`${sl.table}.${sl.column}`] && (slicerValues[sl.column] || []).length > 0
    );
    if (missing.length === 0) return;
    setFiltersByPage((prev) => {
      const cur = { ...(prev[filterKeyFor(currentPage.id)] || {}) };
      for (const sl of missing) cur[`${sl.table}.${sl.column}`] = slicerValues[sl.column][0];
      return { ...prev, [filterKeyFor(currentPage.id)]: cur };
    });
  }, [currentPage, slicerValues, filtersByPage, syncFiltersAcrossPages]);

  const landingIdx = dashboard ? dashboard.pages.findIndex((p) => p.kind === 'landing') : -1;
  const detailsIdx = dashboard ? dashboard.pages.findIndex((p) => p.kind === 'details') : -1;

  const goToPage = (idx: number) => {
    setActivePageIdx(idx);
    setCrossFilter(null);
    setDrillNote('');
  };

  /** Power BI drill-through: open the details page filtered to the clicked value (+ this page's filters). */
  const drillThrough = (filter: { column: string; value: string; table?: string } | null) => {
    if (!dashboard || detailsIdx < 0 || !currentPage) return;
    const target = dashboard.pages[detailsIdx];
    const carried: Record<string, string> = {};
    for (const [k, v] of Object.entries(filtersByPage[filterKeyFor(currentPage.id)] || {})) if (v && v !== 'ALL') carried[k] = v;
    if (filter) carried[filter.table ? `${filter.table}.${filter.column}` : filter.column] = filter.value;
    setFiltersByPage((prev) => ({ ...prev, [filterKeyFor(target.id)]: carried }));
    setActivePageIdx(detailsIdx);
    setCrossFilter(null);
    setDrillNote(
      `Drilled through from "${currentPage.name}": ${Object.entries(carried)
        .map(([k, v]) => `${k.split('.').pop()!.replace(/_/g, ' ')} = ${v}`)
        .join(', ') || 'all data'}`
    );
  };

  const deleteCurrentDashboard = async () => {
    if (!dashboard) return;
    const ok = await swalConfirm(`Delete "${dashboard.name}"?`, 'This dashboard will be permanently removed from the workspace.', {
      confirmText: 'Delete Dashboard',
      danger: true
    });
    if (!ok) return;
    await apiFetch(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, { method: 'DELETE' });
    localStorage.removeItem(`wtbi_dash_${workspaceId}`);
    setActiveDashId('');
    setDashboard(null);
    await loadList();
    swalToast('Dashboard deleted', 'info');
  };

  const createDashboard = async () => {
    const name = await swalPrompt('New Dashboard Title', { defaultValue: 'Executive Report', confirmText: 'Create' });
    if (!name?.trim()) return;
    const created = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards`, {
      method: 'POST',
      body: JSON.stringify({ name: name.trim() })
    });
    await loadList();
    setActiveDashId(created.id);
    swalToast(`Created "${name.trim()}"`);
  };

  const addPage = async () => {
    if (!dashboard) return;
    const name = await swalPrompt('New Report Page Name', { defaultValue: `Tab ${dashboard.pages.length + 1}`, confirmText: 'Add Page' });
    if (!name?.trim()) return;
    const nextPages = [...dashboard.pages, { id: `page_${Date.now()}`, name: name.trim(), slicers: [], whatIfParams: [], cards: [] }];
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ pages: nextPages })
    });
    setDashboard(updated);
    setActivePageIdx(nextPages.length - 1);
    swalToast(`Added page "${name.trim()}"`);
  };

  const addQuestionCard = async (questionId: string) => {
    if (!dashboard) return;
    const q = questions.find((x) => x.id === questionId);
    const isKpi = q?.chartConfig.chartType === 'kpi' || q?.chartConfig.chartType === 'gauge';
    const nextPages = [...dashboard.pages];
    const p = { ...nextPages[activePageIdx] };
    p.cards = [...p.cards, { id: `card_${Date.now()}`, kind: 'question', questionId, x: 0, y: 99, w: isKpi ? 3 : 6, h: isKpi ? 3 : 6 }];
    nextPages[activePageIdx] = p;
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ pages: nextPages })
    });
    setDashboard(updated);
    setAddCardOpen(false);
  };

  const removeCard = async (cardId: string) => {
    if (!dashboard) return;
    const nextPages = [...dashboard.pages];
    nextPages[activePageIdx] = {
      ...nextPages[activePageIdx],
      cards: nextPages[activePageIdx].cards.filter((c) => c.id !== cardId)
    };
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ pages: nextPages })
    });
    setDashboard(updated);
  };

  const cycleCardWidth = async (cardId: string) => {
    if (!dashboard) return;
    const widths = [3, 4, 6, 8, 12];
    const nextPages = [...dashboard.pages];
    nextPages[activePageIdx] = {
      ...nextPages[activePageIdx],
      cards: nextPages[activePageIdx].cards.map((c) => {
        if (c.id !== cardId) return c;
        const idx = widths.indexOf(c.w);
        return { ...c, w: widths[(idx + 1) % widths.length] };
      })
    };
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ pages: nextPages })
    });
    setDashboard(updated);
  };

  const triggerDashboardAISummary = async () => {
    if (!dashboard) return;
    setSummaryOpen(true);
    setSummaryBusy(true);
    try {
      const digestRows = Object.entries(cardResults).flatMap(([cid, r]) => {
        const card = activePage?.cards.find((c) => c.id === cid);
        const q = questions.find((x) => x.id === card?.questionId);
        return r.rows.slice(0, 5).map((row) => ({ visual: q?.name || cid, ...row }));
      });
      const cols = digestRows[0] ? Object.keys(digestRows[0]).map((name) => ({ name, type: typeof (digestRows[0] as Record<string, unknown>)[name] === 'number' ? 'DOUBLE' : 'VARCHAR' })) : [];
      const sum = await apiFetch<AISummaryResponse>('/api/v1/ai/summarize', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, title: dashboard.name, rows: digestRows, columns: cols })
      });
      setAiSummary(sum);
    } catch {
      setAiSummary({ headline: dashboard.name, bullets: [dashboard.executiveSummary || 'Add visuals to summarize key takeaways.'], providerUsed: 'WonderBot' });
    } finally {
      setSummaryBusy(false);
    }
  };

  const exportOfflineHtml = async () => {
    if (!dashboard) return;
    setDeliverMsg('Packaging 100% offline interactive HTML dashboard...');
    try {
      await apiDownloadBlob(
        `/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}/export/html`,
        `${dashboard.name.replace(/\s+/g, '_')}_Interactive.html`,
        {
          method: 'POST',
          body: JSON.stringify({ password: htmlPassword || undefined, clientName: htmlClientName || undefined })
        }
      );
      setDeliverMsg('Downloaded 100% Offline Interactive .html report!');
    } catch (err) {
      setDeliverMsg(`Export error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const reorderCards = async (fromId: string, toId: string) => {
    if (!dashboard || fromId === toId) return;
    const nextPages = [...dashboard.pages];
    const cards = [...nextPages[activePageIdx].cards];
    const fromIdx = cards.findIndex((c) => c.id === fromId);
    const toIdx = cards.findIndex((c) => c.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = cards.splice(fromIdx, 1);
    cards.splice(toIdx, 0, moved);
    nextPages[activePageIdx] = { ...nextPages[activePageIdx], cards };
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ pages: nextPages })
    });
    setDashboard(updated);
  };

  const updateCardFormat = async (
    cardId: string,
    patch: { title?: string; chartType?: ChartType; palette?: ColorPaletteId; bgColor?: string; borderColor?: string }
  ) => {
    if (!dashboard) return;
    const nextPages = [...dashboard.pages];
    nextPages[activePageIdx] = {
      ...nextPages[activePageIdx],
      cards: nextPages[activePageIdx].cards.map((c) => {
        if (c.id !== cardId) return c;
        const prevOverride = c.overrideChartConfig || {};
        return {
          ...c,
          title: patch.title !== undefined ? patch.title : c.title,
          overrideChartConfig: {
            ...prevOverride,
            ...(patch.chartType ? { chartType: patch.chartType } : {}),
            ...(patch.palette ? { palette: patch.palette } : {}),
            format: {
              ...(prevOverride.format || {}),
              ...(patch.bgColor !== undefined ? { bgColor: patch.bgColor } : {}),
              ...(patch.borderColor !== undefined ? { borderColor: patch.borderColor } : {})
            }
          }
        };
      })
    };
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ pages: nextPages })
    });
    setDashboard(updated);
  };

  const saveBookmark = async () => {
    if (!dashboard) return;
    const name = await swalPrompt('Save View Snapshot', {
      text: 'Saves your current page, active slicers, cross-filter, and What-If scenario.',
      defaultValue: `${activePage?.name || 'View'} Snapshot`,
      confirmText: 'Save View'
    });
    if (!name?.trim()) return;
    const bm: DashboardBookmark = {
      id: `bm_${Date.now()}`,
      name: name.trim(),
      pageIndex: activePageIdx,
      filters: { ...selectedFilters },
      crossFilter,
      whatIfPct,
      createdAt: new Date().toISOString()
    };
    const nextBookmarks = [...(dashboard.bookmarks || []), bm];
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ bookmarks: nextBookmarks })
    });
    setDashboard(updated);
  };

  const applyBookmark = (bm: DashboardBookmark) => {
    if (!dashboard) return;
    const targetPage = dashboard.pages[bm.pageIndex] || dashboard.pages[0];
    setActivePageIdx(bm.pageIndex);
    if (targetPage) {
      setFiltersByPage((prev) => ({ ...prev, [targetPage.id]: { ...(bm.filters || {}) } }));
    }
    setCrossFilter(bm.crossFilter || null);
    setWhatIfPct(bm.whatIfPct || 0);
  };

  const deleteBookmark = async (bmId: string) => {
    if (!dashboard) return;
    const nextBookmarks = (dashboard.bookmarks || []).filter((b) => b.id !== bmId);
    const updated = await apiFetch<Dashboard>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}`, {
      method: 'PUT',
      body: JSON.stringify({ bookmarks: nextBookmarks })
    });
    setDashboard(updated);
  };

  const exportPptx = async () => {
    if (!dashboard) return;
    setDeliverMsg('Generating PowerPoint (.pptx) executive slide deck...');
    try {
      await apiDownloadBlob(
        `/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}/export/pptx`,
        `${dashboard.name.replace(/\s+/g, '_')}_Deck.pptx`,
        { method: 'POST' }
      );
      setDeliverMsg('Downloaded PowerPoint (.pptx) Executive Slide Deck!');
    } catch (err) {
      setDeliverMsg(`PPTX export error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const exportExcel = async () => {
    if (!dashboard) return;
    await apiDownloadBlob(
      `/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}/export/xlsx`,
      `${dashboard.name.replace(/\s+/g, '_')}_DataPack.xlsx`
    );
    setDeliverMsg('Downloaded multi-sheet Excel (.xlsx) deliverable!');
  };

  const exportProjectArchive = async () => {
    await apiDownloadBlob(`/api/v1/workspaces/${workspaceId}/export/project`, `WonderTech_Project.wtbi.json`);
    setDeliverMsg('Exported portable .wtbi.json Client Project Archive!');
  };

  const createLiveShareLink = async () => {
    if (!dashboard) return;
    const link = await apiFetch<ShareLink>(`/api/v1/workspaces/${workspaceId}/dashboards/${dashboard.id}/share`, {
      method: 'POST',
      body: JSON.stringify({
        title: dashboard.name,
        password: sharePassword || undefined,
        expiresInDays: shareExpiry
      })
    });
    setCreatedShare(link);
  };

  const activePage = dashboard?.pages[activePageIdx] || dashboard?.pages[0];
  const hasActiveFilters =
    Object.values(selectedFilters).some((v) => v && v !== 'ALL') || crossFilter !== null || whatIfPct !== 0;

  return (
    <div className="space-y-4 relative">
      {/* Unified Executive Workspace Command Bar */}
      <div className="rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 px-3.5 py-3 sm:px-4 shadow-2xs no-print space-y-3">
        {/* Top Row: Dashboard Switcher + Action Cluster */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <LayoutDashboard className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            {dashboards.length > 0 ? (
              <div className="relative inline-flex items-center group min-w-0 max-w-full">
                <select
                  value={activeDashId}
                  onChange={(e) => setActiveDashId(e.target.value)}
                  title={dashboards.find((d) => d.id === activeDashId)?.name}
                  className="appearance-none max-w-full truncate font-display text-[15.5px] font-bold tracking-tight text-slate-900 dark:text-white bg-transparent hover:bg-slate-100/80 dark:hover:bg-slate-800/80 rounded-lg pl-2 pr-7 py-1 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 cursor-pointer transition-colors"
                >
                  {dashboards.map((d) => (
                    <option key={d.id} value={d.id} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-sans font-medium">
                      {d.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-300 pointer-events-none -ml-6 transition-colors" />
              </div>
            ) : (
              <span className="font-display text-[15.5px] font-bold text-slate-900 dark:text-white">Dashboards</span>
            )}

            <div className="h-4 w-px bg-slate-200 dark:bg-slate-700/80 mx-0.5 hidden sm:block" />

            <button
              onClick={createDashboard}
              title="Create new dashboard"
              className="px-2.5 py-1 rounded-lg text-[12px] font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50/70 dark:hover:bg-indigo-500/10 inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" /> New
            </button>
            {dashboard && (
              <button
                onClick={deleteCurrentDashboard}
                title="Delete this dashboard"
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {dashboard && (
              <>
                <button
                  onClick={() => setSeniorReportOpen(true)}
                  className="px-3 py-1.5 rounded-xl border border-emerald-200/90 dark:border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-500/15 hover:bg-emerald-600 hover:border-emerald-600 text-[12px] font-semibold text-emerald-800 dark:text-emerald-300 hover:text-white inline-flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <TrendingUp className="w-3.5 h-3.5" /> Senior Report &amp; Forecast
                </button>
                <button
                  onClick={triggerDashboardAISummary}
                  className="px-3 py-1.5 rounded-xl border border-indigo-200/80 dark:border-indigo-500/30 bg-indigo-50/60 dark:bg-indigo-500/10 hover:bg-indigo-100/80 dark:hover:bg-indigo-500/20 text-[12px] font-semibold text-indigo-700 dark:text-indigo-300 inline-flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Quick Summary
                </button>
              </>
            )}

            {/* Compact Saved Views / Bookmarks Dropdown (eliminates multi-row chip clutter) */}
            {dashboard && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setBookmarksOpen((v) => !v)}
                  className={`px-3 py-1.5 rounded-xl border text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                    bookmarksOpen
                      ? 'border-indigo-300 dark:border-indigo-500/50 bg-indigo-50/70 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                      : 'border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-600 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <Bookmark className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Views</span>
                  {(dashboard.bookmarks?.length || 0) > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-indigo-100 dark:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-[10.5px] font-bold tabular-nums">
                      {dashboard.bookmarks!.length}
                    </span>
                  )}
                  <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${bookmarksOpen ? 'rotate-180' : ''}`} />
                </button>

                {bookmarksOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setBookmarksOpen(false)} />
                    <div className="absolute right-0 mt-2 w-72 rounded-2xl border border-slate-200/90 dark:border-slate-700/90 bg-white dark:bg-slate-900 shadow-xl shadow-slate-900/10 z-40 overflow-hidden wt-fade-up">
                      <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Saved View Snapshots
                        </span>
                        <span className="text-[10.5px] font-semibold text-slate-400">
                          {dashboard.bookmarks?.length || 0} saved
                        </span>
                      </div>
                      <div className="max-h-60 overflow-y-auto p-1.5 space-y-0.5">
                        {(dashboard.bookmarks || []).length === 0 ? (
                          <div className="px-3 py-4 text-center text-xs text-slate-400">
                            No saved views yet. Save your current tab &amp; filters below.
                          </div>
                        ) : (
                          (dashboard.bookmarks || []).map((bm) => (
                            <div
                              key={bm.id}
                              className="group flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  applyBookmark(bm);
                                  setBookmarksOpen(false);
                                }}
                                className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                              >
                                <Bookmark className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                                <span className="text-xs font-medium text-slate-700 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 truncate">
                                  {bm.name}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteBookmark(bm.id)}
                                title="Delete snapshot"
                                className="p-1 rounded-md text-slate-300 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 opacity-0 group-hover:opacity-100 transition-all cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                      <div className="p-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
                        <button
                          type="button"
                          onClick={() => {
                            setBookmarksOpen(false);
                            saveBookmark();
                          }}
                          className="w-full px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-white hover:bg-indigo-600 dark:hover:bg-indigo-400 text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" /> Save Current View
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            <button
              onClick={() => setDesignStudioOpen(true)}
              disabled={!dashboard}
              className="px-3 py-1.5 rounded-xl border border-purple-300/80 dark:border-purple-500/40 bg-purple-50 dark:bg-purple-500/15 hover:bg-purple-100 dark:hover:bg-purple-500/25 text-[12px] font-semibold text-purple-700 dark:text-purple-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 transition-all"
            >
              <Palette className="w-3.5 h-3.5" /> Design Studio
            </button>

            <button
              onClick={() => setAddCardOpen(true)}
              disabled={!dashboard}
              className="px-3 py-1.5 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800 text-[12px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 transition-all"
            >
              <Plus className="w-3.5 h-3.5" /> Add Visual
            </button>

            <button
              onClick={() => {
                setDeliverMsg('');
                setCreatedShare(null);
                setDeliverOpen(true);
              }}
              disabled={!dashboard}
              className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-indigo-500/25 hover:shadow-md hover:shadow-indigo-500/30 cursor-pointer disabled:opacity-40 transition-all"
            >
              <Send className="w-3.5 h-3.5" /> Deliver Report
            </button>
          </div>
        </div>

        {/* Second Row: Clean Segmented Page Navigation Bar (swipeable on mobile) */}
        {dashboard && (
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
            <div className="inline-flex items-center gap-1 bg-slate-100/80 dark:bg-slate-800/60 p-1 rounded-xl shrink-0">
              {dashboard.pages.map((p, idx) => (
                <button
                  key={p.id}
                  onClick={() => goToPage(idx)}
                  className={`px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition-all duration-200 cursor-pointer whitespace-nowrap ${
                    idx === activePageIdx
                      ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs ring-1 ring-slate-200/80 dark:ring-slate-700/80'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {p.name}
                </button>
              ))}
              <button
                onClick={addPage}
                title="Add a new report page"
                className="px-2.5 py-1.5 rounded-lg text-[12px] font-medium text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-white/60 dark:hover:bg-slate-900/50 cursor-pointer transition-all"
              >
                + Page
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Floating One-Click AI Summary Popover */}
      {summaryOpen && (
        <div className="rounded-2xl border border-[#509EE3]/30 bg-white dark:bg-slate-900 shadow-lg p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-extrabold text-[#509EE3] inline-flex items-center gap-1.5">
              <Bot className="w-4 h-4" /> One-Click AI Dashboard Summary
            </span>
            <button onClick={() => setSummaryOpen(false)} className="text-slate-400 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {summaryBusy ? (
            <div className="text-xs text-slate-400 animate-pulse">Synthesizing takeaways across dashboard cards...</div>
          ) : (
            aiSummary && (
              <ul className="space-y-1.5 text-xs text-[#3B3F4C] dark:text-slate-200 pl-4">
                {aiSummary.bullets.map((b, i) => (
                  <li key={i} className="list-disc">{b}</li>
                ))}
              </ul>
            )
          )}
        </div>
      )}

      {!dashboard && dashboards.length > 0 ? (
        // A dashboard exists and is still loading: show a skeleton, not "no dashboards"
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center text-xs text-slate-400 animate-pulse">
          Loading dashboard…
        </div>
      ) : !dashboard ? (
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center space-y-4">
          <LayoutDashboard className="w-10 h-10 text-[#509EE3] mx-auto opacity-80" />
          <div>
            <h3 className="text-base font-bold text-[#22242B] dark:text-white">No dashboards in this workspace yet</h3>
            <p className="text-xs text-[#696E7B] dark:text-slate-400 mt-1 max-w-md mx-auto">
              Generate an entire verified dashboard automatically with AI Autopilot, or explore your tables first.
            </p>
          </div>
          <div className="flex justify-center gap-2.5">
            <button
              onClick={() => onNavigate?.('autopilot')}
              className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> Auto-Build with AI Autopilot
            </button>
            <button
              onClick={createDashboard}
              className="px-4 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 text-xs font-semibold cursor-pointer"
            >
              Create Blank Dashboard
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Multi-Page Report Tabs are integrated cleanly into the Unified Command Bar above */}

          {/* Light, Luminous Animated Executive Page Hero Banner (Universal) */}
          {activePage && dashboard.pages.length > 1 && (() => {
            const pLower = activePage.name.toLowerCase();
            const HeroIcon =
              activePage.kind === 'landing'
                ? Compass
                : activePage.kind === 'details' || /detail|grid|table/.test(pLower)
                  ? Table2
                  : /demographic|map|geo|region/.test(pLower)
                    ? Globe2
                    : /landscape|state/.test(pLower)
                      ? MapPin
                      : /constituency|target|deep|profile/.test(pLower)
                        ? Target
                        : /overview|summary|executive/.test(pLower)
                          ? PieChart
                          : BarChart3;
            const heroTheme = CARD_THEMES[activePageIdx % CARD_THEMES.length];

            return (
              <div className="wt-fade-up wt-card-sheen group relative overflow-hidden rounded-2xl bg-gradient-to-br from-white via-slate-50/75 to-indigo-50/55 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/60 border border-slate-200/85 dark:border-slate-800 p-4 sm:px-6 sm:py-5 md:px-7 md:py-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-5 shadow-2xs hover:shadow-md hover:border-indigo-200/90 dark:hover:border-indigo-500/40 transition-all duration-300 print-card">
                {/* Soft pastel ambient glows */}
                <div className={`pointer-events-none absolute -left-12 -top-12 w-48 h-48 rounded-full ${heroTheme.glow} blur-3xl opacity-80`} />
                <div className="pointer-events-none absolute -right-14 -bottom-14 w-56 h-56 rounded-full bg-sky-400/10 blur-3xl opacity-80" />

                {/* Left: Animated Standalone Icon + Crisp Light Typography */}
                <div className="relative z-10 flex items-start gap-4 min-w-0 flex-1">
                  <div className="wt-icon-float shrink-0 mt-1 hidden sm:flex items-center justify-center">
                    <HeroIcon
                      className={`w-10 h-10 stroke-[1.75] ${heroTheme.iconColor} ${heroTheme.iconDrop} transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6`}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[10.5px] font-bold uppercase tracking-widest mb-2 ${heroTheme.pill}`}>
                      <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                      <span>{activePage.name}</span>
                    </div>
                    <h2 className="font-display text-xl md:text-[25px] font-extrabold tracking-tight text-slate-900 dark:text-white leading-tight">
                      {dashboard.name}
                    </h2>
                    {activePage.description && (
                      <p className="text-[13.5px] text-slate-600 dark:text-slate-300 mt-1.5 max-w-2xl leading-[1.6] font-normal">
                        {activePage.description}
                      </p>
                    )}
                  </div>
                </div>

                {/* Right: Clean Light Slicer Controls + Elevated Home Pill */}
                <div className="relative z-10 flex items-center gap-2.5 shrink-0 no-print flex-wrap w-full lg:w-auto justify-start lg:justify-end">
                  {activePage.slicers.slice(0, 2).map((sl) => {
                    const opts = slicerValues[sl.column] || [];
                    const key = `${sl.table}.${sl.column}`;
                    const cur = selectedFilters[key] || selectedFilters[sl.column] || (sl.defaultFirst && opts[0] ? opts[0] : 'ALL');
                    return (
                      <div
                        key={sl.id}
                        className="flex flex-col flex-1 sm:flex-initial bg-white/95 dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-700 hover:border-indigo-300 dark:hover:border-indigo-500/50 rounded-xl px-3.5 py-2 min-w-[160px] sm:min-w-[180px] shadow-2xs transition-all"
                      >
                        <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                          <Sliders className="w-3 h-3" /> {sl.label}
                        </span>
                        <div className="relative flex items-center mt-0.5">
                          <select
                            value={cur}
                            onChange={(e) => setSelectedFilters((prev) => ({ ...prev, [key]: e.target.value }))}
                            className="appearance-none w-full bg-transparent text-[13px] font-semibold text-slate-800 dark:text-white pr-6 focus:outline-none cursor-pointer"
                          >
                            {!sl.defaultFirst && (
                              <option value="ALL" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                                {sl.column.startsWith('__month__:') && opts[0]
                                  ? `All Months (MTD: ${formatMonthOption(opts[0])})`
                                  : `All ${sl.label} (${opts.length})`}
                              </option>
                            )}
                            {opts.map((o) => (
                              <option key={o} value={o} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
                                {sl.column.startsWith('__month__:') ? formatMonthOption(o) : o}
                              </option>
                            ))}
                          </select>
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-0" />
                        </div>
                      </div>
                    );
                  })}
                  {landingIdx >= 0 && activePageIdx !== landingIdx && (
                    <button
                      onClick={() => goToPage(landingIdx)}
                      title="Back to Landing Hub"
                      className="px-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 hover:bg-indigo-600 dark:hover:bg-indigo-500 border border-slate-200/90 dark:border-slate-700 hover:border-indigo-600 text-slate-700 dark:text-slate-200 hover:text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-2xs hover:shadow-md hover:shadow-indigo-500/20 hover:-translate-y-0.5 transition-all duration-200 cursor-pointer group/home"
                    >
                      <Home className="w-4 h-4 text-indigo-600 dark:text-indigo-400 group-hover/home:text-white transition-colors" />
                      <span>Home</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Landing Page: Executive Center-Aligned Navigation Hub */}
          {activePage?.kind === 'landing' && (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {dashboard.pages.map((p, idx) => {
                if (p.kind === 'landing') return null;
                const lower = p.name.toLowerCase();
                const PageIcon =
                  p.kind === 'details' || /detail|grid|table/.test(lower)
                    ? Table2
                    : /demographic|map|geo|region/.test(lower)
                      ? Globe2
                      : /landscape|state/.test(lower)
                        ? MapPin
                        : /constituency|target|deep|profile/.test(lower)
                          ? Target
                          : /overview|summary|executive/.test(lower)
                            ? PieChart
                            : BarChart3;

                const themes = [
                  {
                    iconColor: 'text-indigo-600 dark:text-indigo-400',
                    iconDrop: 'drop-shadow-[0_6px_14px_rgba(79,70,229,0.28)] group-hover:drop-shadow-[0_10px_20px_rgba(79,70,229,0.45)]',
                    glow: 'bg-indigo-400/15',
                    pill: 'bg-indigo-50 text-indigo-700 border-indigo-100/80 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/25',
                    hoverBorder: 'hover:border-indigo-300/90 dark:hover:border-indigo-500/50',
                    hoverShadow: 'hover:shadow-indigo-500/10',
                    accentText: 'group-hover:text-indigo-600 dark:group-hover:text-indigo-400',
                    ctaPill: 'bg-indigo-50 group-hover:bg-indigo-600 text-indigo-600 group-hover:text-white dark:bg-indigo-500/15 dark:text-indigo-300'
                  },
                  {
                    iconColor: 'text-emerald-600 dark:text-emerald-400',
                    iconDrop: 'drop-shadow-[0_6px_14px_rgba(5,150,105,0.28)] group-hover:drop-shadow-[0_10px_20px_rgba(5,150,105,0.45)]',
                    glow: 'bg-emerald-400/15',
                    pill: 'bg-emerald-50 text-emerald-700 border-emerald-100/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/25',
                    hoverBorder: 'hover:border-emerald-300/90 dark:hover:border-emerald-500/50',
                    hoverShadow: 'hover:shadow-emerald-500/10',
                    accentText: 'group-hover:text-emerald-600 dark:group-hover:text-emerald-400',
                    ctaPill: 'bg-emerald-50 group-hover:bg-emerald-600 text-emerald-600 group-hover:text-white dark:bg-emerald-500/15 dark:text-emerald-300'
                  },
                  {
                    iconColor: 'text-sky-600 dark:text-sky-400',
                    iconDrop: 'drop-shadow-[0_6px_14px_rgba(2,132,199,0.28)] group-hover:drop-shadow-[0_10px_20px_rgba(2,132,199,0.45)]',
                    glow: 'bg-sky-400/15',
                    pill: 'bg-sky-50 text-sky-700 border-sky-100/80 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/25',
                    hoverBorder: 'hover:border-sky-300/90 dark:hover:border-sky-500/50',
                    hoverShadow: 'hover:shadow-sky-500/10',
                    accentText: 'group-hover:text-sky-600 dark:group-hover:text-sky-400',
                    ctaPill: 'bg-sky-50 group-hover:bg-sky-600 text-sky-600 group-hover:text-white dark:bg-sky-500/15 dark:text-sky-300'
                  },
                  {
                    iconColor: 'text-violet-600 dark:text-violet-400',
                    iconDrop: 'drop-shadow-[0_6px_14px_rgba(124,58,237,0.28)] group-hover:drop-shadow-[0_10px_20px_rgba(124,58,237,0.45)]',
                    glow: 'bg-violet-400/15',
                    pill: 'bg-violet-50 text-violet-700 border-violet-100/80 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/25',
                    hoverBorder: 'hover:border-violet-300/90 dark:hover:border-violet-500/50',
                    hoverShadow: 'hover:shadow-violet-500/10',
                    accentText: 'group-hover:text-violet-600 dark:group-hover:text-violet-400',
                    ctaPill: 'bg-violet-50 group-hover:bg-violet-600 text-violet-600 group-hover:text-white dark:bg-violet-500/15 dark:text-violet-300'
                  },
                  {
                    iconColor: 'text-amber-500 dark:text-amber-400',
                    iconDrop: 'drop-shadow-[0_6px_14px_rgba(245,158,11,0.3)] group-hover:drop-shadow-[0_10px_20px_rgba(245,158,11,0.48)]',
                    glow: 'bg-amber-400/15',
                    pill: 'bg-amber-50 text-amber-700 border-amber-100/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/25',
                    hoverBorder: 'hover:border-amber-300/90 dark:hover:border-amber-500/50',
                    hoverShadow: 'hover:shadow-amber-500/10',
                    accentText: 'group-hover:text-amber-600 dark:group-hover:text-amber-400',
                    ctaPill: 'bg-amber-50 group-hover:bg-amber-500 text-amber-600 group-hover:text-white dark:bg-amber-500/15 dark:text-amber-300'
                  },
                  {
                    iconColor: 'text-rose-600 dark:text-rose-400',
                    iconDrop: 'drop-shadow-[0_6px_14px_rgba(225,29,72,0.28)] group-hover:drop-shadow-[0_10px_20px_rgba(225,29,72,0.45)]',
                    glow: 'bg-rose-400/15',
                    pill: 'bg-rose-50 text-rose-700 border-rose-100/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/25',
                    hoverBorder: 'hover:border-rose-300/90 dark:hover:border-rose-500/50',
                    hoverShadow: 'hover:shadow-rose-500/10',
                    accentText: 'group-hover:text-rose-600 dark:group-hover:text-rose-400',
                    ctaPill: 'bg-rose-50 group-hover:bg-rose-600 text-rose-600 group-hover:text-white dark:bg-rose-500/15 dark:text-rose-300'
                  }
                ];
                const theme = themes[(idx > 0 ? idx - 1 : idx) % themes.length];

                return (
                  <button
                    key={p.id}
                    onClick={() => goToPage(idx)}
                    style={{ animationDelay: `${idx * 65}ms` }}
                    className={`wt-fade-up wt-card-sheen group relative overflow-hidden text-center rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 px-6 py-7 shadow-2xs hover:shadow-xl ${theme.hoverShadow} ${theme.hoverBorder} hover:-translate-y-1.5 transition-all duration-300 cursor-pointer flex flex-col items-center`}
                  >
                    {/* Soft ambient color glow behind the icon */}
                    <div
                      className={`pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 w-36 h-28 rounded-full ${theme.glow} blur-2xl opacity-75 group-hover:opacity-100 group-hover:scale-125 transition-all duration-500`}
                    />

                    {/* Tinted visual count pill */}
                    <span className={`absolute top-4 right-4 z-10 text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${theme.pill}`}>
                      {p.cards.length} {p.cards.length === 1 ? 'visual' : 'visuals'}
                    </span>

                    {/* Standalone colored icon with smooth float + spring hover */}
                    <div
                      style={{ animationDelay: `${idx * 0.45}s` }}
                      className="wt-icon-float relative z-10 mb-4 mt-2 flex items-center justify-center"
                    >
                      <PageIcon
                        className={`w-11 h-11 stroke-[1.75] ${theme.iconColor} ${theme.iconDrop} transition-all duration-300 ease-out group-hover:scale-115 group-hover:-rotate-6`}
                      />
                    </div>

                    {/* Crisp Display Title */}
                    <div className={`relative z-10 font-display text-[16px] font-bold tracking-tight text-slate-900 dark:text-white ${theme.accentText} transition-colors`}>
                      {p.name}
                    </div>

                    {/* Clean, high-legibility description */}
                    <div className="relative z-10 text-[13px] font-normal text-slate-600 dark:text-slate-300/90 mt-2 leading-[1.6] line-clamp-3 max-w-[300px] flex-1">
                      {p.description || `Explore ${p.cards.length} interactive visuals and drill-through metrics.`}
                    </div>

                    {/* Interactive Explore footer with animated pill arrow */}
                    <div className="relative z-10 mt-5 pt-4 border-t border-slate-100 dark:border-slate-800/80 w-full flex items-center justify-center gap-2 text-[12.5px] font-semibold text-slate-700 dark:text-slate-200 transition-colors">
                      <span className={`${theme.accentText} transition-colors`}>Explore View</span>
                      <span className={`w-5 h-5 rounded-full flex items-center justify-center transition-all duration-300 ${theme.ctaPill}`}>
                        <ArrowRight className="w-3 h-3 transition-transform duration-300 group-hover:translate-x-0.5" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Executive Intelligence Brief & Strategic Recommendations (first page only) */}
          {dashboard.executiveSummary && (activePageIdx === 0 || activePage?.kind === 'landing') && (() => {
            const sentences = splitExecutiveSentences(dashboard.executiveSummary);
            const leadSentence = sentences[0] || dashboard.executiveSummary;
            const detailSentences = sentences.slice(1);
            const recStyles = [
              {
                Icon: TrendingUp,
                label: 'Priority 01',
                iconColor: 'text-indigo-600 dark:text-indigo-400',
                badge: 'bg-indigo-50 text-indigo-700 border-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/25',
                border: 'hover:border-indigo-300/90 dark:hover:border-indigo-500/45',
                glow: 'bg-indigo-500/10'
              },
              {
                Icon: Compass,
                label: 'Priority 02',
                iconColor: 'text-emerald-600 dark:text-emerald-400',
                badge: 'bg-emerald-50 text-emerald-700 border-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/25',
                border: 'hover:border-emerald-300/90 dark:hover:border-emerald-500/45',
                glow: 'bg-emerald-500/10'
              },
              {
                Icon: ShieldCheck,
                label: 'Priority 03',
                iconColor: 'text-sky-600 dark:text-sky-400',
                badge: 'bg-sky-50 text-sky-700 border-sky-100 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/25',
                border: 'hover:border-sky-300/90 dark:hover:border-sky-500/45',
                glow: 'bg-sky-500/10'
              }
            ];

            return (
              <div className="relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 p-6 md:p-7 shadow-2xs print-card wt-fade-up">
                {/* Subtle ambient top-right accent */}
                <div className="pointer-events-none absolute -top-16 -right-16 w-56 h-56 rounded-full bg-indigo-500/8 blur-3xl" />

                {/* Editorial Header */}
                <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800/80">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-indigo-600 dark:text-indigo-400">
                      <Sparkles className="w-3.5 h-3.5" /> Executive Intelligence Brief
                    </div>
                    <h3 className="font-display text-[17px] md:text-[18px] font-bold text-slate-900 dark:text-white mt-0.5 tracking-tight">
                      Key Findings &amp; Strategic Takeaways
                    </h3>
                  </div>
                  {dashboard.clientSubtitle && (
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/70 border border-slate-200/75 dark:border-slate-700/70 px-3 py-1 rounded-full">
                      {dashboard.clientSubtitle}
                    </span>
                  )}
                </div>

                {/* Lead Insight Highlight Callout */}
                <div className="relative z-10 mt-5 rounded-xl bg-gradient-to-r from-indigo-50/75 via-slate-50/60 to-transparent dark:from-indigo-950/35 dark:via-slate-900/50 dark:to-transparent border-l-[3px] border-indigo-500 px-5 py-4">
                  <p className="text-[14.5px] md:text-[15.5px] font-medium text-slate-800 dark:text-slate-100 leading-[1.75] max-w-4xl">
                    {highlightMetrics(leadSentence)}
                  </p>
                </div>

                {/* Supporting Key Findings (scannable bullets instead of wall of text) */}
                {detailSentences.length > 0 && (
                  <div className="relative z-10 mt-4 grid md:grid-cols-2 gap-3">
                    {detailSentences.map((sentence, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-950/45 border border-slate-100 dark:border-slate-800/70 px-4 py-3"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0 mt-1" />
                        <p className="text-[13.5px] text-slate-700 dark:text-slate-200 leading-[1.65]">
                          {highlightMetrics(sentence)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Strategic Recommendations Section */}
                {dashboard.recommendations && dashboard.recommendations.length > 0 && (
                  <div className="relative z-10 mt-6 pt-5 border-t border-slate-100 dark:border-slate-800/80">
                    <div className="flex items-center gap-2 mb-3.5">
                      <Lightbulb className="w-4 h-4 text-amber-500" />
                      <span className="font-display text-[13.5px] font-bold text-slate-900 dark:text-white tracking-tight">
                        Recommended Actions
                      </span>
                    </div>
                    <div className="grid md:grid-cols-3 gap-4">
                      {dashboard.recommendations.map((rec, i) => {
                        const style = recStyles[i % recStyles.length];
                        const RecIcon = style.Icon;
                        return (
                          <div
                            key={i}
                            className={`group relative overflow-hidden rounded-xl bg-white dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 ${style.border} p-4.5 shadow-2xs hover:shadow-md hover:-translate-y-0.5 transition-all duration-300 flex flex-col`}
                          >
                            <div className={`pointer-events-none absolute -top-8 -right-8 w-24 h-24 rounded-full ${style.glow} blur-2xl opacity-70 group-hover:opacity-100 transition-opacity`} />
                            <div className="relative z-10 flex items-center justify-between gap-2 mb-3">
                              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${style.badge}`}>
                                {style.label}
                              </span>
                              <RecIcon className={`w-5 h-5 stroke-[1.9] ${style.iconColor} transition-transform duration-300 group-hover:scale-110`} />
                            </div>
                            <p className="relative z-10 text-[13.5px] leading-[1.68] text-slate-700 dark:text-slate-200 font-normal">
                              {highlightMetrics(rec)}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Slicers & What-If Sliders */}
          {drillNote && activePage?.kind === 'details' && (
            <div className="rounded-xl px-4 py-2 bg-[#EEF6FC] dark:bg-sky-500/10 border border-[#509EE3]/30 text-xs text-[#2C6FA8] dark:text-sky-300 flex items-center justify-between gap-3 no-print">
              <span>{drillNote}</span>
            </div>
          )}

          {activePage && activePage.kind !== 'landing' && (activePage.slicers.length > 0 || activePage.whatIfParams.length > 0 || hasActiveFilters || activePage.kind === 'details') && (
            <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 flex flex-wrap items-center gap-5 shadow-2xs no-print">
              {activePage.kind === 'details' && (
                <button
                  onClick={() => {
                    setSelectedFilters({});
                    setCrossFilter(null);
                    setDrillNote('');
                  }}
                  className="px-3 py-1 rounded-lg bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Show All Data
                </button>
              )}
              {crossFilter && detailsIdx >= 0 && activePageIdx !== detailsIdx && (
                <button
                  onClick={() => drillThrough({ column: crossFilter.col, value: crossFilter.val })}
                  className="px-3 py-1 rounded-lg border border-[#509EE3] text-[#509EE3] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer hover:bg-[#EEF6FC]"
                >
                  <ChevronRight className="w-3.5 h-3.5" /> Drill through: {dashboard.pages[detailsIdx].name} ({crossFilter.val})
                </button>
              )}
              {(() => {
                const allPageSlicers = activePage.slicers || [];
                const extraSlicers = allPageSlicers.slice(5);
                const hasActiveExtra = extraSlicers.some((sl) => {
                  const key = `${sl.table}.${sl.column}`;
                  const v = selectedFilters[key] || selectedFilters[sl.column];
                  return Boolean(v && v !== 'ALL');
                });
                const visibleSlicers = showAllSlicers || hasActiveExtra ? allPageSlicers : allPageSlicers.slice(0, 5);
                return (
                  <>
                    {visibleSlicers.map((sl) => {
                      const opts = slicerValues[sl.column] || [];
                      const isMonthSlicer = sl.column.startsWith('__month__:');
                      const key = `${sl.table}.${sl.column}`;
                      const cur = selectedFilters[key] || selectedFilters[sl.column] || 'ALL';
                      return (
                        <div key={sl.id} className="flex items-center gap-2 flex-wrap">
                          <span className="text-[11px] font-bold uppercase text-[#696E7B]">{sl.label}:</span>
                          {sl.type === 'pills' && opts.length <= 6 && !isMonthSlicer ? (
                            <div className="flex items-center gap-1 flex-wrap">
                              {['ALL', ...opts].map((o) => (
                                <button
                                  key={o}
                                  onClick={() => setSelectedFilters((prev) => ({ ...prev, [key]: o }))}
                                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition ${
                                    cur === o
                                      ? 'bg-[#509EE3] text-white border-[#509EE3]'
                                      : 'bg-[#F9FBFC] dark:bg-slate-950 border-[#D8E0EA] dark:border-slate-700 text-[#4C5773] dark:text-slate-300'
                                  }`}
                                >
                                  {o === 'ALL' ? 'All' : o}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <select
                              value={cur}
                              onChange={(e) => setSelectedFilters((prev) => ({ ...prev, [key]: e.target.value }))}
                              className="px-2.5 py-1 rounded-lg text-xs bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 font-medium text-[#22242B] dark:text-slate-100 max-w-[185px]"
                            >
                              {!sl.defaultFirst && (
                                <option value="ALL">
                                  {isMonthSlicer
                                    ? opts[0]
                                      ? `All Months (MTD: ${formatMonthOption(opts[0])})`
                                      : 'All Months'
                                    : `All ${sl.label}`}
                                </option>
                              )}
                              {opts.map((o) => (
                                <option key={o} value={o}>
                                  {isMonthSlicer ? formatMonthOption(o) : o}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      );
                    })}
                    {extraSlicers.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAllSlicers((prev) => !prev)}
                        className="px-2.5 py-1 rounded-full text-[11px] font-bold border border-[#509EE3]/40 bg-[#EEF6FC] dark:bg-sky-500/10 text-[#2C6FA8] dark:text-sky-300 hover:bg-[#509EE3] hover:text-white transition cursor-pointer"
                      >
                        {showAllSlicers || hasActiveExtra ? 'Fewer Filters' : `+ More Filters (${extraSlicers.length})`}
                      </button>
                    )}
                    {dashboard.pages.filter((p) => p.kind !== 'landing').length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSyncFiltersAcrossPages((prev) => !prev)}
                        title="Sync active filter selections across all dashboard pages"
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition cursor-pointer ${
                          syncFiltersAcrossPages
                            ? 'border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-[#D8E0EA] dark:border-slate-700 bg-[#F9FBFC] dark:bg-slate-950 text-[#696E7B]'
                        }`}
                      >
                        {syncFiltersAcrossPages ? '✓ Synced Across Pages' : 'Per-Page Filters'}
                      </button>
                    )}
                  </>
                );
              })()}

              {activePage.whatIfParams.map((wi) => (
                <div key={wi.id} className="flex items-center gap-2 pl-3 border-l border-[#E8EDF3] dark:border-slate-700">
                  <Sliders className="w-3.5 h-3.5 text-[#509EE3]" />
                  <span className="text-[11px] font-bold uppercase text-[#696E7B]">{wi.label}:</span>
                  <input
                    type="range"
                    min={wi.min}
                    max={wi.max}
                    step={wi.step}
                    value={whatIfPct}
                    onChange={(e) => setWhatIfPct(Number(e.target.value))}
                    className="w-24 accent-[#509EE3]"
                  />
                  <span className="text-xs font-extrabold text-[#509EE3] w-10">
                    {whatIfPct > 0 ? `+${whatIfPct}` : whatIfPct}%
                  </span>
                </div>
              ))}

              {hasActiveFilters && (
                <button
                  onClick={() => {
                    setSelectedFilters({});
                    setCrossFilter(null);
                    setWhatIfPct(0);
                  }}
                  className="ml-auto px-3 py-1 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/40 text-amber-700 dark:text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FilterX className="w-3.5 h-3.5" />
                  {crossFilter ? `Clear (${crossFilter.col}=${crossFilter.val})` : 'Reset'}
                </button>
              )}
            </div>
          )}

          {/* Empty Tab State */}
          {activePage?.kind === 'landing' ? null : (activePage?.cards || []).length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#D8E0EA] dark:border-slate-800 bg-white dark:bg-slate-900/50 p-12 text-center space-y-3">
              <BarChart3 className="w-9 h-9 text-[#509EE3] mx-auto opacity-75" />
              <h3 className="text-sm font-bold text-[#22242B] dark:text-white">This dashboard tab has no visuals yet</h3>
              <p className="text-xs text-[#696E7B] dark:text-slate-400 max-w-md mx-auto">
                Click <strong>+ Add Visual</strong> to pick a saved exploration, open <strong>Explore</strong> to build charts with WonderBot, or run <strong>AI Autopilot</strong> to populate an entire multi-page report automatically.
              </p>
              <div className="flex justify-center gap-2 pt-1">
                <button
                  onClick={() => onNavigate?.('autopilot')}
                  className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Run 5-Stage AI Autopilot
                </button>
                <button
                  onClick={() => onNavigate?.('explore')}
                  className="px-4 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold cursor-pointer"
                >
                  Open Explore Studio
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-12 gap-3.5 sm:gap-5 items-stretch">
              {(activePage?.cards || []).map((card, cardIdx) => {
                const q = card.questionId ? questions.find((x) => x.id === card.questionId) : undefined;
                const res = cardResults[card.id];
                const colSpanClass =
                  card.w <= 3
                    ? 'col-span-12 sm:col-span-6 lg:col-span-3'
                    : card.w <= 4
                      ? 'col-span-12 sm:col-span-6 lg:col-span-4'
                      : card.w <= 6
                        ? 'col-span-12 lg:col-span-6'
                        : card.w <= 8
                          ? 'col-span-12 lg:col-span-8'
                          : 'col-span-12';

                const chartType = card.overrideChartConfig?.chartType || q?.chartConfig.chartType;
                const isKpiCard = chartType === 'kpi' || chartType === 'gauge';
                const cardTitle = card.title || q?.chartConfig.title || q?.name || 'Visual';
                const CardIcon = pickCardIcon(cardTitle, chartType);
                const theme = CARD_THEMES[cardIdx % CARD_THEMES.length];
                const cardFormat = card.overrideChartConfig?.format || {};

                return (
                  <div
                    key={card.id}
                    draggable
                    onDragStart={() => setDragCardId(card.id)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragCardId && dragCardId !== card.id) {
                        reorderCards(dragCardId, card.id);
                      }
                      setDragCardId(null);
                    }}
                    onDragEnd={() => setDragCardId(null)}
                    style={{
                      animationDelay: `${Math.min(cardIdx * 45, 360)}ms`,
                      ...(cardFormat.bgColor ? { backgroundColor: cardFormat.bgColor } : {}),
                      ...(cardFormat.borderColor ? { borderColor: cardFormat.borderColor } : {})
                    }}
                    className={`${colSpanClass} wt-fade-up ${isKpiCard ? 'wt-card-sheen' : ''} group/card relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 p-5 flex flex-col shadow-2xs hover:shadow-xl ${theme.hoverShadow} ${theme.hoverBorder} ${isKpiCard ? 'hover:-translate-y-1' : ''} transition-all duration-300 print-card ${
                      dragCardId === card.id ? 'opacity-60 ring-2 ring-indigo-500' : ''
                    }`}
                  >
                    {/* Soft ambient color glow */}
                    <div
                      className={`pointer-events-none absolute -top-10 ${isKpiCard ? 'left-1/2 -translate-x-1/2' : '-right-12'} w-36 h-36 rounded-full ${theme.glow} blur-2xl opacity-75 group-hover/card:opacity-100 group-hover/card:scale-125 transition-all duration-500`}
                    />

                    {/* Card Header with Standalone Colored Animated React Icon */}
                    {isKpiCard ? (
                      <div className="relative z-10 flex flex-col items-center text-center mb-3 pt-1">
                        {/* Subtle Hover-Reveal Action Controls pinned top-right so header stays dead-center */}
                        <div className="absolute -top-1.5 -right-1.5 flex items-center gap-1 opacity-30 group-hover/card:opacity-100 focus-within:opacity-100 transition-opacity duration-200 no-print">
                          <GripVertical className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 cursor-grab mr-0.5" />
                          <button
                            type="button"
                            onClick={() => setFormatCardId((prev) => (prev === card.id ? null : card.id))}
                            title="Format Visual (Power BI Style)"
                            className={`p-1 rounded-lg border cursor-pointer transition-colors ${
                              formatCardId === card.id
                                ? 'border-indigo-400 bg-indigo-50 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-indigo-600 hover:border-indigo-300'
                            }`}
                          >
                            <Palette className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => cycleCardWidth(card.id)}
                            title="Resize width"
                            className="px-1.5 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-500 hover:text-indigo-600 hover:border-indigo-300 cursor-pointer transition-colors tabular-nums"
                          >
                            {card.w}/12
                          </button>
                          <button
                            onClick={() => removeCard(card.id)}
                            title="Remove"
                            className="p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-rose-600 hover:border-rose-300 cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>

                        <div style={{ animationDelay: `${cardIdx * 0.4}s` }} className="wt-icon-float mb-2.5 mt-1">
                          <CardIcon
                            className={`w-9 h-9 stroke-[1.8] ${theme.iconColor} ${theme.iconDrop} transition-all duration-300 group-hover/card:scale-115 group-hover/card:-rotate-6`}
                          />
                        </div>
                        <h3 className="font-display text-[15.5px] font-bold tracking-tight text-slate-900 dark:text-white leading-snug px-4">
                          {cardTitle}
                        </h3>
                        {(() => {
                          const isTimeIntel = /\b(mtd|mom|month.to.date|month.over.month)\b/i.test(cardTitle);
                          const monthSl = activePage?.slicers.find((s) => s.column.startsWith('__month__:'));
                          const monthKey = monthSl ? `${monthSl.table}.${monthSl.column}` : '';
                          const chosenMonth = monthSl ? (selectedFilters[monthKey] || selectedFilters[monthSl.column] || 'ALL') : 'ALL';
                          const latestMonth = monthSl ? (slicerValues[monthSl.column]?.[0] || '') : '';
                          const activePills: string[] = [];
                          if (isTimeIntel) {
                            const eff = chosenMonth !== 'ALL' ? chosenMonth : latestMonth;
                            if (eff) activePills.push(`As of ${formatMonthOption(eff)}`);
                          } else if (chosenMonth !== 'ALL') {
                            activePills.push(formatMonthOption(chosenMonth));
                          }
                          for (const [k, v] of Object.entries(selectedFilters)) {
                            if (!v || v === 'ALL' || k.includes('__month__:')) continue;
                            activePills.push(v);
                          }
                          if (crossFilter) activePills.push(crossFilter.val);
                          if (activePills.length === 0) return null;
                          return (
                            <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-500/30">
                              {activePills.slice(0, 3).join(' · ')}
                            </span>
                          );
                        })()}
                        {(q?.chartConfig.subtitle || q?.description) && (
                          <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1 leading-snug line-clamp-2 max-w-[260px]">
                            {q?.chartConfig.subtitle || q?.description}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="relative z-10 flex items-start justify-between gap-3 mb-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="shrink-0 mt-0.5">
                            <CardIcon
                              className={`w-5 h-5 stroke-[1.9] ${theme.iconColor} ${theme.iconDrop} transition-all duration-300 group-hover/card:scale-110 group-hover/card:-rotate-6`}
                            />
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-white leading-snug truncate">
                              {cardTitle}
                            </h3>
                            {(q?.chartConfig.subtitle || q?.description) && (
                              <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug line-clamp-1">
                                {q?.chartConfig.subtitle || q?.description}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Subtle Hover-Reveal Action Controls */}
                        <div className="flex items-center gap-1 shrink-0 opacity-30 group-hover/card:opacity-100 focus-within:opacity-100 transition-opacity duration-200 no-print">
                          <GripVertical className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 cursor-grab mr-0.5" />
                          <button
                            type="button"
                            onClick={() => setFormatCardId((prev) => (prev === card.id ? null : card.id))}
                            title="Format Visual (Power BI Style)"
                            className={`p-1 rounded-lg border cursor-pointer transition-colors ${
                              formatCardId === card.id
                                ? 'border-indigo-400 bg-indigo-50 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-indigo-600 hover:border-indigo-300'
                            }`}
                          >
                            <Palette className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => cycleCardWidth(card.id)}
                            title="Resize width"
                            className="px-1.5 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-500 hover:text-indigo-600 hover:border-indigo-300 cursor-pointer transition-colors tabular-nums"
                          >
                            {card.w}/12
                          </button>
                          {q && res && (
                            <button
                              onClick={() => setFocusCard({ cardId: card.id, title: cardTitle, question: q, result: res })}
                              title="Expand"
                              className="p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-indigo-600 hover:border-indigo-300 cursor-pointer transition-colors"
                            >
                              <Maximize2 className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            onClick={() => removeCard(card.id)}
                            title="Remove"
                            className="p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-rose-600 hover:border-rose-300 cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}

                    {formatCardId === card.id && q && (
                      <div className="mb-3 p-3 rounded-xl bg-[#F7F9FC] dark:bg-slate-950 border border-[#509EE3]/30 grid sm:grid-cols-4 gap-2 text-[11px] no-print">
                        <label className="space-y-1">
                          <span className="font-bold text-[#696E7B]">Visual Type</span>
                          <select
                            value={card.overrideChartConfig?.chartType || q.chartConfig.chartType}
                            onChange={(e) => updateCardFormat(card.id, { chartType: e.target.value as ChartType })}
                            className="w-full px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
                          >
                            {(['bar', 'bar_horizontal', 'bar_stacked', 'line', 'area', 'combo', 'donut', 'pie', 'treemap', 'map', 'decomp_tree', 'small_multiples', 'kpi', 'multi_kpi', 'cards', 'table'] as ChartType[]).map((ct) => (
                              <option key={ct} value={ct}>{ct}</option>
                            ))}
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="font-bold text-[#696E7B]">Palette</span>
                          <select
                            value={card.overrideChartConfig?.palette || q.chartConfig.palette}
                            onChange={(e) => updateCardFormat(card.id, { palette: e.target.value as ColorPaletteId })}
                            className="w-full px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
                          >
                            {(['powerbi', 'metabase', 'tableau', 'emerald', 'midnight', 'sunset', 'corporate'] as ColorPaletteId[]).map((pal) => (
                              <option key={pal} value={pal}>{pal}</option>
                            ))}
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="font-bold text-[#696E7B]">Card Background</span>
                          <div className="flex items-center gap-1">
                            <input
                              type="color"
                              value={cardFormat.bgColor || '#ffffff'}
                              onChange={(e) => updateCardFormat(card.id, { bgColor: e.target.value })}
                              className="h-7 w-10 rounded cursor-pointer"
                            />
                            {cardFormat.bgColor && (
                              <button type="button" onClick={() => updateCardFormat(card.id, { bgColor: '' })} className="text-[10px] text-rose-500 cursor-pointer">
                                Reset
                              </button>
                            )}
                          </div>
                        </label>
                        <label className="space-y-1">
                          <span className="font-bold text-[#696E7B]">Border Accent</span>
                          <div className="flex items-center gap-1">
                            <input
                              type="color"
                              value={cardFormat.borderColor || '#509EE3'}
                              onChange={(e) => updateCardFormat(card.id, { borderColor: e.target.value })}
                              className="h-7 w-10 rounded cursor-pointer"
                            />
                            {cardFormat.borderColor && (
                              <button type="button" onClick={() => updateCardFormat(card.id, { borderColor: '' })} className="text-[10px] text-rose-500 cursor-pointer">
                                Reset
                              </button>
                            )}
                          </div>
                        </label>
                      </div>
                    )}

                    <div className="flex-1 overflow-hidden">
                      {q && res ? (
                        <VisualRenderer
                          config={{ ...q.chartConfig, ...(card.overrideChartConfig || {}) }}
                          rows={res.rows}
                          columns={res.columns}
                          darkMode={darkMode}
                          height="auto"
                          whatIfPercent={whatIfPct}
                          focusValues={Object.values(selectedFilters).filter((v) => v && v !== 'ALL')}
                          onDataClick={(field, value) => {
                            setCrossFilter((prev) =>
                              prev && prev.col === field && prev.val === value ? null : { col: field, val: value }
                            );
                          }}
                        />
                      ) : (
                        <div className="h-36 flex items-center justify-center text-xs text-slate-400">
                          {loadingCards ? 'Querying DuckDB...' : 'No data'}
                        </div>
                      )}
                    </div>

                    {card.drillFilter && detailsIdx >= 0 && activePageIdx !== detailsIdx && (
                      <button
                        onClick={() => drillThrough(card.drillFilter!)}
                        className={`relative z-10 mt-3 ${isKpiCard ? 'self-center' : 'self-start'} px-3 py-1 rounded-full border text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all no-print ${theme.pill}`}
                      >
                        <Table2 className="w-3.5 h-3.5" />
                        <span>View details ({card.drillFilter.value})</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}

                    {q?.calculation && (
                      <button
                        type="button"
                        onClick={() => setLineage({ title: q.name, calc: q.calculation! })}
                        title={`Certified metric: ${q.calculation.formula}`}
                        className={`relative z-10 mt-2 ${isKpiCard ? 'self-center' : 'self-start'} inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold cursor-pointer no-print ${
                          q.calculation.status === 'validated'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                            : 'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900'
                        }`}
                      >
                        <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                        {q.calculation.status === 'validated' ? 'Certified' : 'Certified (warnings)'} · Why this number?
                      </button>
                    )}

                    {/* The saved insight describes the unfiltered data, so hide it while filters are applied */}
                    {q?.aiInsight && !hasActiveFilters && (
                      <div className={`relative z-10 mt-3.5 rounded-xl bg-slate-50/85 dark:bg-slate-950/55 border border-slate-100 dark:border-slate-800/80 px-3.5 py-2.5 flex items-start gap-2 text-[12px] leading-[1.6] text-slate-600 dark:text-slate-300 ${isKpiCard ? 'text-center justify-center' : ''}`}>
                        <Sparkles className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${theme.iconColor}`} />
                        <p className="min-w-0">
                          {highlightMetrics(q.aiInsight)}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* CALCULATION LINEAGE — "Why is this number displayed?" */}
      {lineage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label="Calculation lineage" onClick={() => setLineage(null)}>
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs text-slate-700 dark:text-slate-200" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Certified metric</div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">{lineage.calc.metricName}</h2>
                <div className="text-slate-500">Shown as "{lineage.title}"</div>
              </div>
              <button type="button" onClick={() => setLineage(null)} aria-label="Close" className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1.5">
              <dt className="font-semibold">Formula</dt><dd className="font-mono break-words">{lineage.calc.formula}</dd>
              <dt className="font-semibold">Mandatory filters</dt><dd>{lineage.calc.mandatoryFilters.join('; ') || 'None'}</dd>
              <dt className="font-semibold">Source tables</dt><dd>{lineage.calc.sourceTables.join(', ')}</dd>
              <dt className="font-semibold">Source columns</dt><dd>{lineage.calc.sourceColumns.join(', ') || '—'}</dd>
              <dt className="font-semibold">Grain</dt><dd>{lineage.calc.grain}</dd>
              <dt className="font-semibold">Status</dt><dd>{lineage.calc.status}{lineage.calc.validations.length > 0 ? ` — ${lineage.calc.validations.map((v) => v.detail || v.id).join('; ')}` : ' — all validation rules passed'}</dd>
              <dt className="font-semibold">Definition version</dt><dd className="font-mono">{lineage.calc.definitionVersion} (engine {lineage.calc.engineVersion})</dd>
              <dt className="font-semibold">Computed</dt><dd>{new Date(lineage.calc.computedAt).toLocaleString()} · {lineage.calc.durationMs} ms</dd>
            </dl>
            <div>
              <div className="font-semibold mb-1">SQL (dashboard slicers are applied on top of this)</div>
              <pre className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 font-mono text-[11px]">{lineage.calc.sql}</pre>
            </div>
          </div>
        </div>
      )}

      {/* DELIVER TO CLIENT MODAL — Executive Light & Dark Suite */}
      {deliverOpen && dashboard && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeliverOpen(false);
          }}
        >
          <div className="wt-fade-up relative w-full max-w-4xl rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xl shadow-slate-900/15 overflow-hidden my-8">
            {/* Soft luminous modal header */}
            <div className="relative overflow-hidden bg-gradient-to-r from-slate-50/90 via-white to-indigo-50/60 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/50 border-b border-slate-100 dark:border-slate-800 px-7 py-5 flex items-center justify-between gap-4">
              <div className="pointer-events-none absolute -left-10 -top-10 w-40 h-40 rounded-full bg-indigo-400/12 blur-2xl" />
              <div className="relative z-10 flex items-center gap-3.5">
                <div className="wt-icon-float shrink-0">
                  <Send className="w-7 h-7 stroke-[1.85] text-indigo-600 dark:text-indigo-400 drop-shadow-[0_4px_10px_rgba(79,70,229,0.28)]" />
                </div>
                <div>
                  <h2 className="font-display text-lg md:text-xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-snug">
                    Deliver Finished Analysis
                  </h2>
                  <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Choose a client-ready delivery format — works 100% offline or hosted online.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setDeliverOpen(false)}
                aria-label="Close delivery modal"
                className="relative z-10 w-8 h-8 rounded-full bg-white/90 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 flex items-center justify-center cursor-pointer transition-all"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 md:p-7 space-y-5">
              {deliverMsg && (
                <div className="wt-fade-up px-4 py-3 rounded-xl bg-emerald-50/90 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 text-[13px] font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>{deliverMsg}</span>
                </div>
              )}

              <div className="grid md:grid-cols-2 gap-4">
                {/* 1. Offline Interactive HTML */}
                <div className="group relative overflow-hidden rounded-2xl border border-indigo-200/75 dark:border-indigo-500/30 bg-gradient-to-br from-white via-white to-indigo-50/45 dark:from-slate-900 dark:to-indigo-950/30 p-5 flex flex-col justify-between shadow-2xs hover:shadow-lg hover:shadow-indigo-500/8 hover:border-indigo-300 dark:hover:border-indigo-500/50 hover:-translate-y-0.5 transition-all duration-300">
                  <div className="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-indigo-400/12 blur-2xl" />
                  <div className="relative z-10 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <FileCode2 className="w-6 h-6 stroke-[1.85] text-indigo-600 dark:text-indigo-400 drop-shadow-[0_3px_8px_rgba(79,70,229,0.25)] transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6 shrink-0" />
                        <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                          Offline Interactive HTML
                        </h3>
                      </div>
                      <span className="text-[10.5px] px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-300 font-bold whitespace-nowrap">
                        100% Offline
                      </span>
                    </div>
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-300 leading-[1.6]">
                      Single interactive HTML report with bundled charts, live slicers, cross-filtering, What-If sliders, and tabs. Double-click in any browser.
                    </p>
                    <div className="space-y-2 pt-1">
                      <input
                        value={htmlClientName}
                        onChange={(e) => setHtmlClientName(e.target.value)}
                        placeholder="Client Name for Header (optional)"
                        className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 transition"
                      />
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
                        <input
                          type="password"
                          value={htmlPassword}
                          onChange={(e) => setHtmlPassword(e.target.value)}
                          placeholder="Optional AES-256 Password Lock"
                          className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/15 transition"
                        />
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={exportOfflineHtml}
                    className="relative z-10 mt-4 w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-[12.5px] font-semibold shadow-sm shadow-indigo-500/25 hover:shadow-md hover:shadow-indigo-500/30 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                  >
                    <FileCode2 className="w-4 h-4" /> Download Interactive HTML Report
                  </button>
                </div>

                {/* 2. Executive Office & PDF Pack */}
                <div className="group relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 p-5 flex flex-col justify-between shadow-2xs hover:shadow-lg hover:shadow-emerald-500/8 hover:border-emerald-300/90 dark:hover:border-emerald-500/45 hover:-translate-y-0.5 transition-all duration-300">
                  <div className="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-emerald-400/12 blur-2xl" />
                  <div className="relative z-10 space-y-3">
                    <div className="flex items-center gap-2.5">
                      <FileSpreadsheet className="w-6 h-6 stroke-[1.85] text-emerald-600 dark:text-emerald-400 drop-shadow-[0_3px_8px_rgba(5,150,105,0.25)] transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6 shrink-0" />
                      <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                        Executive PDF &amp; Office Pack
                      </h3>
                    </div>
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-300 leading-[1.6]">
                      Export a print-ready Executive PDF, a multi-sheet Excel workbook with cleaned data, or a ready-to-present PowerPoint deck.
                    </p>
                  </div>
                  <div className="relative z-10 flex flex-col gap-2 mt-4">
                    <button
                      onClick={() => {
                        setDeliverOpen(false);
                        setTimeout(() => window.print(), 250);
                      }}
                      className="w-full py-2.5 px-3.5 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-[12.5px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-all"
                    >
                      <Printer className="w-4 h-4 text-slate-600 dark:text-slate-300" /> Print / Save Executive PDF
                    </button>
                    <button
                      onClick={exportExcel}
                      className="w-full py-2.5 px-3.5 rounded-xl border border-emerald-200/90 dark:border-emerald-500/35 bg-emerald-50/80 dark:bg-emerald-500/15 hover:bg-emerald-600 hover:border-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-all"
                    >
                      <FileSpreadsheet className="w-4 h-4" /> Download Multi-Sheet Excel (.xlsx)
                    </button>
                    <button
                      onClick={exportPptx}
                      className="w-full py-2.5 px-3.5 rounded-xl border border-amber-200/90 dark:border-amber-500/35 bg-amber-50/80 dark:bg-amber-500/15 hover:bg-amber-500 hover:border-amber-500 text-amber-800 dark:text-amber-300 hover:text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-all"
                    >
                      <Presentation className="w-4 h-4" /> Export PowerPoint Deck (.pptx)
                    </button>
                  </div>
                </div>

                {/* 3. Portable Project Archive */}
                <div className="group relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 p-5 flex flex-col justify-between shadow-2xs hover:shadow-lg hover:shadow-violet-500/8 hover:border-violet-300/90 dark:hover:border-violet-500/45 hover:-translate-y-0.5 transition-all duration-300">
                  <div className="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-violet-400/12 blur-2xl" />
                  <div className="relative z-10 space-y-2.5">
                    <div className="flex items-center gap-2.5">
                      <Package className="w-6 h-6 stroke-[1.85] text-violet-600 dark:text-violet-400 drop-shadow-[0_3px_8px_rgba(124,58,237,0.25)] transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6 shrink-0" />
                      <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                        Portable Project Archive
                      </h3>
                    </div>
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-300 leading-[1.6]">
                      Packages all tables, relationships, semantic metrics, queries, and dashboards into one reusable .wtbi.json archive file.
                    </p>
                  </div>
                  <button
                    onClick={exportProjectArchive}
                    className="relative z-10 mt-4 w-full py-2.5 rounded-xl border border-violet-200/90 dark:border-violet-500/35 bg-violet-50/80 dark:bg-violet-500/15 hover:bg-violet-600 hover:border-violet-600 text-violet-800 dark:text-violet-300 hover:text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-all"
                  >
                    <Package className="w-4 h-4" /> Export Client Project Bundle
                  </button>
                </div>

                {/* 4. Live Portal Link & Embed */}
                <div className="group relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 p-5 flex flex-col justify-between shadow-2xs hover:shadow-lg hover:shadow-sky-500/8 hover:border-sky-300/90 dark:hover:border-sky-500/45 hover:-translate-y-0.5 transition-all duration-300">
                  <div className="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-sky-400/12 blur-2xl" />
                  <div className="relative z-10 space-y-3">
                    <div className="flex items-center gap-2.5">
                      <Share2 className="w-6 h-6 stroke-[1.85] text-sky-600 dark:text-sky-400 drop-shadow-[0_3px_8px_rgba(2,132,199,0.25)] transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6 shrink-0" />
                      <h3 className="font-display text-[15px] font-bold text-slate-900 dark:text-white tracking-tight">
                        Live Portal Link &amp; Embed
                      </h3>
                    </div>
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-300 leading-[1.6]">
                      Generate a private white-labeled share URL and iframe embed snippet with optional password and expiry.
                    </p>
                    <div className="grid grid-cols-2 gap-2.5">
                      <input
                        type="password"
                        value={sharePassword}
                        onChange={(e) => setSharePassword(e.target.value)}
                        placeholder="Optional Password"
                        className="px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-500/15 transition"
                      />
                      <div className="relative">
                        <input
                          type="number"
                          value={shareExpiry}
                          onChange={(e) => setShareExpiry(Number(e.target.value))}
                          placeholder="30"
                          className="w-full pl-3 pr-12 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 tabular-nums focus:outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-500/15 transition"
                        />
                        <span className="pointer-events-none absolute right-3 top-2.5 text-[11px] font-medium text-slate-400">days</span>
                      </div>
                    </div>
                  </div>
                  <div className="relative z-10 mt-4 space-y-2.5">
                    <button
                      onClick={createLiveShareLink}
                      className="w-full py-2.5 rounded-xl border border-sky-200/90 dark:border-sky-500/35 bg-sky-50/80 dark:bg-sky-500/15 hover:bg-sky-600 hover:border-sky-600 text-sky-800 dark:text-sky-300 hover:text-white text-[12.5px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-all"
                    >
                      <Share2 className="w-4 h-4" /> Generate Live Share Link
                    </button>
                    {createdShare && (
                      <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-sky-200/80 dark:border-sky-500/30 flex items-center justify-between gap-2 text-[11.5px]">
                        <code className="text-sky-700 dark:text-sky-300 font-medium truncate">
                          {`${window.location.origin}/share/${createdShare.token}`}
                        </code>
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(`${window.location.origin}/share/${createdShare.token}`);
                            setCopied(true);
                            setTimeout(() => setCopied(false), 1800);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer transition"
                        >
                          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{copied ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Senior Data Analyst Deep Insights & Predictive Forecast Modal */}
      {seniorReportOpen && (
        <SeniorAnalystReportModal
          workspaceId={workspaceId}
          dashboardId={dashboard?.id}
          dashboardName={dashboard?.name}
          onClose={() => setSeniorReportOpen(false)}
        />
      )}

      {/* Focus Mode Modal — Always Uses Active Switched Chart Type & Full-Scale Layout */}
      {focusCard && (() => {
        const liveCard = activePage?.cards.find((c) => c.id === focusCard.cardId);
        const effectiveConfig = {
          ...focusCard.question.chartConfig,
          ...(liveCard?.overrideChartConfig || {})
        };
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
            onClick={(e) => {
              if (e.target === e.currentTarget) setFocusCard(null);
            }}
          >
            <div className="wt-fade-up w-full max-w-5xl max-h-[90vh] rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xl p-4 sm:p-6 flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 mb-3.5 border-b border-slate-100 dark:border-slate-800">
                <div className="min-w-0">
                  <h3 className="font-display text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
                    {liveCard?.title || focusCard.title}
                  </h3>
                  {(effectiveConfig.subtitle || focusCard.question.description) && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {effectiveConfig.subtitle || focusCard.question.description}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {liveCard && (
                    <select
                      value={effectiveConfig.chartType}
                      onChange={(e) => updateCardFormat(liveCard.id, { chartType: e.target.value as ChartType })}
                      title="Switch visual type"
                      className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer focus:outline-none focus:border-indigo-400"
                    >
                      {(['bar', 'bar_horizontal', 'bar_stacked', 'line', 'area', 'combo', 'donut', 'pie', 'treemap', 'map', 'decomp_tree', 'small_multiples', 'kpi', 'multi_kpi', 'cards', 'table'] as ChartType[]).map((ct) => (
                        <option key={ct} value={ct}>{ct.replace(/_/g, ' ')}</option>
                      ))}
                    </select>
                  )}
                  <button
                    onClick={() => setFocusCard(null)}
                    className="px-3.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer transition"
                  >
                    <X className="w-3.5 h-3.5" /> Close
                  </button>
                </div>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto">
                <VisualRenderer
                  config={effectiveConfig}
                  rows={focusCard.result.rows}
                  columns={focusCard.result.columns}
                  darkMode={darkMode}
                  height={520}
                  whatIfPercent={whatIfPct}
                  focusValues={Object.values(selectedFilters).filter((v) => v && v !== 'ALL')}
                />
              </div>
            </div>
          </div>
        );
      })()}

      {/* Add Visual Modal — Helpful Empty State (Fixes Screenshot 1!) */}
      {addCardOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 shadow-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#22242B] dark:text-white">Add Saved Visual to Dashboard</h3>
              <button onClick={() => setAddCardOpen(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">✕</button>
            </div>
            {questions.length === 0 ? (
              <div className="py-8 text-center space-y-3">
                <p className="text-xs text-[#696E7B] dark:text-slate-400">
                  No saved visuals in this workspace yet. Build a chart in Explore Studio or run AI Autopilot to generate a complete set!
                </p>
                <div className="flex justify-center gap-2">
                  <button
                    onClick={() => {
                      setAddCardOpen(false);
                      onNavigate?.('explore');
                    }}
                    className="px-3.5 py-2 rounded-xl bg-[#509EE3] text-white text-xs font-bold cursor-pointer"
                  >
                    Open Explore Studio
                  </button>
                  <button
                    onClick={() => {
                      setAddCardOpen(false);
                      onNavigate?.('autopilot');
                    }}
                    className="px-3.5 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Run AI Autopilot
                  </button>
                </div>
              </div>
            ) : (
              <div className="max-h-72 overflow-auto space-y-1.5">
                {questions.map((q) => (
                  <button
                    key={q.id}
                    onClick={() => addQuestionCard(q.id)}
                    className="w-full text-left p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 hover:border-[#509EE3] flex items-center justify-between cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-bold text-[#22242B] dark:text-white">{q.name}</div>
                      <div className="text-[11px] text-[#696E7B] dark:text-slate-400">
                        {q.chartConfig.chartType.toUpperCase()} • {q.collectionName}
                      </div>
                    </div>
                    <Plus className="w-4 h-4 text-[#509EE3]" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {designStudioOpen && dashboard && (
        <DashboardDesignStudio
          workspaceId={workspaceId}
          dashboard={dashboard}
          onClose={() => setDesignStudioOpen(false)}
          onSaved={(updated) => {
            setDashboard(updated);
            setDashboards((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
          }}
        />
      )}
    </div>
  );
};
