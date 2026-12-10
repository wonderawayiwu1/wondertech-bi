import React, { useEffect, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { sql as sqlLang } from '@codemirror/lang-sql';
import * as XLSX from 'xlsx';
import {
  Filter,
  Sigma,
  PencilLine,
  RotateCw,
  Bot,
  SlidersHorizontal,
  Settings2,
  Table2,
  BarChart2,
  CloudDownload,
  Sparkles,
  Plus,
  Trash2,
  Pin,
  AlertTriangle,
  Check,
  Wand2,
  Zap,
  X
} from 'lucide-react';
import type {
  TableSchema,
  VisualQueryAST,
  QueryResult,
  ChartConfig,
  ChartType,
  ColorPaletteId,
  Dashboard,
  SavedQuestion,
  TimeIntelligenceMode,
  DateBucket,
  AggregationFn,
  FilterOperator,
  AISummaryResponse,
  SqlDebugResponse
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { VisualRenderer } from '../visuals/VisualRenderer';
import { QueryExportShareBar } from '../components/QueryExportShareBar';
import type { CanvasDrivePayload } from '../components/WonderBotSidecar';
import { MarkdownView } from '../components/MarkdownView';

interface ExploreStudioPageProps {
  workspaceId: string;
  darkMode: boolean;
  drivenPayload?: CanvasDrivePayload | null;
  onActiveQueryChange?: (sql: string, chartConfig: ChartConfig) => void;
}

const CHART_TYPES: { id: ChartType; label: string }[] = [
  { id: 'table', label: 'Table' },
  { id: 'bar', label: 'Bar' },
  { id: 'bar_horizontal', label: 'Row Bar' },
  { id: 'bar_stacked', label: 'Stacked Bar' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'combo', label: 'Combo (Bar+Line)' },
  { id: 'donut', label: 'Donut' },
  { id: 'pie', label: 'Pie' },
  { id: 'kpi', label: 'Number / KPI' },
  { id: 'waterfall', label: 'Waterfall' },
  { id: 'funnel', label: 'Funnel' },
  { id: 'treemap', label: 'Treemap' },
  { id: 'sunburst', label: 'Sunburst' },
  { id: 'scatter', label: 'Scatter' },
  { id: 'heatmap', label: 'Heatmap' },
  { id: 'gauge', label: 'Gauge' },
  { id: 'bullet', label: 'Bullet Target' },
  { id: 'radar', label: 'Radar' },
  { id: 'sankey', label: 'Sankey' }
];

export const ExploreStudioPage: React.FC<ExploreStudioPageProps> = ({
  workspaceId,
  darkMode,
  drivenPayload,
  onActiveQueryChange
}) => {
  const [tables, setTables] = useState<TableSchema[]>([]);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [savedQuestions, setSavedQuestions] = useState<SavedQuestion[]>([]);

  const [openPanel, setOpenPanel] = useState<'none' | 'filter' | 'summarize' | 'editor' | 'viz'>('none');
  const [editorTab, setEditorTab] = useState<'notebook' | 'sql'>('notebook');
  const [viewMode, setViewMode] = useState<'table' | 'chart'>('table');

  const [ast, setAst] = useState<VisualQueryAST>({
    baseTable: '',
    dimensions: [],
    metrics: [],
    filters: [],
    orderBy: [],
    limit: 50,
    offset: 0,
    topN: { enabled: false, n: 10, groupOthers: true }
  });
  const [serverPage, setServerPage] = useState(1);
  const [serverPageSize, setServerPageSize] = useState(50);
  const [jumpPageInput, setJumpPageInput] = useState('');

  const [sqlText, setSqlText] = useState('');
  const [nlSqlPrompt, setNlSqlPrompt] = useState('');
  const [generatingSql, setGeneratingSql] = useState(false);

  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState('');
  const [sqlFix, setSqlFix] = useState<SqlDebugResponse | null>(null);
  const [fixingSql, setFixingSql] = useState(false);
  const [running, setRunning] = useState(false);

  const [chartConfig, setChartConfig] = useState<ChartConfig>({
    chartType: 'bar',
    title: '',
    yFields: [],
    palette: 'powerbi',
    numberFormat: 'number',
    currencySymbol: '$',
    showLegend: true,
    showLabels: false,
    smoothLine: true,
    inCellDataBars: true,
    conditionalFormatting: true,
    analytics: {
      showTrendline: false,
      forecastPeriods: 0,
      detectAnomalies: false,
      showPareto: false,
      showAverageLine: false
    }
  });

  // One-click AI Summary popover (Screenshot 10)
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [aiSummary, setAiSummary] = useState<AISummaryResponse | null>(null);

  // Save / Pin modal
  const [saveModal, setSaveModal] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [pinDashId, setPinDashId] = useState('');
  const [toast, setToast] = useState('');

  // Explain Spike/Drop modal
  const [explainModal, setExplainModal] = useState(false);
  const [explainPeriods, setExplainPeriods] = useState({ a: '', b: '' });
  const [explainResult, setExplainResult] = useState<{
    summary: string;
    dimensionUsed: string;
    warnings?: string[];
    drivers: { label: string; valueA: number; valueB: number; contribution: number; shareOfChangePct: number }[];
  } | null>(null);

  // Initialize workspace tables & load raw dataset table view by default (exact Screenshot 1!)
  useEffect(() => {
    setResult(null);
    Promise.all([
      apiFetch<TableSchema[]>(`/api/v1/workspaces/${workspaceId}/tables`),
      apiFetch<Dashboard[]>(`/api/v1/workspaces/${workspaceId}/dashboards`),
      apiFetch<SavedQuestion[]>(`/api/v1/workspaces/${workspaceId}/questions`)
    ])
      .then(async ([t, d, q]) => {
        setTables(t);
        setDashboards(d);
        setSavedQuestions(q);
        if (d[0]) setPinDashId(d[0].id);
        if (t[0] && !drivenPayload) {
          const initial = [...t].sort((a, b) => b.columns.filter((c) => c.isMeasure).length - a.columns.filter((c) => c.isMeasure).length || b.rowCount - a.rowCount)[0];
          const initAst: VisualQueryAST = {
            baseTable: initial.name,
            dimensions: [],
            metrics: [],
            filters: [],
            orderBy: [],
            limit: serverPageSize,
            offset: 0,
            topN: { enabled: false, n: 10, groupOthers: true }
          };
          setServerPage(1);
          setAst(initAst);
          const pretty = initial.name.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
          setChartConfig((prev) => ({ ...prev, title: pretty, chartType: 'bar' }));
          setViewMode('table');
          const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/query/visual`, {
            method: 'POST',
            body: JSON.stringify(initAst)
          });
          setResult(res);
          setSqlText(res.sql);
        }
      })
      .catch(() => {});
  }, [workspaceId]);

  // Apply live canvas updates driven from WonderBot Sidecar or Semantic Search!
  useEffect(() => {
    if (!drivenPayload) return;
    setResult(drivenPayload.result);
    setSqlText(drivenPayload.sql);
    setChartConfig(drivenPayload.chartConfig);
    setError('');
    setSqlFix(null);
    setAiSummary(null);
    setViewMode(drivenPayload.chartConfig.chartType === 'table' ? 'table' : 'chart');
  }, [drivenPayload]);

  // Notify parent shell of active SQL & chartConfig so WonderBot follow-ups ("Pie chart") stay in sync
  useEffect(() => {
    if (result?.sql) {
      onActiveQueryChange?.(result.sql, chartConfig);
    }
  }, [result?.sql, chartConfig]);

  const wireColumnsToChart = (res: QueryResult, preferredChart?: ChartType, newTitle?: string) => {
    const numCols = res.columns
      .filter((c) => /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|BIGINT)/i.test(c.type) || typeof res.rows[0]?.[c.name] === 'number')
      .map((c) => c.name);
    const dimCols = res.columns.filter((c) => !numCols.includes(c.name)).map((c) => c.name);
    const isAggregated = ast.metrics.length > 0 || editorTab === 'sql';

    setChartConfig((prev) => {
      const nextType = preferredChart || (prev.chartType === 'table' && isAggregated ? 'bar' : prev.chartType);
      return {
        ...prev,
        chartType: nextType,
        title: newTitle ?? prev.title,
        xField: dimCols[0] || res.columns[0]?.name || '',
        yFields: numCols.length > 0 ? numCols.slice(0, 2) : [res.columns[res.columns.length - 1]?.name].filter(Boolean),
        secondaryYField: nextType === 'combo' && numCols.length >= 2 ? numCols[1] : prev.secondaryYField,
        seriesField: dimCols.length >= 2 ? dimCols[1] : undefined
      };
    });
  };

  const runVisualAst = async (overrideAst?: VisualQueryAST, switchChart?: boolean) => {
    const targetAst = overrideAst || ast;
    if (!targetAst.baseTable) return;
    if (!overrideAst) setServerPage(1);
    setRunning(true);
    setError('');
    setSqlFix(null);
    try {
      const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/query/visual`, {
        method: 'POST',
        body: JSON.stringify(targetAst)
      });
      setResult(res);
      setSqlText(res.sql);
      const hasAgg = targetAst.metrics.length > 0;
      const autoTitle =
        hasAgg && targetAst.dimensions[0]
          ? `${targetAst.metrics[0].aggregation} of ${targetAst.metrics[0].column.replace(/_/g, ' ')} by ${targetAst.dimensions[0].column.replace(/_/g, ' ')}`
          : targetAst.baseTable.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
      wireColumnsToChart(res, undefined, autoTitle);
      if (switchChart || hasAgg) setViewMode('chart');
      else setViewMode('table');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Query failed');
    } finally {
      setRunning(false);
    }
  };

  const runRawSqlEditor = async (overrideSql?: string) => {
    const queryToRun = overrideSql ?? sqlText;
    if (!queryToRun.trim()) return;
    setRunning(true);
    setError('');
    setSqlFix(null);
    try {
      const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/query/sql`, {
        method: 'POST',
        body: JSON.stringify({ sql: queryToRun })
      });
      setResult(res);
      wireColumnsToChart(res);
      if (res.columns.length <= 4 && res.rowCount <= 60) setViewMode('chart');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SQL syntax error');
    } finally {
      setRunning(false);
    }
  };

  const handleGenerateSql = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nlSqlPrompt.trim()) return;
    setGeneratingSql(true);
    setError('');
    setSqlFix(null);
    try {
      const gen = await apiFetch<{ sql: string; title: string; explanation: string }>('/api/v1/ai/sql-generate', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, prompt: nlSqlPrompt })
      });
      setSqlText(gen.sql);
      setChartConfig((prev) => ({ ...prev, title: gen.title }));
      await runRawSqlEditor(gen.sql);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SQL generation failed');
    } finally {
      setGeneratingSql(false);
    }
  };

  const handleWonderBotFixSql = async () => {
    if (!error) return;
    setFixingSql(true);
    try {
      const fix = await apiFetch<SqlDebugResponse>('/api/v1/ai/sql-debug', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, sql: sqlText, error })
      });
      setSqlFix(fix);
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Unable to debug SQL');
    } finally {
      setFixingSql(false);
    }
  };

  const triggerOneClickSummary = async () => {
    if (!result) return;
    setSummaryOpen(true);
    setSummaryBusy(true);
    try {
      const sum = await apiFetch<AISummaryResponse>('/api/v1/ai/summarize', {
        method: 'POST',
        body: JSON.stringify({
          workspaceId,
          title: chartConfig.title || ast.baseTable || 'Exploration',
          rows: result.rows.slice(0, 50),
          columns: result.columns
        })
      });
      setAiSummary(sum);
    } catch {
      setAiSummary({ headline: 'Summary unavailable', bullets: ['Unable to summarize current result.'], providerUsed: 'WonderBot' });
    } finally {
      setSummaryBusy(false);
    }
  };

  const handleSave = async (alsoPin: boolean) => {
    if (!result) return;
    const title = saveName.trim() || chartConfig.title || 'Saved Question';
    const finalCfg: ChartConfig = {
      ...chartConfig,
      chartType: viewMode === 'table' ? 'table' : chartConfig.chartType,
      title
    };
    const created = await apiFetch<SavedQuestion>(`/api/v1/workspaces/${workspaceId}/questions`, {
      method: 'POST',
      body: JSON.stringify({
        name: title,
        collectionName: 'Explorations',
        mode: editorTab === 'sql' ? 'sql' : 'visual',
        visualQuery: editorTab === 'notebook' ? ast : undefined,
        sql: result.sql,
        chartConfig: finalCfg
      })
    });
    setSavedQuestions((prev) => [created, ...prev]);

    if (alsoPin && pinDashId) {
      const dash = dashboards.find((d) => d.id === pinDashId);
      if (dash) {
        const updatedPages = [...dash.pages];
        const firstPage = { ...updatedPages[0] };
        firstPage.cards = [
          ...firstPage.cards,
          { id: `card_${Date.now()}`, kind: 'question', questionId: created.id, x: 0, y: 99, w: finalCfg.chartType === 'kpi' ? 3 : 6, h: finalCfg.chartType === 'kpi' ? 3 : 6 }
        ];
        updatedPages[0] = firstPage;
        await apiFetch(`/api/v1/workspaces/${workspaceId}/dashboards/${dash.id}`, {
          method: 'PUT',
          body: JSON.stringify({ pages: updatedPages })
        });
      }
    }
    setSaveModal(false);
    setToast(alsoPin ? `Saved "${title}" and pinned to dashboard!` : `Saved "${title}" to Explorations!`);
  };

  const downloadResultsExcel = () => {
    if (!result) return;
    const ws = XLSX.utils.json_to_sheet(result.rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Results');
    XLSX.writeFile(wb, `${(chartConfig.title || ast.baseTable || 'results').replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`);
  };

  const runExplain = async () => {
    if (!ast.baseTable || !ast.metrics[0] || !ast.dimensions[0]) return;
    const res = await apiFetch<typeof explainResult>(`/api/v1/workspaces/${workspaceId}/explain-change`, {
      method: 'POST',
      body: JSON.stringify({
        table: ast.baseTable,
        metricColumn: ast.metrics[0].column,
        periodColumn: ast.dimensions[0].column,
        periodA: explainPeriods.a,
        periodB: explainPeriods.b
      })
    });
    setExplainResult(res);
  };

  const allColumnsFlat = tables.flatMap((t) =>
    t.columns.map((c) => ({ table: t.name, column: c.name, semanticType: c.semanticType, isMeasure: c.isMeasure }))
  );

  const activeConfigForRender: ChartConfig =
    viewMode === 'table' ? { ...chartConfig, chartType: 'table' } : chartConfig.chartType === 'table' ? { ...chartConfig, chartType: 'bar' } : chartConfig;

  return (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 rounded-2xl border border-[#E8EDF3] dark:border-slate-800 shadow-2xs overflow-hidden relative">
      {/* ================================================================== */}
      {/* TOP METABASE QUESTION / DATASET HEADER BAR (Screenshots 1, 2, 3)    */}
      {/* ================================================================== */}
      <div className="px-5 py-3.5 border-b border-[#F0F3F6] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-[#7C8391] dark:text-slate-400">
            <span>Data</span>
            <span>/</span>
            <select
              value={ast.baseTable}
              onChange={(e) => {
                const nextTbl = e.target.value;
                const nextAst: VisualQueryAST = {
                  baseTable: nextTbl,
                  dimensions: [],
                  metrics: [],
                  filters: [],
                  orderBy: [],
                  limit: serverPageSize,
                  offset: 0
                };
                setServerPage(1);
                setAst(nextAst);
                setChartConfig((prev) => ({
                  ...prev,
                  title: nextTbl.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase())
                }));
                runVisualAst(nextAst, false);
              }}
              className="font-semibold text-[#509EE3] bg-transparent focus:outline-none cursor-pointer"
            >
              {tables.map((t) => (
                <option key={t.name} value={t.name} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                  {t.name} ({t.rowCount.toLocaleString()})
                </option>
              ))}
            </select>
          </div>
          <input
            value={chartConfig.title || ''}
            onChange={(e) => setChartConfig({ ...chartConfig, title: e.target.value })}
            placeholder="Untitled Exploration"
            className="text-base font-bold text-[#22242B] dark:text-white bg-transparent focus:outline-none focus:border-b focus:border-[#509EE3] w-full md:w-96"
          />
        </div>

        {/* Center/Right Metabase Action Pills */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setOpenPanel(openPanel === 'filter' ? 'none' : 'filter')}
            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              openPanel === 'filter' || ast.filters.length > 0
                ? 'border-[#509EE3] bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                : 'border-[#E2E8F0] dark:border-slate-700 text-[#4C5773] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Filter className="w-3.5 h-3.5" /> Filter {ast.filters.length > 0 && `(${ast.filters.length})`}
          </button>

          <button
            onClick={() => setOpenPanel(openPanel === 'summarize' ? 'none' : 'summarize')}
            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              openPanel === 'summarize' || ast.metrics.length > 0
                ? 'border-[#509EE3] bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                : 'border-[#E2E8F0] dark:border-slate-700 text-[#4C5773] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Sigma className="w-3.5 h-3.5" /> Summarize
          </button>

          <button
            onClick={() => setOpenPanel(openPanel === 'editor' ? 'none' : 'editor')}
            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              openPanel === 'editor'
                ? 'border-[#509EE3] bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                : 'border-[#E2E8F0] dark:border-slate-700 text-[#4C5773] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <PencilLine className="w-3.5 h-3.5" /> Editor
          </button>

          <button
            onClick={() => (editorTab === 'sql' && openPanel === 'editor' ? runRawSqlEditor() : runVisualAst())}
            title="Refresh query"
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-[#696E7B] dark:text-slate-300 cursor-pointer"
          >
            <RotateCw className={`w-4 h-4 ${running ? 'animate-spin text-[#509EE3]' : ''}`} />
          </button>

          {/* One-Click AI Summary Icon (Screenshot 2, 3, 10) */}
          <button
            onClick={triggerOneClickSummary}
            disabled={!result}
            title="One-click AI summary"
            className="p-1.5 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 text-[#509EE3] cursor-pointer disabled:opacity-40"
          >
            <Bot className="w-4 h-4" />
          </button>

          {result && result.rows.length >= 2 && ast.dimensions[0] && ast.metrics[0] && (
            <button
              onClick={() => {
                const xKey = chartConfig.xField || result.columns[0].name;
                const len = result.rows.length;
                setExplainPeriods({
                  a: String(result.rows[Math.max(0, len - 2)][xKey] ?? ''),
                  b: String(result.rows[len - 1][xKey] ?? '')
                });
                setExplainResult(null);
                setExplainModal(true);
              }}
              title="Explain Spike / Drop"
              className="px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-600/40 bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" /> Explain
            </button>
          )}

          <button
            onClick={() => {
              setSaveName(chartConfig.title || '');
              setSaveModal(true);
            }}
            disabled={!result}
            className="px-3 py-1.5 rounded-lg text-xs font-bold text-[#509EE3] hover:bg-[#EEF6FC] dark:hover:bg-sky-500/10 cursor-pointer disabled:opacity-40"
          >
            Save
          </button>
        </div>
      </div>

      {toast && (
        <div className="mx-5 mt-3 px-4 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex justify-between">
          <span>{toast}</span>
          <button onClick={() => setToast('')} className="cursor-pointer">✕</button>
        </div>
      )}

      {/* ================================================================== */}
      {/* INLINE FILTER / SUMMARIZE / NOTEBOOK + SQL EDITOR PANELS            */}
      {/* ================================================================== */}
      {openPanel === 'filter' && (
        <div className="px-5 py-3.5 border-b border-[#E8EDF3] dark:border-slate-800 bg-[#F9FBFC] dark:bg-slate-950/60 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-[#4C5773] dark:text-slate-300">Filter Rows</span>
            <button
              onClick={() => {
                const col = allColumnsFlat[0];
                if (col) {
                  setAst({
                    ...ast,
                    filters: [...ast.filters, { id: `f_${Date.now()}`, table: col.table, column: col.column, operator: '=', value: '' }]
                  });
                }
              }}
              className="text-[#509EE3] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add filter
            </button>
          </div>
          {ast.filters.map((f, idx) => (
            <div key={f.id} className="flex flex-wrap items-center gap-2">
              <select
                value={`${f.table}.${f.column}`}
                onChange={(e) => {
                  const [table, column] = e.target.value.split('.');
                  const next = [...ast.filters];
                  next[idx] = { ...f, table, column };
                  setAst({ ...ast, filters: next });
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
              >
                {allColumnsFlat.map((c) => (
                  <option key={`${c.table}.${c.column}`} value={`${c.table}.${c.column}`}>
                    {c.table}.{c.column}
                  </option>
                ))}
              </select>
              <select
                value={f.operator}
                onChange={(e) => {
                  const next = [...ast.filters];
                  next[idx] = { ...f, operator: e.target.value as FilterOperator };
                  setAst({ ...ast, filters: next });
                }}
                className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="=">=</option>
                <option value="!=">!=</option>
                <option value=">">&gt;</option>
                <option value=">=">&gt;=</option>
                <option value="<">&lt;</option>
                <option value="<=">&lt;=</option>
                <option value="CONTAINS">contains</option>
                <option value="NOT_NULL">is not empty</option>
                <option value="IS_NULL">is empty</option>
              </select>
              {f.operator !== 'IS_NULL' && f.operator !== 'NOT_NULL' && (
                <input
                  value={String(f.value ?? '')}
                  onChange={(e) => {
                    const next = [...ast.filters];
                    next[idx] = { ...f, value: e.target.value };
                    setAst({ ...ast, filters: next });
                  }}
                  placeholder="Value..."
                  className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
                />
              )}
              <button
                onClick={() => setAst({ ...ast, filters: ast.filters.filter((_, i) => i !== idx) })}
                className="text-slate-400 hover:text-rose-500 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          <div className="pt-1">
            <button
              onClick={() => runVisualAst()}
              className="px-4 py-1.5 rounded-lg bg-[#509EE3] hover:bg-[#3d8bd0] text-white font-bold cursor-pointer"
            >
              Apply Filters
            </button>
          </div>
        </div>
      )}

      {openPanel === 'summarize' && (
        <div className="px-5 py-4 border-b border-[#E8EDF3] dark:border-slate-800 bg-[#F9FBFC] dark:bg-slate-950/60 grid md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[#4C5773] dark:text-slate-300">Summarize Metrics &amp; Time Intelligence</span>
              <button
                onClick={() => {
                  const mCol = allColumnsFlat.find((c) => c.isMeasure) || allColumnsFlat[0];
                  if (mCol) {
                    setAst({
                      ...ast,
                      metrics: [
                        ...ast.metrics,
                        { id: `m_${Date.now()}`, table: mCol.table, column: mCol.column, aggregation: mCol.isMeasure ? 'SUM' : 'COUNT', alias: mCol.column, timeIntelligence: 'none' }
                      ]
                    });
                  }
                }}
                className="text-[#509EE3] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add metric
              </button>
            </div>
            {ast.metrics.map((m, idx) => (
              <div key={m.id} className="flex items-center gap-1.5">
                <select
                  value={m.aggregation}
                  onChange={(e) => {
                    const next = [...ast.metrics];
                    next[idx] = { ...m, aggregation: e.target.value as AggregationFn };
                    setAst({ ...ast, metrics: next });
                  }}
                  className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 font-bold text-[#88BF4D]"
                >
                  <option value="SUM">Sum of</option>
                  <option value="AVG">Average of</option>
                  <option value="COUNT">Count</option>
                  <option value="COUNT_DISTINCT">Distinct</option>
                  <option value="MIN">Min</option>
                  <option value="MAX">Max</option>
                </select>
                <select
                  value={`${m.table}.${m.column}`}
                  onChange={(e) => {
                    const [table, column] = e.target.value.split('.');
                    const next = [...ast.metrics];
                    next[idx] = { ...m, table, column, alias: column };
                    setAst({ ...ast, metrics: next });
                  }}
                  className="flex-1 px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
                >
                  {allColumnsFlat.map((c) => (
                    <option key={`${c.table}.${c.column}`} value={`${c.table}.${c.column}`}>
                      {c.table}.{c.column}
                    </option>
                  ))}
                </select>
                <select
                  value={m.timeIntelligence || 'none'}
                  onChange={(e) => {
                    const next = [...ast.metrics];
                    next[idx] = { ...m, timeIntelligence: e.target.value as TimeIntelligenceMode };
                    setAst({ ...ast, metrics: next });
                  }}
                  className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 text-[#509EE3]"
                >
                  <option value="none">Standard</option>
                  <option value="mom_pct">PoP / MoM %</option>
                  <option value="yoy_pct">YoY %</option>
                  <option value="running_total">Running Total</option>
                  <option value="rolling_7">Rolling 7 Avg</option>
                  <option value="pct_of_total">% of Total</option>
                  <option value="rank">Rank</option>
                </select>
                <button
                  onClick={() => setAst({ ...ast, metrics: ast.metrics.filter((_, i) => i !== idx) })}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[#4C5773] dark:text-slate-300">Group By (Auto-Joins Related Tables)</span>
              <button
                onClick={() => {
                  const dCol = allColumnsFlat.find((c) => c.semanticType === 'categorical' || c.semanticType === 'date') || allColumnsFlat[0];
                  if (dCol) {
                    setAst({
                      ...ast,
                      dimensions: [...ast.dimensions, { table: dCol.table, column: dCol.column, dateBucket: dCol.semanticType === 'date' ? 'month' : 'none' }]
                    });
                  }
                }}
                className="text-[#509EE3] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add grouping
              </button>
            </div>
            {ast.dimensions.map((d, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <select
                  value={`${d.table}.${d.column}`}
                  onChange={(e) => {
                    const [table, column] = e.target.value.split('.');
                    const next = [...ast.dimensions];
                    next[idx] = { ...d, table, column };
                    setAst({ ...ast, dimensions: next });
                  }}
                  className="flex-1 px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
                >
                  {allColumnsFlat.map((c) => (
                    <option key={`${c.table}.${c.column}`} value={`${c.table}.${c.column}`}>
                      {c.table}.{c.column}
                    </option>
                  ))}
                </select>
                <select
                  value={d.dateBucket || 'none'}
                  onChange={(e) => {
                    const next = [...ast.dimensions];
                    next[idx] = { ...d, dateBucket: e.target.value as DateBucket };
                    setAst({ ...ast, dimensions: next });
                  }}
                  className="px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
                >
                  <option value="none">Exact</option>
                  <option value="day">by Day</option>
                  <option value="week">by Week</option>
                  <option value="month">by Month</option>
                  <option value="quarter">by Quarter</option>
                  <option value="year">by Year</option>
                </select>
                <button
                  onClick={() => setAst({ ...ast, dimensions: ast.dimensions.filter((_, i) => i !== idx) })}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}

            <div className="pt-2 flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-slate-500">
                <input
                  type="checkbox"
                  checked={Boolean(ast.topN?.enabled)}
                  onChange={(e) => setAst({ ...ast, topN: { ...(ast.topN || { n: 10, groupOthers: true }), enabled: e.target.checked } })}
                />
                Top 10 + &ldquo;Others&rdquo;
              </label>
              <button
                onClick={() => runVisualAst(undefined, true)}
                className="px-4 py-1.5 rounded-lg bg-[#509EE3] hover:bg-[#3d8bd0] text-white font-bold cursor-pointer"
              >
                Visualize
              </button>
            </div>
          </div>
        </div>
      )}

      {openPanel === 'editor' && (
        <div className="px-5 py-4 border-b border-[#E8EDF3] dark:border-slate-800 bg-[#F9FBFC] dark:bg-slate-950/70 space-y-3">
          <div className="flex items-center justify-between">
            <div className="inline-flex rounded-lg bg-[#E8EDF3] dark:bg-slate-800 p-0.5 text-xs font-semibold">
              <button
                onClick={() => setEditorTab('notebook')}
                className={`px-3 py-1 rounded-md cursor-pointer ${
                  editorTab === 'notebook' ? 'bg-white dark:bg-slate-900 text-[#22242B] dark:text-white shadow-2xs' : 'text-slate-500'
                }`}
              >
                Notebook Builder
              </button>
              <button
                onClick={() => setEditorTab('sql')}
                className={`px-3 py-1 rounded-md cursor-pointer ${
                  editorTab === 'sql' ? 'bg-white dark:bg-slate-900 text-[#22242B] dark:text-white shadow-2xs' : 'text-slate-500'
                }`}
              >
                AI-Assisted SQL Editor
              </button>
            </div>

            <select
              defaultValue=""
              onChange={(e) => {
                const q = savedQuestions.find((x) => x.id === e.target.value);
                if (!q) return;
                setSqlText(q.sql);
                setChartConfig(q.chartConfig);
                setEditorTab('sql');
                runRawSqlEditor(q.sql);
              }}
              className="text-xs px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
            >
              <option value="">Open saved question...</option>
              {savedQuestions.map((q) => (
                <option key={q.id} value={q.id}>{q.name}</option>
              ))}
            </select>
          </div>

          {editorTab === 'notebook' ? (
            <div className="text-xs text-[#696E7B] dark:text-slate-400 flex items-center justify-between bg-white dark:bg-slate-900 p-3 rounded-xl border border-[#E8EDF3] dark:border-slate-800">
              <div>
                <strong>Compiled DuckDB SQL:</strong>{' '}
                <code className="font-mono text-[#509EE3]">{sqlText || 'SELECT * FROM ...'}</code>
              </div>
              <button
                onClick={() => setEditorTab('sql')}
                className="px-3 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 font-semibold text-[#22242B] dark:text-slate-200 shrink-0 ml-3 cursor-pointer"
              >
                Convert to SQL
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Screenshot 12: Plain-language SQL Generation grounded in Data Model */}
              <form onSubmit={handleGenerateSql} className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Wand2 className="w-3.5 h-3.5 text-[#509EE3] absolute left-3 top-2.5" />
                  <input
                    value={nlSqlPrompt}
                    onChange={(e) => setNlSqlPrompt(e.target.value)}
                    placeholder="Describe what you want in plain language (grounded in your data model, zero hallucinated fields)..."
                    className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 text-xs focus:outline-none focus:border-[#509EE3]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={generatingSql || !nlSqlPrompt.trim()}
                  className="px-3.5 py-2 rounded-xl bg-[#EEF6FC] dark:bg-sky-500/15 border border-[#509EE3]/40 text-[#509EE3] text-xs font-bold cursor-pointer disabled:opacity-40"
                >
                  {generatingSql ? 'Generating...' : 'Generate SQL'}
                </button>
                <button
                  type="button"
                  onClick={() => runRawSqlEditor()}
                  className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold cursor-pointer"
                >
                  Run SQL
                </button>
              </form>

              <div className="rounded-xl overflow-hidden border border-[#D8E0EA] dark:border-slate-700">
                <CodeMirror
                  value={sqlText}
                  height="145px"
                  theme={darkMode ? 'dark' : 'light'}
                  extensions={[sqlLang()]}
                  onChange={(val) => setSqlText(val)}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* SCREENSHOT 13 & 14: AI-ASSISTED SQL DEBUGGING ("Have WonderBot fix") */}
      {/* ================================================================== */}
      {error && (
        <div className="mx-5 mt-4 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 shadow-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-4 h-4" /> An error occurred in your query
            </div>
            <button
              onClick={handleWonderBotFixSql}
              disabled={fixingSql}
              className="px-3.5 py-1.5 rounded-lg bg-[#EEF6FC] dark:bg-sky-500/15 border border-[#509EE3]/40 hover:bg-[#509EE3] hover:text-white text-[#509EE3] text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {fixingSql ? 'Diagnosing SQL...' : 'Have WonderBot fix it'}
            </button>
          </div>
          <pre className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 text-[11px] font-mono text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
            {error}
          </pre>

          {sqlFix && (
            <div className="p-4 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#509EE3]/40 space-y-2.5 text-xs">
              <div className="font-semibold text-[#22242B] dark:text-slate-100">{sqlFix.explanation}</div>
              {(sqlFix.removedSnippet || sqlFix.addedSnippet) && (
                <div className="rounded-lg overflow-hidden border border-[#E8EDF3] dark:border-slate-800 font-mono text-[11px]">
                  {sqlFix.removedSnippet && (
                    <div className="px-3 py-1.5 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300">
                      - {sqlFix.removedSnippet}
                    </div>
                  )}
                  {sqlFix.addedSnippet && (
                    <div className="px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
                      + {sqlFix.addedSnippet}
                    </div>
                  )}
                </div>
              )}
              <div className="flex justify-end">
                <button
                  onClick={() => {
                    setSqlText(sqlFix.fixedSql);
                    setOpenPanel('editor');
                    setEditorTab('sql');
                    runRawSqlEditor(sqlFix.fixedSql);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-[#88BF4D] hover:bg-[#76ad3c] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" /> Apply Suggested Fix &amp; Run
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* SCREENSHOT 10: FLOATING ONE-CLICK AI SUMMARY POPOVER               */}
      {/* ================================================================== */}
      {summaryOpen && (
        <div className="absolute right-6 top-16 z-30 w-96 max-w-[92vw] rounded-2xl border border-[#E2E8F0] dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#509EE3]">
              <Bot className="w-4 h-4" /> One-Click AI Summary
            </span>
            <button onClick={() => setSummaryOpen(false)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {summaryBusy ? (
            <div className="py-4 text-xs text-slate-400 animate-pulse">Analyzing verified rows...</div>
          ) : (
            aiSummary && (
              <ul className="space-y-2 text-xs text-[#3B3F4C] dark:text-slate-200 leading-relaxed pl-3">
                {aiSummary.bullets.map((b, i) => (
                  <li key={i} className="list-disc">{b}</li>
                ))}
              </ul>
            )
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* MAIN CENTER CANVAS + OPTIONAL VISUALIZATION DRAWER                 */}
      {/* ================================================================== */}
      <div className="flex-1 flex min-h-[430px] overflow-hidden">
        {openPanel === 'viz' && (
          <div className="w-72 shrink-0 border-r border-[#E8EDF3] dark:border-slate-800 bg-[#F9FBFC] dark:bg-slate-950/60 p-4 overflow-y-auto space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold uppercase tracking-wider text-[11px] text-[#696E7B]">Visualizations</span>
              <button onClick={() => setOpenPanel('none')} className="text-slate-400 cursor-pointer">✕</button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {CHART_TYPES.map((ct) => (
                <button
                  key={ct.id}
                  onClick={() => {
                    if (ct.id === 'table') {
                      setViewMode('table');
                    } else {
                      setViewMode('chart');
                      setChartConfig({ ...chartConfig, chartType: ct.id });
                    }
                  }}
                  className={`px-2.5 py-2 rounded-lg font-semibold border text-left truncate cursor-pointer transition ${
                    (viewMode === 'table' ? ct.id === 'table' : chartConfig.chartType === ct.id)
                      ? 'bg-[#509EE3] text-white border-[#509EE3]'
                      : 'bg-white dark:bg-slate-900 border-[#E2E8F0] dark:border-slate-800 text-[#4C5773] dark:text-slate-300 hover:border-[#509EE3]'
                  }`}
                >
                  {ct.label}
                </button>
              ))}
            </div>

            <div className="pt-3 border-t border-[#E8EDF3] dark:border-slate-800 space-y-2">
              <div className="font-bold uppercase text-[11px] text-[#696E7B]">Palette &amp; Format</div>
              <select
                value={chartConfig.palette}
                onChange={(e) => setChartConfig({ ...chartConfig, palette: e.target.value as ColorPaletteId })}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="powerbi">Power BI Corporate</option>
                <option value="metabase">Metabase Classic</option>
                <option value="tableau">Tableau 10</option>
                <option value="emerald">Finance Emerald</option>
                <option value="midnight">Midnight</option>
                <option value="sunset">Sunset</option>
                <option value="corporate">Boardroom Slate</option>
              </select>
              <select
                value={chartConfig.numberFormat}
                onChange={(e) => setChartConfig({ ...chartConfig, numberFormat: e.target.value as ChartConfig['numberFormat'] })}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="number">Number (1,234.5)</option>
                <option value="currency">Currency ($)</option>
                <option value="compact">Compact (K / M)</option>
                <option value="percent">Percent (%)</option>
                <option value="integer">Integer</option>
              </select>
            </div>

            <div className="pt-3 border-t border-[#E8EDF3] dark:border-slate-800 space-y-2">
              <div className="font-bold uppercase text-[11px] text-[#509EE3]">1-Click Analytics Overlays</div>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Linear Trendline (R²)</span>
                <input
                  type="checkbox"
                  checked={Boolean(chartConfig.analytics?.showTrendline)}
                  onChange={(e) => setChartConfig({ ...chartConfig, analytics: { ...chartConfig.analytics, showTrendline: e.target.checked } })}
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Anomaly Spikes (Z-Score)</span>
                <input
                  type="checkbox"
                  checked={Boolean(chartConfig.analytics?.detectAnomalies)}
                  onChange={(e) => setChartConfig({ ...chartConfig, analytics: { ...chartConfig.analytics, detectAnomalies: e.target.checked } })}
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Pareto 80/20 Curve</span>
                <input
                  type="checkbox"
                  checked={Boolean(chartConfig.analytics?.showPareto)}
                  onChange={(e) => setChartConfig({ ...chartConfig, analytics: { ...chartConfig.analytics, showPareto: e.target.checked } })}
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Average Line</span>
                <input
                  type="checkbox"
                  checked={Boolean(chartConfig.analytics?.showAverageLine)}
                  onChange={(e) => setChartConfig({ ...chartConfig, analytics: { ...chartConfig.analytics, showAverageLine: e.target.checked } })}
                />
              </label>
              <div className="flex items-center justify-between">
                <span>Forecast</span>
                <select
                  value={chartConfig.analytics?.forecastPeriods ?? 0}
                  onChange={(e) => setChartConfig({ ...chartConfig, analytics: { ...chartConfig.analytics, forecastPeriods: Number(e.target.value) } })}
                  className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700"
                >
                  <option value={0}>Off</option>
                  <option value={3}>+3 Periods</option>
                  <option value={6}>+6 Periods</option>
                  <option value={12}>+12 Periods</option>
                </select>
              </div>
            </div>
          </div>
        )}

        <div className="flex-1 p-5 overflow-auto space-y-3">
          {result ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-400 font-semibold">
                  {result.rowCount.toLocaleString()} row(s) · {result.executionMs}ms
                </span>
                <QueryExportShareBar
                  workspaceId={workspaceId}
                  title={activeConfigForRender.title || ast.baseTable || 'Explore Analysis'}
                  sql={result.sql}
                  result={result}
                  chartConfig={activeConfigForRender}
                  insight={aiSummary ? `${aiSummary.headline}\n\n${aiSummary.bullets.map((b: string) => `• ${b}`).join('\n')}` : undefined}
                />
              </div>
              <VisualRenderer
                config={activeConfigForRender}
                rows={result.rows}
                columns={result.columns}
                darkMode={darkMode}
                height="auto"
              />
              {viewMode === 'table' && (result.totalSourceRows ?? 0) > 0 && ast.dimensions.length === 0 && ast.metrics.length === 0 && (() => {
                const totalRows = result.totalSourceRows ?? result.rowCount;
                const totalPages = Math.max(1, Math.ceil(totalRows / serverPageSize));
                const startRow = totalRows === 0 ? 0 : (serverPage - 1) * serverPageSize + 1;
                const endRow = Math.min(totalRows, (serverPage - 1) * serverPageSize + result.rows.length);
                const goToServerPage = (nextPage: number, nextSize = serverPageSize) => {
                  const maxP = Math.max(1, Math.ceil(totalRows / nextSize));
                  const clamped = Math.min(maxP, Math.max(1, nextPage));
                  setServerPage(clamped);
                  setServerPageSize(nextSize);
                  const nextAst: VisualQueryAST = {
                    ...ast,
                    limit: nextSize,
                    offset: (clamped - 1) * nextSize
                  };
                  setAst(nextAst);
                  void runVisualAst(nextAst, false);
                };
                return (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-[#E8EDF3] dark:border-slate-800 bg-[#F9FBFC] dark:bg-slate-900/70 text-xs">
                    <div className="flex items-center gap-3 flex-wrap text-[#4C5773] dark:text-slate-300">
                      <span>
                        Showing <strong>{startRow.toLocaleString()}–{endRow.toLocaleString()}</strong> of{' '}
                        <strong className="text-[#22242B] dark:text-white">{totalRows.toLocaleString()}</strong> total rows (DuckDB live pagination)
                      </span>
                      <label className="inline-flex items-center gap-1.5 text-[11px]">
                        <span className="text-[#696E7B]">Rows / page:</span>
                        <select
                          value={serverPageSize}
                          onChange={(e) => goToServerPage(1, Number(e.target.value))}
                          className="px-2 py-0.5 rounded-lg bg-white dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 font-semibold text-[#22242B] dark:text-white cursor-pointer"
                        >
                          {[25, 50, 100, 250, 500].map((sz) => (
                            <option key={sz} value={sz}>{sz}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        disabled={running || serverPage <= 1}
                        onClick={() => goToServerPage(1)}
                        className="px-2.5 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-[#509EE3] cursor-pointer"
                      >
                        « First
                      </button>
                      <button
                        type="button"
                        disabled={running || serverPage <= 1}
                        onClick={() => goToServerPage(serverPage - 1)}
                        className="px-2.5 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-[#509EE3] cursor-pointer"
                      >
                        ‹ Prev
                      </button>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const n = Number(jumpPageInput);
                          if (Number.isFinite(n) && n >= 1) goToServerPage(n);
                          setJumpPageInput('');
                        }}
                        className="inline-flex items-center gap-1 px-2 text-[11px]"
                      >
                        <span>Page</span>
                        <input
                          type="number"
                          min={1}
                          max={totalPages}
                          value={jumpPageInput}
                          onChange={(e) => setJumpPageInput(e.target.value)}
                          placeholder={String(serverPage)}
                          className="w-16 px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-center font-bold tabular-nums"
                        />
                        <span>of <strong>{totalPages.toLocaleString()}</strong></span>
                      </form>
                      <button
                        type="button"
                        disabled={running || serverPage >= totalPages}
                        onClick={() => goToServerPage(serverPage + 1)}
                        className="px-2.5 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-[#509EE3] cursor-pointer"
                      >
                        Next ›
                      </button>
                      <button
                        type="button"
                        disabled={running || serverPage >= totalPages}
                        onClick={() => goToServerPage(totalPages)}
                        className="px-2.5 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-[#509EE3] cursor-pointer"
                      >
                        Last »
                      </button>
                    </div>
                  </div>
                );
              })()}
            </>
          ) : (
            <div className="h-[400px] flex items-center justify-center text-xs text-[#8D93A5]">
              {running ? 'Running DuckDB query...' : 'Select a dataset or ask WonderBot on the right to begin.'}
            </div>
          )}
        </div>
      </div>

      {/* ================================================================== */}
      {/* BOTTOM METABASE FOOTER BAR (Screenshots 1, 2, 3)                   */}
      {/* ================================================================== */}
      <div className="px-5 py-2.5 border-t border-[#F0F3F6] dark:border-slate-800 bg-[#F9FBFC] dark:bg-slate-900 flex items-center justify-between gap-3 text-xs">
        {/* Left: [ Visualization | ⚙ ] */}
        <div className="inline-flex items-center rounded-lg bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3] font-semibold overflow-hidden border border-[#509EE3]/25">
          <button
            onClick={() => setOpenPanel(openPanel === 'viz' ? 'none' : 'viz')}
            className="px-3 py-1.5 hover:bg-[#509EE3]/10 cursor-pointer"
          >
            Visualization
          </button>
          <button
            onClick={() => setOpenPanel(openPanel === 'viz' ? 'none' : 'viz')}
            className="px-2 py-1.5 border-l border-[#509EE3]/25 hover:bg-[#509EE3]/10 cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Center: Segmented [ Table | Chart ] Pill */}
        <div className="inline-flex items-center rounded-full bg-[#E8EDF3] dark:bg-slate-800 p-0.5">
          <button
            onClick={() => setViewMode('table')}
            title="Table view"
            className={`px-3 py-1 rounded-full transition cursor-pointer ${
              viewMode === 'table' ? 'bg-[#509EE3] text-white shadow-2xs' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <Table2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setViewMode('chart')}
            title="Chart view"
            className={`px-3 py-1 rounded-full transition cursor-pointer ${
              viewMode === 'chart' ? 'bg-[#509EE3] text-white shadow-2xs' : 'text-[#696E7B] dark:text-slate-400'
            }`}
          >
            <BarChart2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right: Showing X rows ⚡ Yms ☁ */}
        <div className="flex items-center gap-3 text-[11.5px] text-[#696E7B] dark:text-slate-400">
          {result && (
            <>
              <span className="font-medium">
                {result.totalSourceRows && result.totalSourceRows > result.rowCount
                  ? `Showing ${((serverPage - 1) * serverPageSize + 1).toLocaleString()}–${Math.min(result.totalSourceRows, (serverPage - 1) * serverPageSize + result.rows.length).toLocaleString()} of ${result.totalSourceRows.toLocaleString()} rows`
                  : `Showing ${result.rowCount.toLocaleString()} rows`}
              </span>
              <span className="inline-flex items-center gap-0.5">
                ⚡ {result.executionMs}ms
              </span>
              <button
                onClick={downloadResultsExcel}
                title="Download results (.xlsx)"
                className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[#696E7B] hover:text-[#509EE3] cursor-pointer"
              >
                <CloudDownload className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Save / Pin Modal (Adaptive Light & Dark!) */}
      {saveModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 shadow-2xl p-6 space-y-4">
            <h3 className="text-base font-bold text-[#22242B] dark:text-white">Save Exploration</h3>
            <div>
              <label className="text-xs font-semibold text-[#696E7B] dark:text-slate-400">Name</label>
              <input
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="e.g., Revenue by Subscription Plan"
                className="mt-1 w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-sm text-[#22242B] dark:text-white"
              />
            </div>
            {dashboards.length > 0 && (
              <div>
                <label className="text-xs font-semibold text-[#696E7B] dark:text-slate-400">Pin to Dashboard</label>
                <select
                  value={pinDashId}
                  onChange={(e) => setPinDashId(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-sm text-[#22242B] dark:text-white"
                >
                  {dashboards.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setSaveModal(false)} className="px-3.5 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 text-xs font-semibold cursor-pointer">
                Cancel
              </button>
              <button onClick={() => handleSave(false)} className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold cursor-pointer">
                Save Only
              </button>
              <button
                onClick={() => handleSave(true)}
                className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Pin className="w-3.5 h-3.5" /> Save &amp; Pin
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explain Spike / Drop Modal */}
      {explainModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-700 shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold flex items-center gap-2 text-[#22242B] dark:text-white">
                <Sparkles className="w-5 h-5 text-amber-500" /> Explain Change (Contribution Waterfall)
              </h3>
              <button onClick={() => setExplainModal(false)} className="text-slate-400 cursor-pointer">✕</button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <input
                value={explainPeriods.a}
                onChange={(e) => setExplainPeriods({ ...explainPeriods, a: e.target.value })}
                placeholder="Period A"
                className="px-3 py-2 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              />
              <input
                value={explainPeriods.b}
                onChange={(e) => setExplainPeriods({ ...explainPeriods, b: e.target.value })}
                placeholder="Period B"
                className="px-3 py-2 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              />
              <button onClick={runExplain} className="px-3 py-2 rounded-lg bg-[#509EE3] text-white font-bold cursor-pointer">
                Analyze Drivers
              </button>
            </div>
            {explainResult && (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-[#EEF6FC] dark:bg-sky-500/10 border border-[#509EE3]/30 text-xs">
                  <MarkdownView text={explainResult.summary} compact />
                  {(explainResult.warnings || []).map((w) => (
                    <span key={w} role="note" className="block mt-1.5 text-[11.5px] text-amber-700 dark:text-amber-300">⚠ {w}</span>
                  ))}
                </div>
                <VisualRenderer
                  config={{
                    chartType: 'waterfall',
                    title: `Drivers by ${explainResult.dimensionUsed}`,
                    xField: 'label',
                    yFields: ['contribution'],
                    palette: 'powerbi',
                    numberFormat: chartConfig.numberFormat,
                    currencySymbol: '$'
                  }}
                  rows={explainResult.drivers}
                  columns={[
                    { name: 'label', type: 'VARCHAR' },
                    { name: 'contribution', type: 'DOUBLE' }
                  ]}
                  darkMode={darkMode}
                  height={270}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
