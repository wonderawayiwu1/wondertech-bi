import React, { useEffect, useMemo, useRef, useState } from 'react';
import { buildHeatmapMatrix, heatmapColor, heatmapColorScale, heatmapTextColor, HEATMAP_DIVERGING, HEATMAP_SEQUENTIAL } from '@wondertech/shared';
import * as echarts from 'echarts';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  flexRender,
  createColumnHelper,
  type SortingState
} from '@tanstack/react-table';
import * as XLSX from 'xlsx';
import {
  ArrowUpRight,
  ArrowDownRight,
  Download,
  Search,
  Sparkles,
  ArrowUpDown,
  Filter,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react';
import type { ChartConfig, NumberFormatType } from '@wondertech/shared';
import { COLOR_PALETTES } from '@wondertech/shared';
import { ErrorBoundary } from '../components/ErrorBoundary';

/** Coerce any cell value to a finite number (handles '1,234.5', '$99', bigint strings, null). */
function toNum(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).replace(/[^0-9.eE+-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function formatMetricValue(
  val: unknown,
  format: NumberFormatType = 'number',
  currencySymbol = '$'
): string {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val);

  if (format === 'percent') return `${Number(n.toFixed(2)).toLocaleString()}%`;
  if (format === 'integer') return Math.round(n).toLocaleString();
  if (format === 'currency') {
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1e9) return `${sign}${currencySymbol}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}${currencySymbol}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e4) return `${sign}${currencySymbol}${(abs / 1e3).toFixed(1)}K`;
    return `${sign}${currencySymbol}${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  }
  if (format === 'compact') {
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  }
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function linearRegression(values: number[]): { slope: number; intercept: number; r2: number; fitted: number[] } {
  const n = values.length;
  if (n < 2) return { slope: 0, intercept: values[0] || 0, r2: 0, fitted: values };
  let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += values[i];
    sumXY += i * values[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  const slope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0;
  const intercept = (sumY - slope * sumX) / n;
  const fitted = values.map((_, i) => Math.round((intercept + slope * i) * 100) / 100);
  const meanY = sumY / n;
  let ssTot = 0, ssRes = 0;
  for (let i = 0; i < n; i++) {
    ssTot += (values[i] - meanY) ** 2;
    ssRes += (values[i] - fitted[i]) ** 2;
  }
  const r2 = ssTot > 0 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0;
  return { slope, intercept, r2: Math.round(r2 * 100) / 100, fitted };
}

function detectAnomaliesZScore(values: number[], threshold = 1.65): { index: number; value: number; z: number }[] {
  if (values.length < 5) return [];
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  const std = Math.sqrt(variance);
  if (std === 0) return [];
  const out: { index: number; value: number; z: number }[] = [];
  values.forEach((v, idx) => {
    const z = (v - mean) / std;
    if (Math.abs(z) >= threshold) {
      out.push({ index: idx, value: v, z: Math.round(z * 100) / 100 });
    }
  });
  return out;
}

/**
 * Automatically compute the ideal height for any visual based on chart type
 * and actual data volume so charts, maps, tables, and KPIs fit completely
 * without clipping, overflowing, or wasting space.
 */
export function computeDynamicVisualHeight(
  config: ChartConfig,
  rows: Record<string, unknown>[],
  columns: { name: string; type: string }[]
): number {
  const n = rows.length;
  switch (config.chartType) {
    case 'kpi':
      return config.kpiSparkline && n > 1 ? 156 : 112;
    case 'gauge':
      return 230;
    case 'map':
      return 480;
    case 'bar_horizontal':
    case 'bullet': {
      const xKey = config.xField || columns[0]?.name;
      const maxLen = xKey ? Math.max(0, ...rows.map((r) => String(r[xKey] ?? '').length)) : 0;
      const perRow = maxLen > 28 ? 44 : 36;
      return Math.min(720, Math.max(300, Math.min(n, 16) * perRow + 84));
    }
    case 'heatmap': {
      const rowsInMatrix = buildHeatmapMatrix(rows, columns, config).ys.length;
      return Math.min(640, Math.max(300, rowsInMatrix * 40 + 130));
    }
    case 'treemap':
    case 'sunburst':
    case 'sankey':
    case 'funnel':
    case 'radar':
    case 'scatter':
      return 410;
    case 'combo':
    case 'waterfall':
      return 380;
    case 'donut':
    case 'pie':
      return Math.min(440, Math.max(320, 260 + Math.min(n, 10) * 16));
    case 'bar':
    case 'bar_stacked':
    case 'bar_stacked_100':
    case 'line':
    case 'area':
    case 'area_stacked': {
      const xKey = config.xField || columns[0]?.name;
      const maxLen = xKey ? Math.max(0, ...rows.map((r) => String(r[xKey] ?? '').length)) : 0;
      const labelExtra = maxLen > 18 ? 90 : maxLen > 10 ? 55 : 0;
      return Math.min(540, (config.showDataZoom || n > 12 ? 400 : 350) + labelExtra);
    }
    default:
      return 360;
  }
}

export interface VisualRendererProps {
  config: ChartConfig;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  darkMode?: boolean;
  height?: number | string;
  whatIfPercent?: number;
  onDataClick?: (field: string, value: string, row?: Record<string, unknown>) => void;
  onChartReady?: (instance: echarts.ECharts | null) => void;
  /** Values currently selected in page slicers; a map zooms to and highlights a matching region. */
  focusValues?: string[];
}

/**
 * Public entry point. Each visual kind is its own component so React hook order
 * never changes when the user switches chart type (that crashed the whole app before),
 * and every visual is isolated by an Error Boundary.
 */
export const VisualRenderer: React.FC<VisualRendererProps> = (props) => {
  const safeRows = Array.isArray(props.rows) ? props.rows.filter((r) => r && typeof r === 'object') : [];
  const safeCols = Array.isArray(props.columns) && props.columns.length > 0
    ? props.columns
    : safeRows[0]
      ? Object.keys(safeRows[0]).map((name) => ({ name, type: typeof safeRows[0][name] === 'number' ? 'DOUBLE' : 'VARCHAR' }))
      : [];
  const config: ChartConfig = {
    ...(props.config || ({} as ChartConfig)),
    palette: props.config?.palette || 'powerbi',
    numberFormat: props.config?.numberFormat || 'number',
    chartType: props.config?.chartType || 'bar',
    yFields: Array.isArray(props.config?.yFields) ? props.config.yFields : []
  };
  const resolvedHeight =
    props.height === undefined || props.height === 'auto'
      ? computeDynamicVisualHeight(config, safeRows, safeCols)
      : props.height;

  if (safeRows.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center text-center text-xs text-slate-400 gap-1"
        style={{ height: typeof resolvedHeight === 'number' ? `${Math.min(resolvedHeight, 160)}px` : '140px' }}
      >
        <span className="font-semibold">No rows to display</span>
        <span className="text-[11px]">The query ran successfully but returned 0 rows (check filters).</span>
      </div>
    );
  }

  return (
    <ErrorBoundary variant="card" label={`Visual "${config.title || config.chartType}"`} resetKey={`${config.chartType}|${safeRows.length}|${props.darkMode}`}>
      <VisualRendererCore {...props} config={config} rows={safeRows} columns={safeCols} height={resolvedHeight} />
    </ErrorBoundary>
  );
};

const VisualRendererCore: React.FC<VisualRendererProps> = ({
  config,
  rows,
  columns,
  darkMode = true,
  height = 'auto',
  whatIfPercent = 0,
  onDataClick,
  onChartReady,
  focusValues
}) => {
  // Per-visual dynamic Power BI filters (up to 10 filterable columns universally on any dataset & visual)
  const [localFilters, setLocalFilters] = useState<Record<string, string>>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [showAllLocalDims, setShowAllLocalDims] = useState(false);

  // Reset local filters when the underlying dataset columns change
  const colSig = columns.map((c) => c.name).join('|');
  useEffect(() => {
    setLocalFilters({});
    setShowAllLocalDims(false);
  }, [colSig, config.chartType]);

  // Discover up to 10 filterable categorical, text, date, or discrete low-cardinality columns
  const filterableDims = useMemo(() => {
    if (rows.length <= 1 || config.chartType === 'kpi' || config.chartType === 'multi_kpi') return [];
    const dims: { name: string; values: string[] }[] = [];
    for (const c of columns) {
      if (isIdName(c.name)) continue;
      const numeric = isNumericCol(c, rows);
      const uniq = new Set<string>();
      for (const r of rows) {
        const v = r[c.name];
        if (v !== null && v !== undefined && String(v).trim() !== '') {
          uniq.add(String(v));
          if (uniq.size > 500) break;
        }
      }
      // Allow discrete low-cardinality numeric dimensions (e.g. year, term, rating) up to 30 distinct values
      const maxDistinct = numeric ? 30 : 500;
      if (uniq.size >= 2 && uniq.size <= maxDistinct) {
        dims.push({ name: c.name, values: [...uniq].sort((a, b) => a.localeCompare(b)) });
      }
    }
    return dims.slice(0, 10);
  }, [rows, columns, config.chartType]);

  const activeLocalFilterCount = Object.values(localFilters).filter((v) => v && v !== 'ALL').length;

  // Apply per-visual filters + live What-If scenario multiplier
  const displayRows = useMemo(() => {
    let filtered = rows;
    if (activeLocalFilterCount > 0) {
      filtered = rows.filter((r) =>
        Object.entries(localFilters).every(([col, val]) => !val || val === 'ALL' || String(r[col] ?? '') === val)
      );
    }
    if (!whatIfPercent || whatIfPercent === 0) return filtered;
    const mult = 1 + whatIfPercent / 100;
    return filtered.map((r) => {
      const next = { ...r };
      for (const yf of config.yFields || []) {
        if (typeof next[yf] === 'number' && !/(pct|percent|rate|margin_pct|count|orders|score|rating)/i.test(yf)) {
          next[yf] = Math.round((next[yf] as number) * mult * 100) / 100;
        }
      }
      if (config.secondaryYField && typeof next[config.secondaryYField] === 'number' && !/(pct|percent|rate|count|orders)/i.test(config.secondaryYField)) {
        next[config.secondaryYField] = Math.round((next[config.secondaryYField] as number) * mult * 100) / 100;
      }
      return next;
    });
  }, [rows, localFilters, activeLocalFilterCount, whatIfPercent, config.yFields, config.secondaryYField]);

  const palette = COLOR_PALETTES[config.palette] || COLOR_PALETTES.powerbi;
  const xField = config.xField && columns.some((c) => c.name === config.xField) ? config.xField : columns[0]?.name || '';
  const validY = (config.yFields || []).filter((f) => columns.some((c) => c.name === f));
  const yFields = validY.length ? validY : [columns[columns.length - 1]?.name].filter(Boolean);
  const primaryY = yFields[0] || '';

  const showFilterBarAlways =
    filterableDims.length > 0 &&
    (config.chartType === 'table' || config.chartType === 'pivot' || config.chartType === 'cards' || config.chartType === 'map');

  const renderVisualFilterBar = () => {
    if (filterableDims.length === 0) return null;
    if (!showFilterBarAlways && !filtersOpen && activeLocalFilterCount === 0) {
      return (
        <div className="flex justify-end mb-1.5 no-print">
          <button
            type="button"
            onClick={() => setFiltersOpen(true)}
            className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-md border border-[#E2E8F0] dark:border-slate-700 text-[#696E7B] dark:text-slate-400 hover:border-[#509EE3] hover:text-[#509EE3] cursor-pointer transition"
          >
            <Filter className="w-3 h-3" /> Slice / Filter ({filterableDims.length})
          </button>
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-center gap-2 mb-2 px-2.5 py-1.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-900/70 border border-[#E8EDF3] dark:border-slate-800 text-[11px] no-print">
        <span className="inline-flex items-center gap-1 font-bold text-[#509EE3] shrink-0">
          <Filter className="w-3 h-3" /> Filter:
        </span>
        {(showAllLocalDims ? filterableDims : filterableDims.slice(0, 5)).map((dim) => (
          <label key={dim.name} className="inline-flex items-center gap-1.5">
            <span className="text-[#696E7B] dark:text-slate-400 font-semibold">{labelOf(dim.name)}:</span>
            <select
              value={localFilters[dim.name] || 'ALL'}
              onChange={(e) => setLocalFilters((prev) => ({ ...prev, [dim.name]: e.target.value }))}
              className="px-2 py-0.5 rounded-lg bg-white dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-[#22242B] dark:text-slate-100 text-[11px] max-w-[175px] focus:outline-none focus:border-[#509EE3] cursor-pointer"
            >
              <option value="ALL">All ({dim.values.length})</option>
              {dim.values.map((v) => (
                <option key={v} value={v}>
                  {formatFilterOption(v)}
                </option>
              ))}
            </select>
          </label>
        ))}
        {filterableDims.length > 5 && (
          <button
            type="button"
            onClick={() => setShowAllLocalDims((prev) => !prev)}
            className="px-2 py-0.5 rounded-full border border-[#509EE3]/40 bg-[#EEF6FC] dark:bg-sky-500/15 text-[#2C6FA8] dark:text-sky-300 font-bold hover:bg-[#509EE3] hover:text-white transition cursor-pointer"
          >
            {showAllLocalDims ? 'Less' : `+${filterableDims.length - 5} More`}
          </button>
        )}
        {activeLocalFilterCount > 0 && (
          <button
            type="button"
            onClick={() => setLocalFilters({})}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400 font-bold hover:underline cursor-pointer"
          >
            <X className="w-3 h-3" /> Reset
          </button>
        )}
        {!showFilterBarAlways && activeLocalFilterCount === 0 && (
          <button
            type="button"
            onClick={() => setFiltersOpen(false)}
            className="ml-auto text-slate-400 hover:text-slate-600 cursor-pointer"
            title="Hide filter bar"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  };

  if (config.chartType === 'kpi') {
    return <KpiVisual config={config} rows={displayRows} primaryY={primaryY} palette={palette} darkMode={darkMode} />;
  }

  if (config.chartType === 'multi_kpi') {
    return <MultiKpiVisual config={config} rows={displayRows} columns={columns} palette={palette} />;
  }

  if (displayRows.length === 0) {
    return (
      <div>
        {renderVisualFilterBar()}
        <div className="py-8 text-center text-xs text-slate-400">
          No matching rows for the selected visual filter.{' '}
          <button type="button" onClick={() => setLocalFilters({})} className="text-[#509EE3] font-bold hover:underline cursor-pointer">
            Reset filter
          </button>
        </div>
      </div>
    );
  }

  if (config.chartType === 'map') {
    return (
      <div>
        {renderVisualFilterBar()}
        <MapVisual
          config={config}
          rows={displayRows}
          columns={columns}
          palette={palette}
          darkMode={darkMode}
          height={typeof height === 'number' ? Math.max(height, 440) : height}
          onDataClick={onDataClick}
          focusValues={focusValues}
        />
      </div>
    );
  }

  if (config.chartType === 'cards') {
    return (
      <div>
        {renderVisualFilterBar()}
        <CardsVisual config={config} rows={displayRows} columns={columns} palette={palette} onDataClick={onDataClick} />
      </div>
    );
  }

  if (config.chartType === 'decomp_tree') {
    return (
      <div>
        {renderVisualFilterBar()}
        <DecompositionTreeVisual config={config} rows={displayRows} columns={columns} palette={palette} />
      </div>
    );
  }

  if (config.chartType === 'key_influencers') {
    return <KeyInfluencersVisual config={config} rows={displayRows} palette={palette} />;
  }

  if (config.chartType === 'small_multiples') {
    return (
      <div>
        {renderVisualFilterBar()}
        <SmallMultiplesVisual config={config} rows={displayRows} columns={columns} palette={palette} darkMode={darkMode} />
      </div>
    );
  }

  if (config.chartType === 'cohort') {
    return <CohortRetentionVisual rows={displayRows} columns={columns} />;
  }

  if (config.chartType === 'table' || config.chartType === 'pivot') {
    return (
      <div>
        {renderVisualFilterBar()}
        <DataGridVisual
          rows={displayRows}
          columns={columns}
          config={config}
          darkMode={darkMode}
          onRowClick={(r) => xField && onDataClick?.(xField, String(r[xField] ?? ''), r)}
        />
      </div>
    );
  }

  return (
    <div>
      {renderVisualFilterBar()}
      <EChartVisual
        config={{ ...config, secondaryYField: config.secondaryYField && columns.some((c) => c.name === config.secondaryYField) ? config.secondaryYField : undefined }}
        displayRows={displayRows}
        columns={columns}
        darkMode={darkMode}
        height={height}
        palette={palette}
        xField={xField}
        yFields={yFields}
        primaryY={primaryY}
        onDataClick={onDataClick}
        onChartReady={onChartReady}
      />
    </div>
  );
};

const KpiVisual: React.FC<{
  config: ChartConfig;
  rows: Record<string, unknown>[];
  primaryY: string;
  palette: string[];
  darkMode: boolean;
}> = ({ config, rows, primaryY, palette, darkMode }) => {
  const val = rows[0]?.[primaryY] ?? null;
  // Live period-over-period change: a KPI query that also returns the previous period (cy -> py, current -> previous /
  // prior) gets its % change computed from the data, so it stays correct under every slicer. A fixed
  // kpiDeltaPercent from the saved config is only used when no comparison column exists.
  const liveDelta = (() => {
    const row = rows[0];
    if (!row || rows.length !== 1) return undefined;
    const cands = [
      primaryY.replace(/(^|_)cy(_|$)/i, '$1py$2'),
      primaryY.replace(/(^|_)current(_|$)/i, '$1previous$2'),
      primaryY.replace(/(^|_)current(_|$)/i, '$1prior$2'),
      `${primaryY}_py`,
      `${primaryY}_prev`
    ].filter((k) => k !== primaryY && k in row);
    if (cands.length === 0) return undefined;
    const cur = toNum(row[primaryY]);
    const prev = toNum(row[cands[0]]);
    if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return undefined;
    return Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
  })();
  const delta = liveDelta ?? config.kpiDeltaPercent;
  // Only draw a sparkline from REAL rows — never fabricate a trend from a single value
  const sparkValues = rows.length > 1 ? rows.map((r) => toNum(r[primaryY])) : [];
  const max = Math.max(...sparkValues.map(Math.abs), 1);

  return (
    <div className="flex flex-col items-center justify-center text-center h-full py-2">
      <div className="flex flex-col items-center">
        <div
          className="font-display text-[36px] md:text-[42px] font-extrabold tracking-tight tabular-nums leading-none"
          style={{ color: darkMode ? '#f8fafc' : '#0f172a' }}
        >
          {
            // Period-over-period change KPIs (MoM / QoQ / YoY / growth) are signed: +6.9%, -2.1%
            (/(^|[^a-z])(mom|qoq|yoy|change|growth|delta)([^a-z]|$)/i.test(`${primaryY} ${config.title || ''}`) &&
            toNum(val) > 0
              ? '+'
              : '') + formatMetricValue(val, config.numberFormat, config.currencySymbol)
          }
        </div>
        {primaryY && (
          <div className="mt-2.5 inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-500/75" />
            <span>{labelOf(primaryY)}</span>
          </div>
        )}
        {delta !== undefined && delta !== null && Number.isFinite(delta) && (
          <div className="mt-2.5 flex items-center justify-center gap-2">
            <span
              className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-xs font-bold ${
                delta >= 0
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                  : 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30'
              }`}
            >
              {delta >= 0 ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
              {delta >= 0 ? '+' : ''}
              {delta}%
            </span>
            {config.kpiComparisonText && <span className="text-xs text-slate-400">{config.kpiComparisonText}</span>}
          </div>
        )}
      </div>
      {config.kpiSparkline && sparkValues.length > 1 && (
        <div className="mt-3 h-10 flex items-end gap-1">
          {sparkValues.slice(-24).map((sv, i, arr) => (
            <div
              key={i}
              className="flex-1 rounded-t-sm transition-all"
              style={{
                height: `${Math.max(12, Math.round((Math.abs(sv) / max) * 100))}%`,
                background: i === arr.length - 1 ? palette[0] : `${palette[0]}55`
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const isNumericCol = (c: { name: string; type: string }, rows: Record<string, unknown>[]) =>
  /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL)/i.test(c.type) || typeof rows[0]?.[c.name] === 'number';
const isPctName = (n: string) => /(pct|percent|share|^of_votes$)/i.test(n);
const isIdName = (n: string) => /(^id$|_id$|^sn$|^sno$|_no$)/i.test(n);
const labelOf = (n: string) =>
  /^(pct|percent|share)$/i.test(n)
    ? '% of Total'
    : n.replace(/_pct$/i, ' %').replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
const fmtCell = (name: string, v: unknown, config: ChartConfig) =>
  typeof v === 'number' || (v !== null && v !== '' && Number.isFinite(Number(v)) && typeof v !== 'string')
    ? formatMetricValue(v, isPctName(name) ? 'percent' : config.fieldFormats?.[name] || (config.numberFormat === 'currency' ? 'currency' : 'number'), config.currencySymbol)
    : String(v ?? '—');

/** Accent colour for a row: explicit category colours first, then the palette by position. */
function accentFor(config: ChartConfig, row: Record<string, unknown>, idx: number, palette: string[]): string {
  const key = config.colorField ? String(row[config.colorField] ?? '') : '';
  if (key && config.categoryColors?.[key]) return config.categoryColors[key];
  for (const v of Object.values(row)) {
    if (typeof v === 'string' && config.categoryColors?.[v]) return config.categoryColors[v];
  }
  return palette[idx % palette.length];
}

/** Power BI "multi-row card": one result row shown as a row of coloured KPI tiles. */
const MultiKpiVisual: React.FC<{
  config: ChartConfig;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  palette: string[];
}> = ({ config, rows, columns, palette }) => {
  const row = rows[0] || {};
  const cols = columns.filter((c) => !isIdName(c.name));
  return (
    <div className="grid gap-3 h-full" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${cols.length > 4 ? 130 : 160}px, 1fr))` }}>
      {cols.map((c, i) => {
        const color = config.categoryColors?.[c.name] || palette[i % palette.length];
        return (
          <div
            key={c.name}
            className="rounded-xl px-4 py-3.5 flex flex-col items-center justify-center text-center border bg-white/80 dark:bg-slate-900/80 shadow-2xs hover:-translate-y-0.5 transition-all duration-200"
            style={{ borderColor: `${color}40`, background: `${color}0D` }}
          >
            <div className="font-display text-2xl md:text-3xl font-extrabold tabular-nums text-slate-900 dark:text-white truncate max-w-full">
              {fmtCell(c.name, row[c.name], config)}
            </div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mt-1 flex items-center justify-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} />
              <span className="truncate">{labelOf(c.name)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
};

/**
 * One card per row. "strip" = compact tiles (party + seats) in a horizontally scrolling strip;
 * "record" = large detail cards (winner / runner-up / 2nd runner-up). Clicking a card cross-filters.
 */
const CardsVisual: React.FC<{
  config: ChartConfig;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  palette: string[];
  onDataClick?: VisualRendererProps['onDataClick'];
}> = ({ config, rows, columns, palette, onDataClick }) => {
  const textCols = columns.filter((c) => !isNumericCol(c, rows) && !isIdName(c.name));
  const numCols = columns.filter((c) => isNumericCol(c, rows) && !isIdName(c.name));
  const headCol = (config.xField && columns.some((c) => c.name === config.xField) ? config.xField : textCols[0]?.name) || columns[0]?.name;
  const style = config.cardStyle || (rows.length <= 4 && columns.length >= 4 ? 'record' : 'strip');
  const click = (row: Record<string, unknown>) => headCol && onDataClick?.(headCol, String(row[headCol] ?? ''), row);

  if (style === 'strip') {
    const valueCol = (config.yFields || []).find((f) => numCols.some((c) => c.name === f)) || numCols[0]?.name;
    const subCols = textCols.filter((c) => c.name !== headCol).slice(0, 1);
    return (
      <div className="flex gap-2.5 overflow-x-auto pb-1 h-full items-stretch">
        {rows.map((row, i) => {
          const color = accentFor(config, row, i, palette);
          return (
            <button
              key={i}
              type="button"
              onClick={() => click(row)}
              className="min-w-[104px] shrink-0 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/40 hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 px-3.5 py-3 flex flex-col items-center justify-center text-center cursor-pointer"
              title={String(row[headCol] ?? '')}
            >
              <span className="w-2 h-2 rounded-full mb-1.5" style={{ background: color }} />
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 leading-tight line-clamp-2 max-w-[110px]">
                {String(row[headCol] ?? '—').replace(/^.* - /, '')}
              </span>
              {subCols.map((c) => (
                <span key={c.name} className="text-[10px] text-slate-400 truncate max-w-[110px] mt-0.5">{String(row[c.name] ?? '')}</span>
              ))}
              {valueCol && (
                <span className="mt-1.5 text-xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {fmtCell(valueCol, row[valueCol], config)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  // Record cards: a position-like column is the badge (WON / RUNNER UP / 2ND RUNNER UP), a name column the headline.
  const looksLikePosition = (c: { name: string }) =>
    /(position|rank|status|result|outcome|role|place|label)/i.test(c.name) ||
    rows.some((r) => /^(won|winner|winning|runner|lost|2nd|3rd|first|second|third)/i.test(String(r[c.name] ?? '')));
  const badgeCol = textCols.length >= 2 ? (textCols.find(looksLikePosition) || textCols[0]).name : undefined;
  const titleCol = badgeCol
    ? (textCols.find((c) => c.name !== badgeCol && /(candidate|name|title|winner)/i.test(c.name)) || textCols.find((c) => c.name !== badgeCol)!).name
    : headCol;
  const restText = textCols.filter((c) => c.name !== badgeCol && c.name !== titleCol);
  const visibleRows = rows.length > 6 ? rows.slice(0, 3) : rows;
  const podiumColor = (badgeText: string, idx: number, row: Record<string, unknown>) => {
    const b = badgeText.toLowerCase();
    if (/won|winner|1st|first/.test(b)) return '#16A34A';
    if (/2nd|second runner|3rd|third/.test(b)) return '#F97316';
    if (/runner/.test(b)) return '#2563EB';
    return accentFor(config, row, idx, ['#16A34A', '#2563EB', '#F97316', ...palette]);
  };
  return (
    <div className="space-y-2 h-full">
      {rows.length > 6 && (
        <div className="text-[11px] text-[#696E7B] dark:text-slate-400">
          Showing top 3 podium cards of {rows.length} rows (slicer filters to 1 entity on the live dashboard).
        </div>
      )}
      <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(220px, 1fr))` }}>
        {visibleRows.map((row, i) => {
          const badgeVal = badgeCol ? String(row[badgeCol] ?? '') : '';
          const color = podiumColor(badgeVal, i, row);
          return (
            <button
              key={i}
              type="button"
              onClick={() => click(row)}
              className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden text-center flex flex-col items-center p-5 hover:shadow-lg hover:border-indigo-300 dark:hover:border-indigo-500/40 hover:-translate-y-0.5 transition-all duration-200 cursor-pointer"
            >
              {badgeVal && (
                <span
                  className="px-3 py-1 rounded-full text-[10.5px] font-bold uppercase tracking-wider mb-3"
                  style={{ background: `${color}18`, color }}
                >
                  {badgeVal}
                </span>
              )}
              <span className="text-sm md:text-base font-bold text-slate-900 dark:text-white leading-snug">
                {String(row[titleCol] ?? '—')}
              </span>
              {restText.map((c) => (
                <span
                  key={c.name}
                  className="mt-1 text-xs font-medium text-slate-500 dark:text-slate-400"
                >
                  {String(row[c.name] ?? '')}
                </span>
              ))}
              <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 w-full space-y-1.5">
                {numCols.map((c) => (
                  <div key={c.name} className="flex items-center justify-between text-xs px-1">
                    <span className="text-slate-500 dark:text-slate-400">{labelOf(c.name)}</span>
                    <span className="font-bold tabular-nums text-slate-900 dark:text-white">{fmtCell(c.name, row[c.name], config)}</span>
                  </div>
                ))}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

interface EChartVisualProps {
  config: ChartConfig;
  displayRows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  darkMode: boolean;
  height: number | string;
  palette: string[];
  xField: string;
  yFields: string[];
  primaryY: string;
  onDataClick?: VisualRendererProps['onDataClick'];
  onChartReady?: VisualRendererProps['onChartReady'];
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Turn ugly ISO timestamps like "2021-01-01 00:00:00" or "2021-01" into crisp Power BI labels ("Jan", "Feb" or "Jan '21"). */
function formatAxisLabels(rawLabels: string[]): string[] {
  if (rawLabels.length === 0) return rawLabels;
  const parsed = rawLabels.map((s) => {
    const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?$/.exec(s.trim());
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = m[3] ? Number(m[3]) : 1;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return { year, month, day, hasDay: Boolean(m[3]) };
  });
  const validCount = parsed.filter(Boolean).length;
  if (validCount < Math.max(2, Math.ceil(rawLabels.length * 0.75))) return rawLabels;
  const years = new Set(parsed.filter(Boolean).map((p) => p!.year));
  const allFirstOfMonth = parsed.filter(Boolean).every((p) => !p!.hasDay || p!.day === 1);
  return rawLabels.map((orig, i) => {
    const p = parsed[i];
    if (!p) return orig;
    const mon = SHORT_MONTHS[p.month - 1];
    if (allFirstOfMonth) {
      return years.size === 1 ? mon : `${mon} '${String(p.year).slice(2)}`;
    }
    return years.size === 1 ? `${mon} ${p.day}` : `${mon} ${p.day}, '${String(p.year).slice(2)}`;
  });
}

/** Filter dropdown label: "2021-01-01 00:00:00" -> "Jan 1, 2021", "2021-10" -> "Oct 2021"; other values unchanged. */
function formatFilterOption(v: string): string {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?$/.exec(String(v).trim());
  if (!m) return v;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return v;
  const mon = SHORT_MONTHS[month - 1];
  return m[3] && Number(m[3]) !== 1 ? `${mon} ${Number(m[3])}, ${m[1]}` : `${mon} ${m[1]}`;
}

function inferFieldFormat(fieldName: string | undefined, config: ChartConfig): NumberFormatType {
  if (!fieldName) return config.numberFormat || 'number';
  if (config.fieldFormats?.[fieldName]) return config.fieldFormats[fieldName];
  const f = fieldName.toLowerCase();
  if (/(pct|percent|rate|dti|share|margin|ratio|growth|mom|yoy)/.test(f)) return 'percent';
  if (/(amount|funded|received|revenue|sales|profit|cost|price|income|spend|payment|installment|budget|salary|balance)/.test(f)) return 'currency';
  if (/(count|applications|orders|units|seats|votes|qty|quantity|customers|users|loans|records)/.test(f)) return 'compact';
  return config.numberFormat || 'number';
}

const EChartVisual: React.FC<EChartVisualProps> = ({
  config,
  displayRows,
  columns,
  darkMode,
  height,
  palette,
  xField,
  yFields,
  primaryY,
  onDataClick,
  onChartReady
}) => {
  const chartDivRef = useRef<HTMLDivElement | null>(null);
  const chartInstRef = useRef<echarts.ECharts | null>(null);
  const clickRef = useRef(onDataClick);
  clickRef.current = onDataClick;
  const rowsRef = useRef(displayRows);
  rowsRef.current = displayRows;
  // The chart's own size (rounded to 16px to avoid re-layout churn): donut / pie legends are laid out from it.
  const [box, setBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Render ECharts Interactive Visual
  const option = useMemo(() => {
    const txt = darkMode ? '#cbd5e1' : '#334155';
    const subTxt = darkMode ? '#94a3b8' : '#64748b';
    const gridLine = darkMode ? '#1e293b' : '#e2e8f0';
    const tooltipBg = darkMode ? '#0f172a' : '#ffffff';
    const tooltipBorder = darkMode ? '#334155' : '#cbd5e1';

    const baseTooltip = {
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      textStyle: { color: darkMode ? '#f8fafc' : '#0f172a', fontSize: 12 }
    };

    const rawLabels = displayRows.map((r) => String(r[xField] ?? ''));
    const labels = formatAxisLabels(rawLabels);
    const primaryVals = displayRows.map((r) => toNum(r[primaryY]));

    // Gauge / Speedometer
    if (config.chartType === 'gauge') {
      const val = toNum(displayRows[0]?.[primaryY]);
      const maxVal = config.numberFormat === 'percent' ? Math.max(100, Math.ceil(val)) : Math.max(val * 1.35, (config.targetValue || 0) * 1.25, 10);
      return {
        color: palette,
        series: [
          {
            type: 'gauge',
            startAngle: 205,
            endAngle: -25,
            min: 0,
            max: maxVal,
            progress: { show: true, width: 15, roundCap: true },
            pointer: { show: true, length: '55%', width: 4 },
            axisLine: { roundCap: true, lineStyle: { width: 15, color: [[1, gridLine]] } },
            axisTick: { show: false },
            splitLine: { show: false },
            axisLabel: { show: false },
            title: { show: true, offsetCenter: [0, '68%'], fontSize: 11, color: subTxt },
            detail: {
              valueAnimation: true,
              fontSize: 22,
              fontWeight: 800,
              offsetCenter: [0, '28%'],
              color: darkMode ? '#f8fafc' : '#0f172a',
              formatter: (v: number) => formatMetricValue(v, config.numberFormat, config.currencySymbol)
            },
            data: [{ value: val, name: config.targetValue ? `Target: ${formatMetricValue(config.targetValue, config.numberFormat, config.currencySymbol)}` : '' }]
          }
        ]
      };
    }

    // Bullet Target Chart (Tableau Classic)
    if (config.chartType === 'bullet') {
      const targetVal = config.targetValue || (Math.max(...primaryVals, 1) * 0.9);
      return {
        color: palette,
        tooltip: { ...baseTooltip, trigger: 'axis' },
        grid: { left: 105, right: 24, top: 18, bottom: 28 },
        xAxis: { type: 'value', axisLabel: { color: txt }, splitLine: { lineStyle: { color: gridLine } } },
        yAxis: { type: 'category', data: labels, axisLabel: { color: txt } },
        series: [
          {
            name: 'Target Band',
            type: 'bar',
            barWidth: 22,
            barGap: '-100%',
            itemStyle: { color: darkMode ? '#1e293b' : '#e2e8f0', borderRadius: 4 },
            data: labels.map(() => Math.round(targetVal * 1.15))
          },
          {
            name: primaryY,
            type: 'bar',
            barWidth: 12,
            itemStyle: { color: palette[0], borderRadius: 4 },
            data: primaryVals,
            markLine: {
              symbol: 'none',
              lineStyle: { color: '#f59e0b', width: 2, type: 'dashed' },
              data: [{ xAxis: targetVal, name: 'Target' }]
            }
          }
        ]
      };
    }

    // Donut & Pie: the legend and the ring never overlap. Wide cards put the legend in its own column on the left and
    // centre the ring in the remaining space; narrow cards (phones, half-width tiles) put the legend under the ring,
    // wrapped onto rows, or a one-line legend with arrows when there are many items.
    if (config.chartType === 'donut' || config.chartType === 'pie') {
      const total = primaryVals.reduce((a, b) => a + b, 0);
      const pieData = displayRows.map((r) => {
        const name = String(r[xField] ?? 'Unknown');
        const color = config.categoryColors?.[name] || (config.colorField ? config.categoryColors?.[String(r[config.colorField] ?? '')] : undefined);
        return { name, value: toNum(r[primaryY]), ...(color ? { itemStyle: { color } } : {}) };
      });
      const pctOf = (name: string) => {
        const found = pieData.find((d) => d.name === name);
        return total > 0 && found ? ((found.value / total) * 100).toFixed(1) : '0.0';
      };
      const W = box.w || 520;
      const H = box.h || 300;
      const showLegend = config.showLegend !== false && pieData.length > 0;
      const n = pieData.length;
      const longest = Math.max(4, ...pieData.map((d) => d.name.length));
      // Approximate legend item width: dot + name + gap + "33.0%" at 12px.
      const itemW = (nameChars: number) => 22 + Math.min(nameChars, 26) * 6.6 + 44;
      const sideLegendW = Math.min(itemW(longest), W * 0.46);
      const ringSpaceSide = W - sideLegendW - 32;
      const sideFits = showLegend && ringSpaceSide >= 170 && H >= 180 && ringSpaceSide >= W * 0.42;

      type Layout = { cx: number; cy: number; outer: number; legend?: Record<string, unknown> };
      let layout: Layout;
      if (!showLegend) {
        layout = { cx: W / 2, cy: H / 2, outer: Math.max(40, Math.min(W, H) / 2 - 14) };
      } else if (sideFits) {
        const rowH = 24;
        const cx = sideLegendW + 32 + ringSpaceSide / 2;
        layout = {
          cx,
          cy: H / 2,
          outer: Math.max(48, Math.min(ringSpaceSide / 2 - 8, H / 2 - 14)),
          legend: {
            type: n * rowH > H - 24 ? 'scroll' : 'plain',
            orient: 'vertical',
            left: 12,
            top: 'middle',
            width: sideLegendW,
            height: H - 24,
            itemGap: 10,
            pageIconColor: darkMode ? '#cbd5e1' : '#475569',
            pageTextStyle: { color: subTxt }
          }
        };
      } else {
        // Below the ring: an aligned grid (equal-width columns, 2 on phones), names shortened only when they do not
        // fit. When the grid would take more than half the card, one row with ◀ ▶ arrows is used instead.
        const cols = W < 280 ? 1 : Math.max(2, Math.min(4, Math.floor((W - 16) / itemW(Math.min(longest, 18)))));
        const colW = (W - 16) / cols;
        const rows = Math.ceil(n / cols);
        const scroll = rows * 30 + 8 > H * 0.5;
        const legendH = scroll ? 30 : rows * 30 + 8;
        const ringH = H - legendH - 8;
        layout = {
          cx: W / 2,
          cy: ringH / 2 + 4,
          outer: Math.max(40, Math.min(W / 2 - 16, ringH / 2 - 8)),
          legend: {
            type: scroll ? 'scroll' : 'plain',
            orient: 'horizontal',
            left: 8,
            bottom: 4,
            width: W - 16,
            // The gap also spaces the wrapped rows; the name cell is narrowed by the same amount so columns stay aligned.
            itemGap: 10,
            pageIconColor: darkMode ? '#cbd5e1' : '#475569',
            pageTextStyle: { color: subTxt },
            // Name and % in separate cells: only the name is ever shortened, the percentage always shows.
            gridNameW: Math.max(36, (scroll ? Math.min(colW, 170) : colW) - 22 - 62 - 10)
          }
        };
      }
      const gridNameW = layout.legend?.gridNameW as number | undefined;
      if (layout.legend) delete layout.legend.gridNameW;
      const inner = config.chartType === 'donut' ? layout.outer * 0.64 : 0;
      const totalText = formatMetricValue(total, inferFieldFormat(primaryY, config), config.currencySymbol);
      // Centre total scales with the hole and never spills onto the ring.
      const totalFont = Math.max(11, Math.min(24, (inner * 1.55) / Math.max(4, totalText.length) * 1.35));
      const showCaption = inner >= 46;
      return {
        color: palette,
        tooltip: {
          ...baseTooltip,
          trigger: 'item',
          confine: true,
          formatter: (p: { name: string; value: number; percent: number }) =>
            `<strong>${p.name}</strong><br/>${formatMetricValue(p.value, inferFieldFormat(primaryY, config), config.currencySymbol)} (${p.percent}%)`
        },
        legend: layout.legend
          ? {
              icon: 'circle',
              itemWidth: 9,
              itemHeight: 9,
              textStyle: gridNameW
                ? {
                    color: txt,
                    fontSize: 11.5,
                    rich: {
                      n: { color: txt, fontSize: 11.5, lineHeight: 21, width: gridNameW, overflow: 'truncate', ellipsis: '…' },
                      p: { color: subTxt, fontSize: 11.5, lineHeight: 21, width: 46, align: 'right', padding: [0, 12, 0, 8] }
                    }
                  }
                : { color: txt, fontSize: 12 },
              tooltip: { show: true },
              formatter: (name: string) => (gridNameW ? `{n|${name}}{p|${pctOf(name)}%}` : `${name}   ${pctOf(name)}%`),
              ...layout.legend
            }
          : undefined,
        graphic:
          config.chartType === 'donut' && inner > 18
            ? [
                {
                  type: 'text',
                  x: layout.cx,
                  y: layout.cy - (showCaption ? 8 : 0),
                  style: { text: totalText, fill: darkMode ? '#f8fafc' : '#22242B', font: `800 ${totalFont}px Inter, sans-serif`, textAlign: 'center', textVerticalAlign: 'middle' },
                  silent: true
                },
                ...(showCaption
                  ? [
                      {
                        type: 'text',
                        x: layout.cx,
                        y: layout.cy + totalFont * 0.55 + 4,
                        style: { text: 'Total', fill: subTxt, font: '12px Inter, sans-serif', textAlign: 'center', textVerticalAlign: 'middle' },
                        silent: true
                      }
                    ]
                  : [])
              ]
            : undefined,
        series: [
          {
            type: 'pie',
            radius: config.chartType === 'donut' ? [inner, layout.outer] : layout.outer,
            center: [layout.cx, layout.cy],
            itemStyle: { borderRadius: 2, borderColor: darkMode ? '#0f172a' : '#ffffff', borderWidth: 2.5 },
            label: { show: false },
            data: pieData
          }
        ]
      };
    }

    // Treemap & Sunburst (Tableau Hierarchy)
    if (config.chartType === 'treemap' || config.chartType === 'sunburst') {
      let data: unknown[];
      if (config.seriesField && displayRows[0]?.[config.seriesField] !== undefined) {
        const grouped = new Map<string, { name: string; value: number }[]>();
        for (const r of displayRows) {
          const parent = String(r[config.seriesField] ?? 'Other');
          if (!grouped.has(parent)) grouped.set(parent, []);
          grouped.get(parent)!.push({ name: String(r[xField] ?? ''), value: toNum(r[primaryY]) });
        }
        data = Array.from(grouped.entries()).map(([name, children]) => ({ name, children }));
      } else {
        data = displayRows.map((r) => ({ name: String(r[xField] ?? ''), value: toNum(r[primaryY]) }));
      }
      return {
        color: palette,
        tooltip: {
          ...baseTooltip,
          formatter: (p: { name: string; value: number }) =>
            `<strong>${p.name}</strong><br/>${formatMetricValue(p.value, inferFieldFormat(primaryY, config), config.currencySymbol)}`
        },
        series: [
          config.chartType === 'treemap'
            ? {
                type: 'treemap',
                roam: false,
                breadcrumb: { show: false },
                itemStyle: { borderColor: darkMode ? '#0f172a' : '#fff', borderWidth: 2, gapWidth: 2 },
                label: { show: true, formatter: '{b}\n{c}', color: '#fff', fontSize: 11 },
                data
              }
            : {
                type: 'sunburst',
                radius: ['15%', '88%'],
                label: { color: '#fff', fontSize: 10 },
                data
              }
        ]
      };
    }

    // Funnel (Power BI Sales Pipeline)
    if (config.chartType === 'funnel') {
      return {
        color: palette,
        tooltip: { ...baseTooltip, trigger: 'item' },
        legend: { bottom: 0, textStyle: { color: txt, fontSize: 11 } },
        series: [
          {
            type: 'funnel',
            left: '10%',
            right: '10%',
            top: 12,
            bottom: 36,
            sort: 'descending',
            gap: 3,
            label: { show: true, position: 'inside', color: '#fff', fontWeight: 600, formatter: '{b}: {c}' },
            data: displayRows.map((r) => ({ name: String(r[xField] ?? ''), value: toNum(r[primaryY]) }))
          }
        ]
      };
    }

    // Waterfall Financial Bridge (Iconic Power BI Visual)
    if (config.chartType === 'waterfall') {
      let running = 0;
      const baseData: (number | string)[] = [];
      const posData: (number | string)[] = [];
      const negData: (number | string)[] = [];
      for (const v of primaryVals) {
        if (v >= 0) {
          baseData.push(Math.round(running * 100) / 100);
          posData.push(v);
          negData.push('-');
        } else {
          baseData.push(Math.round((running + v) * 100) / 100);
          posData.push('-');
          negData.push(Math.abs(v));
        }
        running += v;
      }
      // Add Total bar at end!
      const wfLabels = [...labels, 'Total'];
      baseData.push(0);
      posData.push('-');
      negData.push('-');
      const totalBar = [...labels.map(() => '-'), Math.round(running * 100) / 100];

      return {
        tooltip: { ...baseTooltip, trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 62, right: 20, top: 24, bottom: 38 },
        xAxis: { type: 'category', data: wfLabels, axisLabel: { color: txt, fontSize: 11 } },
        yAxis: {
          type: 'value',
          axisLabel: { color: txt, formatter: (v: number) => formatMetricValue(v, config.numberFormat, config.currencySymbol) },
          splitLine: { lineStyle: { color: gridLine } }
        },
        series: [
          { type: 'bar', stack: 'wf', itemStyle: { color: 'transparent' }, silent: true, data: baseData },
          {
            name: 'Increase',
            type: 'bar',
            stack: 'wf',
            itemStyle: { color: '#10b981', borderRadius: [5, 5, 0, 0] },
            label: { show: true, position: 'top', color: '#10b981', fontSize: 10, formatter: (p: { value: number }) => formatMetricValue(p.value, inferFieldFormat(primaryY, config), config.currencySymbol) },
            data: posData
          },
          {
            name: 'Decrease',
            type: 'bar',
            stack: 'wf',
            itemStyle: { color: '#f43f5e', borderRadius: [5, 5, 0, 0] },
            label: { show: true, position: 'bottom', color: '#f43f5e', fontSize: 10, formatter: (p: { value: number }) => '-' + formatMetricValue(p.value, inferFieldFormat(primaryY, config), config.currencySymbol) },
            data: negData
          },
          {
            name: 'Net Total',
            type: 'bar',
            stack: 'wf',
            itemStyle: { color: palette[0], borderRadius: [5, 5, 0, 0] },
            label: { show: true, position: 'top', color: txt, fontWeight: 700, fontSize: 10, formatter: (p: { value: number }) => formatMetricValue(p.value, inferFieldFormat(primaryY, config), config.currencySymbol) },
            data: totalBar
          }
        ]
      };
    }

    // Heatmap matrix (risk matrix / region x year / model x task): row x column grid, sequential colour ramp,
    // thin grid lines, a value in every cell with contrast-aware text, slim colour bar. See heatmapMatrix.ts.
    if (config.chartType === 'heatmap') {
      const m = buildHeatmapMatrix(displayRows, columns, config);
      const ramp = m.min < 0 && m.max > 0 ? HEATMAP_DIVERGING : HEATMAP_SEQUENTIAL;
      const lo = m.min < 0 && m.max > 0 ? -Math.max(Math.abs(m.min), Math.abs(m.max)) : m.min;
      const hi = m.min < 0 && m.max > 0 ? Math.max(Math.abs(m.min), Math.abs(m.max)) : m.max;
      // Colour position (square root when the data is heavily skewed); the 4th value of each cell drives the colour.
      const scale = heatmapColorScale(m.cells.map((c) => c[2]));
      const fmt = inferFieldFormat(m.measure, config);
      const fmtVal = (v: number) => formatMetricValue(v, fmt, config.currencySymbol);
      // Short cell labels that keep the unit: $2.3K, 45%, 1.2M.
      const compact = (v: number) => formatMetricValue(v, fmt === 'percent' || fmt === 'currency' ? fmt : 'compact', config.currencySymbol);
      const W = box.w || 640;
      const H = box.h || 360;
      const narrow = W < 520;
      const yLabelW = Math.min(narrow ? 92 : 170, Math.max(36, ...m.ys.map((y) => y.length * 6.4)) + 14);
      const barW = narrow ? 0 : 64;
      const plotW = Math.max(60, W - yLabelW - barW - 16);
      const cellW = plotW / Math.max(1, m.xs.length);
      const longestX = Math.max(1, ...m.xs.map((x) => x.length));
      // Column labels: straight when they fit, else 45°/90° and capped in length ("…", full name in the tooltip),
      // so long names never eat the matrix's height on small screens.
      const xLabelPx = Math.min(longestX * 6.4, narrow ? 64 : 120);
      const rotate = longestX * 6.4 > cellW - 6 ? (xLabelPx * 0.7 > cellW * 2 ? 90 : 45) : 0;
      const xLabelH = rotate === 0 ? 26 : rotate === 45 ? xLabelPx * 0.72 + 14 : xLabelPx + 12;
      const bottom = xLabelH + (narrow ? 44 : 8) + (m.colTitle ? 18 : 0);
      const plotH = Math.max(40, H - 14 - bottom);
      const cellH = plotH / Math.max(1, m.ys.length);
      // Labels only when they fit in the cell; the tooltip always has the exact value.
      const sample = compact(hi);
      const labelFont = Math.max(9, Math.min(13, cellH * 0.42, (cellW - 6) / Math.max(3, sample.length) * 1.6));
      const showLabels = config.showLabels !== false && cellW >= 26 && cellH >= 16;
      const gridLine = darkMode ? '#0f172a' : '#ffffff';
      const titleOf = (t: string) => t.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      return {
        tooltip: {
          ...baseTooltip,
          confine: true,
          formatter: (p: { value: number[] }) =>
            `${m.rowTitle ? `${titleOf(m.rowTitle)}: ` : ''}<strong>${m.ys[p.value[1]]}</strong><br/>${m.colTitle ? `${titleOf(m.colTitle)}: ` : ''}<strong>${m.xs[p.value[0]]}</strong><br/>${titleOf(m.measure)}: <strong>${fmtVal(p.value[2])}</strong>`
        },
        grid: { left: yLabelW, right: barW + 8, top: 10, bottom, containLabel: false },
        xAxis: {
          type: 'category',
          data: m.xs,
          name: m.colTitle ? titleOf(m.colTitle) : undefined,
          nameLocation: 'middle',
          nameGap: xLabelH + 4,
          nameTextStyle: { color: subTxt, fontSize: 11, fontWeight: 600 },
          axisLabel: { color: txt, fontSize: narrow ? 10 : 11, interval: 0, rotate, hideOverlap: false, ...(rotate ? { width: xLabelPx, overflow: 'truncate', ellipsis: '…' } : {}) },
          axisTick: { show: false },
          axisLine: { show: false },
          splitArea: { show: false }
        },
        yAxis: {
          type: 'category',
          data: m.ys,
          inverse: true,
          axisLabel: { color: txt, fontSize: 11, interval: 0, width: yLabelW - 12, overflow: 'truncate' },
          axisTick: { show: false },
          axisLine: { show: false },
          splitArea: { show: false }
        },
        visualMap: {
          type: 'continuous',
          min: scale.t(lo),
          max: scale.t(hi),
          dimension: 3,
          calculable: false,
          realtime: false,
          inRange: { color: ramp },
          orient: narrow ? 'horizontal' : 'vertical',
          ...(narrow ? { left: 'center', bottom: 4, itemWidth: 12, itemHeight: Math.min(220, W - 80) } : { right: 6, top: 'middle', itemWidth: 12, itemHeight: Math.max(60, Math.min(plotH - 30, 260)) }),
          text: [compact(hi), compact(lo)],
          textGap: 6,
          textStyle: { color: subTxt, fontSize: 10 },
          seriesIndex: 0
        },
        series: [
          {
            type: 'heatmap',
            data: m.cells.map(([x, y, v]) => {
              const bg = heatmapColor(scale.t(v), scale.t(lo), scale.t(hi), ramp);
              return { value: [x, y, v, scale.t(v)], label: { color: heatmapTextColor(bg) } };
            }),
            label: {
              show: showLabels,
              fontSize: labelFont,
              fontWeight: 600,
              formatter: (p: { value: number[] }) => compact(p.value[2])
            },
            itemStyle: { borderWidth: 1, borderColor: gridLine },
            emphasis: { itemStyle: { borderWidth: 2, borderColor: darkMode ? '#f8fafc' : '#0f172a', shadowBlur: 8, shadowColor: 'rgba(0,0,0,0.25)' } }
          }
        ]
      };
    }

    // Scatter / Bubble Plot
    if (config.chartType === 'scatter' || config.chartType === 'bubble') {
      const xNumCol = columns.find((c) => typeof displayRows[0]?.[c.name] === 'number')?.name || xField;
      const yNumCol = yFields.find((f) => f !== xNumCol) || primaryY;
      const pts = displayRows.map((r) => [
        toNum(r[xNumCol]),
        toNum(r[yNumCol]),
        config.sizeField ? Number(r[config.sizeField] ?? 10) : 14,
        String(r[xField] ?? '')
      ]);
      return {
        color: palette,
        tooltip: {
          ...baseTooltip,
          formatter: (p: { value: (number | string)[] }) =>
            `<strong>${p.value[3]}</strong><br/>${xNumCol}: ${p.value[0]}<br/>${yNumCol}: ${p.value[1]}`
        },
        grid: { left: 60, right: 24, top: 24, bottom: 38 },
        xAxis: { type: 'value', name: xNumCol, axisLabel: { color: txt }, splitLine: { lineStyle: { color: gridLine } } },
        yAxis: { type: 'value', name: yNumCol, axisLabel: { color: txt }, splitLine: { lineStyle: { color: gridLine } } },
        series: [
          {
            type: 'scatter',
            symbolSize: (d: number[]) => Math.max(10, Math.min(36, Math.sqrt(Math.abs(d[2] || 14)) * 2.5)),
            itemStyle: { opacity: 0.85 },
            data: pts
          }
        ]
      };
    }

    // Radar Chart
    if (config.chartType === 'radar') {
      const maxVal = Math.max(...primaryVals, 1) * 1.1;
      return {
        color: palette,
        tooltip: baseTooltip,
        radar: {
          indicator: labels.slice(0, 8).map((l) => ({ name: l, max: maxVal })),
          axisName: { color: txt, fontSize: 11 }
        },
        series: [
          {
            type: 'radar',
            data: yFields.map((yf) => ({
              name: yf,
              value: displayRows.slice(0, 8).map((r) => toNum(r[yf])),
              areaStyle: { opacity: 0.22 }
            }))
          }
        ]
      };
    }

    // Sankey Flow Diagram
    if (config.chartType === 'sankey') {
      const targetField = config.seriesField || columns[1]?.name || xField;
      const nodeSet = new Set<string>();
      const links: { source: string; target: string; value: number }[] = [];
      for (const r of displayRows) {
        const s = String(r[xField] ?? 'Source');
        const t = String(r[targetField] ?? 'Target') + (s === String(r[targetField]) ? ' ' : '');
        const v = Math.max(0.01, toNum(r[primaryY]));
        nodeSet.add(s);
        nodeSet.add(t);
        links.push({ source: s, target: t, value: v });
      }
      return {
        color: palette,
        tooltip: { ...baseTooltip, trigger: 'item' },
        series: [
          {
            type: 'sankey',
            emphasis: { focus: 'adjacency' },
            label: { color: txt, fontSize: 11 },
            data: Array.from(nodeSet).map((name) => ({ name })),
            links
          }
        ]
      };
    }

    // Boxplot
    if (config.chartType === 'boxplot') {
      const sorted = [...primaryVals].sort((a, b) => a - b);
      const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
      return {
        color: palette,
        tooltip: baseTooltip,
        grid: { left: 60, right: 20, top: 24, bottom: 32 },
        xAxis: { type: 'category', data: [primaryY], axisLabel: { color: txt } },
        yAxis: { type: 'value', axisLabel: { color: txt }, splitLine: { lineStyle: { color: gridLine } } },
        series: [{ type: 'boxplot', data: [[q(0), q(0.25), q(0.5), q(0.75), q(1)]] }]
      };
    }

    // ========================================================================
    // Standard Cartesian Charts: Bar, Horizontal Bar, Stacked, Line, Area, Combo
    // + Smart Analytics Overlays (Trendline, Forecast, Anomaly Detection, Pareto 80/20, Ref Lines)
    // ========================================================================
    const isHorizontal = config.chartType === 'bar_horizontal';
    const isStacked = config.chartType === 'bar_stacked' || config.chartType === 'bar_stacked_100' || config.chartType === 'area_stacked';
    const isLineLike = config.chartType === 'line' || config.chartType === 'area' || config.chartType === 'area_stacked';
    const analytics = config.analytics || {};

    // Long-format data (category, series, value) — e.g. state, party_alliance, seats — is pivoted
    // into one series per series value, like a Power BI "Legend" field.
    const seriesCol =
      config.seriesField && config.seriesField !== xField && columns.some((c) => c.name === config.seriesField) && !isLineLike
        ? config.seriesField
        : undefined;
    if (seriesCol && (config.chartType.startsWith('bar') || config.chartType === 'combo')) {
      const cats: string[] = [];
      const names: string[] = [];
      const cell = new Map<string, number>();
      for (const r of displayRows) {
        const c = String(r[xField] ?? 'Unknown');
        const s = String(r[seriesCol] ?? 'Other');
        if (!cats.includes(c)) cats.push(c);
        if (!names.includes(s)) names.push(s);
        cell.set(`${c}\u0001${s}`, (cell.get(`${c}\u0001${s}`) || 0) + toNum(r[primaryY]));
      }
      const stack = config.chartType === 'bar' ? undefined : 'total';
      const catAxis = {
        type: 'category',
        data: cats,
        inverse: isHorizontal,
        axisLabel: { color: txt, fontSize: 11, rotate: !isHorizontal && cats.length > 10 ? 28 : 0 }
      };
      const valAxis = {
        type: 'value',
        axisLabel: { color: txt, fontSize: 11, formatter: (v: number) => formatMetricValue(v, config.numberFormat, config.currencySymbol) },
        splitLine: { lineStyle: { color: gridLine } }
      };
      return {
        color: palette,
        tooltip: { ...baseTooltip, trigger: 'axis' },
        legend: { top: 0, textStyle: { color: txt, fontSize: 11 } },
        grid: { left: isHorizontal ? 130 : 62, right: isHorizontal && cats.length > 15 ? 34 : 20, top: 38, bottom: (config.showDataZoom || cats.length > 15) && !isHorizontal ? 70 : 36 },
        // Long category lists (e.g. 36 states) scroll instead of squashing every bar.
        dataZoom:
          config.showDataZoom || cats.length > 15
            ? isHorizontal
              ? [{ type: 'inside', yAxisIndex: 0, startValue: 0, endValue: 14 }, { type: 'slider', yAxisIndex: 0, width: 14, right: 6, startValue: 0, endValue: 14 }]
              : [{ type: 'inside', xAxisIndex: 0, startValue: 0, endValue: 14 }, { type: 'slider', xAxisIndex: 0, height: 16, bottom: 6, startValue: 0, endValue: 14 }]
            : undefined,
        xAxis: isHorizontal ? valAxis : catAxis,
        yAxis: isHorizontal ? catAxis : valAxis,
        series: names.map((n) => ({
          name: n,
          type: 'bar',
          stack,
          itemStyle: config.categoryColors?.[n] ? { color: config.categoryColors[n] } : undefined,
          emphasis: { focus: 'series' },
          data: cats.map((c) => cell.get(`${c}\u0001${n}`) ?? 0)
        }))
      };
    }

    // Extend x-axis labels if Forecasting is enabled
    const forecastSteps = !isHorizontal && analytics.forecastPeriods ? analytics.forecastPeriods : 0;
    const extendedLabels = [...labels];
    if (forecastSteps > 0) {
      for (let i = 1; i <= forecastSteps; i++) {
        extendedLabels.push(`Forecast +${i}`);
      }
    }

    const series: Record<string, unknown>[] = [];
    const padNulls = (arr: (number | null)[]) => (forecastSteps > 0 ? [...arr, ...Array(forecastSteps).fill(null)] : arr);

    // Avoid plotting secondaryYField twice when it is already listed in yFields
    const activeYFields =
      config.chartType === 'combo' && config.secondaryYField && yFields.length > 1
        ? yFields.filter((f) => f !== config.secondaryYField)
        : yFields;

    // Auto-detect when two series have vastly different magnitudes (>= 8x) or different units (e.g. count vs $)
    // so the smaller series is never crushed flat to $0!
    let autoDualAxis = false;
    let rightAxisField: string | undefined = config.chartType === 'combo' ? config.secondaryYField : undefined;
    if (!isHorizontal && !isStacked && !rightAxisField && activeYFields.length === 2) {
      const max0 = Math.max(0, ...displayRows.map((r) => Math.abs(toNum(r[activeYFields[0]]))));
      const max1 = Math.max(0, ...displayRows.map((r) => Math.abs(toNum(r[activeYFields[1]]))));
      const fmt0 = inferFieldFormat(activeYFields[0], config);
      const fmt1 = inferFieldFormat(activeYFields[1], config);
      const ratio = max0 > 0 && max1 > 0 ? Math.max(max0 / max1, max1 / max0) : 1;
      if (ratio >= 8 || fmt0 !== fmt1) {
        autoDualAxis = true;
        rightAxisField = activeYFields[1];
      }
    }

    activeYFields.forEach((yf, idx) => {
      const vals = displayRows.map((r) => toNum(r[yf]));
      const seriesFmt = inferFieldFormat(yf, config);
      const useRightAxis = autoDualAxis && idx === 1;
      const markLineData: Record<string, unknown>[] = [];
      const markPointData: Record<string, unknown>[] = [];

      if (idx === 0) {
        if (analytics.showAverageLine) {
          markLineData.push({ type: 'average', name: 'Avg', lineStyle: { color: '#f59e0b', type: 'dashed' } });
        }
        if (analytics.targetLineValue !== undefined) {
          markLineData.push({
            yAxis: analytics.targetLineValue,
            name: analytics.targetLineLabel || 'Target',
            lineStyle: { color: '#10b981', width: 2, type: 'dotted' }
          });
        }
        if (analytics.detectAnomalies && !isHorizontal) {
          const anomalies = detectAnomaliesZScore(vals);
          for (const a of anomalies) {
            markPointData.push({
              coord: [a.index, a.value],
              value: a.z > 0 ? `Spike (+${a.z}σ)` : `Drop (${a.z}σ)`,
              itemStyle: { color: a.z > 0 ? '#10b981' : '#f43f5e' }
            });
          }
        }
      }

      series.push({
        name: labelOf(yf),
        type: isLineLike ? 'line' : 'bar',
        yAxisIndex: useRightAxis ? 1 : 0,
        stack: isStacked ? 'stack1' : undefined,
        smooth: config.smoothLine !== false,
        areaStyle: config.chartType === 'area' || config.chartType === 'area_stacked' ? { opacity: 0.24 } : undefined,
        itemStyle: !isLineLike ? { borderRadius: isHorizontal ? [0, 5, 5, 0] : [5, 5, 0, 0] } : undefined,
        label:
          (config.showLabels || isHorizontal) && displayRows.length <= 25 && (!autoDualAxis || idx === 0)
            ? {
                show: true,
                position: isHorizontal ? 'right' : 'top',
                color: subTxt,
                fontSize: 10.5,
                formatter: (p: { value: number }) => formatMetricValue(p.value, seriesFmt === 'number' ? 'compact' : seriesFmt, config.currencySymbol)
              }
            : undefined,
        markLine: markLineData.length ? { symbol: 'none', label: { color: txt, fontSize: 10 }, data: markLineData } : undefined,
        markPoint: markPointData.length ? { symbolSize: 44, label: { color: '#fff', fontSize: 9 }, data: markPointData } : undefined,
        data:
          // Per-category colours (e.g. NDA saffron, I.N.D.I.A. blue) on single-measure bars
          config.categoryColors && activeYFields.length === 1 && !isLineLike
            ? [
                ...displayRows.map((r, i) => {
                  const c = config.categoryColors![String(r[xField] ?? '')] || (config.colorField ? config.categoryColors![String(r[config.colorField] ?? '')] : undefined);
                  return c ? { value: vals[i], itemStyle: { color: c } } : vals[i];
                }),
                ...Array(forecastSteps).fill(null)
              ]
            : padNulls(vals)
      });
    });

    // Combo Dual-Axis Secondary Metric
    let needsRightAxis = autoDualAxis;
    if (config.chartType === 'combo' && config.secondaryYField) {
      needsRightAxis = true;
      series.push({
        name: labelOf(config.secondaryYField),
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        lineStyle: { width: 3 },
        symbolSize: 7,
        data: padNulls(displayRows.map((r) => toNum(r[config.secondaryYField!])))
      });
    }

    // 1-Click Linear Trendline + Forecast Projection
    if (!isHorizontal && (analytics.showTrendline || forecastSteps > 0) && primaryVals.length >= 3) {
      const reg = linearRegression(primaryVals);
      if (analytics.showTrendline) {
        series.push({
          name: `Trendline (R²=${reg.r2})`,
          type: 'line',
          symbol: 'none',
          lineStyle: { width: 2, type: 'dashed', color: '#f59e0b' },
          data: padNulls(reg.fitted)
        });
      }
      if (forecastSteps > 0) {
        const forecastData: (number | null)[] = Array(Math.max(0, primaryVals.length - 1)).fill(null);
        forecastData.push(primaryVals[primaryVals.length - 1]);
        for (let i = 0; i < forecastSteps; i++) {
          const pred = Math.max(0, Math.round((reg.intercept + reg.slope * (primaryVals.length + i)) * 100) / 100);
          forecastData.push(pred);
        }
        series.push({
          name: `Forecast (+${forecastSteps})`,
          type: 'line',
          lineStyle: { width: 3, type: 'dotted', color: '#a855f7' },
          itemStyle: { color: '#a855f7' },
          data: forecastData
        });
      }
    }

    // 1-Click Pareto 80/20 Cumulative % Curve
    if (!isHorizontal && analytics.showPareto && primaryVals.length >= 2) {
      needsRightAxis = true;
      const total = primaryVals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
      let cum = 0;
      const cumPct = primaryVals.map((v) => {
        cum += Math.max(0, v);
        return Math.round((cum / total) * 1000) / 10;
      });
      series.push({
        name: 'Pareto Cum %',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        lineStyle: { width: 2.5, color: '#f97316' },
        itemStyle: { color: '#f97316' },
        markLine: { symbol: 'none', lineStyle: { color: '#f97316', type: 'dashed' }, data: [{ yAxis: 80, name: '80% Rule' }] },
        data: padNulls(cumPct)
      });
    }

    const maxLabelLen = Math.max(0, ...extendedLabels.map((l) => l.length));
    const hasDataZoom = Boolean(config.showDataZoom || extendedLabels.length > 15);
    const shouldRotateX = !isHorizontal && (extendedLabels.length > 6 || maxLabelLen > 10);

    const categoryAxis = {
      type: 'category',
      data: extendedLabels,
      axisLabel: isHorizontal
        ? {
            color: txt,
            fontSize: 11,
            interval: 0,
            width: 260,
            overflow: 'break' as const,
            lineHeight: 14
          }
        : {
            color: txt,
            fontSize: 10.5,
            interval: extendedLabels.length <= 24 ? 0 : 'auto',
            rotate: shouldRotateX ? (maxLabelLen > 20 ? 42 : 32) : 0,
            width: 190,
            overflow: 'break' as const,
            lineHeight: 13
          }
    };
    const leftAxisFmt = inferFieldFormat(activeYFields[0], config);
    const rightAxisFmt = inferFieldFormat(rightAxisField, config);
    const valueAxis = {
      type: 'value',
      axisLabel: {
        color: txt,
        fontSize: 11,
        formatter: (v: number) => formatMetricValue(v, leftAxisFmt, config.currencySymbol)
      },
      splitLine: { lineStyle: { color: gridLine } }
    };

    return {
      color: palette,
      tooltip: { ...baseTooltip, trigger: 'axis' },
      legend: config.showLegend !== false ? { top: 0, textStyle: { color: txt, fontSize: 11 } } : undefined,
      grid: {
        containLabel: true,
        left: 16,
        right: isHorizontal ? (hasDataZoom ? 54 : 44) : needsRightAxis ? 28 : 20,
        top: 38,
        bottom: hasDataZoom && !isHorizontal ? 44 : 18
      },
      dataZoom:
        hasDataZoom
          ? isHorizontal
            ? [{ type: 'inside', yAxisIndex: 0, startValue: 0, endValue: 14 }, { type: 'slider', yAxisIndex: 0, width: 14, right: 6, startValue: 0, endValue: 14 }]
            : [{ type: 'inside', xAxisIndex: 0, startValue: 0, endValue: 14 }, { type: 'slider', xAxisIndex: 0, height: 16, bottom: 6, startValue: 0, endValue: 14 }]
          : undefined,
      xAxis: isHorizontal ? valueAxis : categoryAxis,
      yAxis: isHorizontal
        ? categoryAxis
        : needsRightAxis
          ? [
              valueAxis,
              {
                type: 'value',
                max: analytics.showPareto ? 100 : undefined,
                axisLabel: {
                  color: txt,
                  fontSize: 11,
                  formatter: (v: number) => (analytics.showPareto ? `${v}%` : formatMetricValue(v, rightAxisFmt, config.currencySymbol))
                },
                splitLine: { show: false }
              }
            ]
          : valueAxis,
      series
    };
  }, [config, displayRows, columns, darkMode, palette, xField, yFields.join('|'), primaryY, box.w, box.h]);

  useEffect(() => {
    if (!chartDivRef.current) return;
    const chart = echarts.init(chartDivRef.current, undefined, { renderer: 'canvas' });
    chartInstRef.current = chart;
    onChartReady?.(chart);
    chart.on('click', (params: { name?: string; dataIndex?: number; seriesType?: string }) => {
      if (params.name && xField && !String(params.name).startsWith('Forecast +')) {
        clickRef.current?.(xField, params.name, rowsRef.current[params.dataIndex ?? 0]);
      }
    });

    let frame = 0;
    const resizeObs = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!chart.isDisposed()) chart.resize();
        const el = chartDivRef.current;
        if (el) {
          const w = Math.round(el.clientWidth / 16) * 16;
          const h = Math.round(el.clientHeight / 16) * 16;
          setBox((b) => (b.w === w && b.h === h ? b : { w, h }));
        }
      });
    });
    resizeObs.observe(chartDivRef.current);

    return () => {
      cancelAnimationFrame(frame);
      resizeObs.disconnect();
      onChartReady?.(null);
      chart.dispose();
      chartInstRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [xField]);

  useEffect(() => {
    const chart = chartInstRef.current;
    if (!chart || chart.isDisposed()) return;
    chart.setOption(option as echarts.EChartsOption, true);
  }, [option]);

  return <div ref={chartDivRef} style={{ width: '100%', height: typeof height === 'number' ? `${height}px` : height }} />;
};

// ============================================================================
// Filled map (Power BI "Filled map" / Tableau choropleth) from bundled map packs in /geo
// ============================================================================

interface GeoPack {
  id: string;
  label: string;
  file: string;
  regions: string[];
}
let geoManifestPromise: Promise<GeoPack[]> | null = null;
const geoLoaded = new Map<string, Promise<void>>();

/** One city of the GeoNames index (public/geo/cities.json, CC BY 4.0). */
interface CityPoint {
  name: string;
  cc: string;
  lat: number;
  lon: number;
  pop: number;
}
interface CityIndex {
  byName: Map<string, CityPoint[]>;
  packByCountry: Record<string, string>;
}
let cityIndexPromise: Promise<CityIndex | null> | null = null;
const normCity = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '');

/** Loaded only when a column looks like cities (2 MB in the app; offline exports embed just the matched cities). */
function loadCityIndex(): Promise<CityIndex | null> {
  const attempt = (cityIndexPromise ??= fetch('/geo/cities.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { cities?: [string, string, string, number, number, number][]; packByCountry?: Record<string, string> } | null) => {
      if (!j?.cities?.length) return null;
      const byName = new Map<string, CityPoint[]>();
      for (const [name, alts, cc, lat, lon, pop] of j.cities) {
        const point = { name, cc, lat, lon, pop };
        for (const n of new Set([name, ...(alts ? alts.split('|') : [])].map(normCity))) {
          if (!n) continue;
          const list = byName.get(n);
          if (list) list.push(point);
          else byName.set(n, [point]);
        }
      }
      return { byName, packByCountry: j.packByCountry || {} };
    })
    .catch(() => null));
  return attempt.then((idx) => {
    if (!idx && cityIndexPromise === attempt) cityIndexPromise = null;
    return idx;
  });
}

/**
 * Place a column's values as cities: the country most of them belong to wins (so "Victoria" or "Perth" resolve
 * to the dataset's country), then each value takes that country's most populous city of that name.
 */
function matchCities(idx: CityIndex, values: string[]): { cc: string; points: Map<string, CityPoint>; missing: string[] } | null {
  const distinct = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
  if (distinct.length < 2) return null;
  const votes = new Map<string, number>();
  for (const v of distinct) for (const cc of new Set((idx.byName.get(normCity(v)) || []).map((p) => p.cc))) votes.set(cc, (votes.get(cc) || 0) + 1);
  const cc = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!cc) return null;
  const points = new Map<string, CityPoint>();
  const missing: string[] = [];
  for (const v of distinct) {
    const hit = (idx.byName.get(normCity(v)) || []).filter((p) => p.cc === cc).sort((a, b) => b.pop - a.pop)[0];
    if (hit) points.set(v, hit);
    else missing.push(v);
  }
  // Most values must be places in one country; otherwise this is not a city column.
  if (points.size < 2 || points.size / distinct.length < 0.4) return null;
  return { cc, points, missing };
}
/** Bounding box per region, for zooming to a selected state. */
const geoBounds = new Map<string, Map<string, [number, number, number, number]>>();

const US_STATE_CODES: Record<string, string> = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california',
  co: 'colorado', ct: 'connecticut', de: 'delaware', dc: 'districtofcolumbia', fl: 'florida',
  ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana',
  ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine',
  md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi',
  mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'newhampshire',
  nj: 'newjersey', nm: 'newmexico', ny: 'newyork', nc: 'northcarolina', nd: 'northdakota',
  oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhodeisland',
  sc: 'southcarolina', sd: 'southdakota', tn: 'tennessee', tx: 'texas', ut: 'utah',
  vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'westvirginia', wi: 'wisconsin',
  wy: 'wyoming', pr: 'puertorico'
};

const CA_PROVINCE_CODES: Record<string, string> = {
  ab: 'alberta', bc: 'britishcolumbia', mb: 'manitoba', nb: 'newbrunswick',
  nl: 'newfoundlandandlabrador', ns: 'novascotia', nt: 'northwestterritories',
  nu: 'nunavut', on: 'ontario', pe: 'princeedwardisland', qc: 'quebec',
  sk: 'saskatchewan', yt: 'yukon'
};

const AU_STATE_CODES: Record<string, string> = {
  nsw: 'newsouthwales', vic: 'victoria', qld: 'queensland', wa: 'westernaustralia',
  sa: 'southaustralia', tas: 'tasmania', nt: 'northernterritory', act: 'australiancapitalterritory'
};

/** "Andaman & Nicobar Islands" and "Andaman and Nicobar Islands" are the same region; plus common aliases worldwide. */
const REGION_ALIASES: Record<string, string> = {
  nctofdelhi: 'delhi',
  nationalcapitalterritoryofdelhi: 'delhi',
  orissa: 'odisha',
  uttaranchal: 'uttarakhand',
  pondicherry: 'puducherry',
  andamanandnicobar: 'andamanandnicobarislands',
  dadraandnagarhaveli: 'dadraandnagarhavelianddamananddiu',
  damananddiu: 'dadraandnagarhavelianddamananddiu',
  usa: 'unitedstatesofamerica',
  us: 'unitedstatesofamerica',
  unitedstates: 'unitedstatesofamerica',
  uk: 'unitedkingdom',
  gb: 'unitedkingdom',
  gbr: 'unitedkingdom',
  greatbritain: 'unitedkingdom',
  england: 'unitedkingdom',
  russia: 'russianfederation',
  southkorea: 'republicofkorea',
  uae: 'unitedarabemirates',
  czechrepublic: 'czechia',
  turkiye: 'turkey',
  tanzania: 'unitedrepublicoftanzania',
  drcongo: 'democraticrepublicofthecongo'
};

const normRegion = (s: string, packId = '') => {
  const base = s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '');
  if (packId.includes('united_states') && US_STATE_CODES[base]) return US_STATE_CODES[base];
  if (packId.includes('canada') && CA_PROVINCE_CODES[base]) return CA_PROVINCE_CODES[base];
  if (packId.includes('australia') && AU_STATE_CODES[base]) return AU_STATE_CODES[base];
  return REGION_ALIASES[base] || base;
};

function loadGeoManifest(): Promise<GeoPack[]> {
  const attempt = (geoManifestPromise ??= fetch('/geo/manifest.json')
    .then((r) => (r.ok ? r.json() : { maps: [] }))
    .then((j: { maps?: GeoPack[] }) => j.maps || [])
    .catch(() => []));
  // A failed or empty load is not cached: one network hiccup must not disable maps for the whole session.
  return attempt.then((maps) => {
    if (!maps.length && geoManifestPromise === attempt) geoManifestPromise = null;
    return maps;
  });
}

function ensureGeoRegistered(pack: GeoPack): Promise<void> {
  if (!geoLoaded.has(pack.id)) {
    geoLoaded.set(
      pack.id,
      fetch(`/geo/${pack.file}`)
        .then((r) => r.json())
        .then((geo: { features: { properties: { name: string }; geometry: { coordinates: number[][][][] } }[] }) => {
          const boxes = new Map<string, [number, number, number, number]>();
          for (const f of geo.features) {
            let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
            for (const poly of f.geometry.coordinates)
              for (const ring of poly)
                for (const [x, y] of ring) {
                  x0 = Math.min(x0, x);
                  y0 = Math.min(y0, y);
                  x1 = Math.max(x1, x);
                  y1 = Math.max(y1, y);
                }
            boxes.set(f.properties.name, [x0, y0, x1, y1]);
          }
          geoBounds.set(pack.id, boxes);
          echarts.registerMap(pack.id, geo as unknown as Parameters<typeof echarts.registerMap>[1]);
        })
    );
  }
  return geoLoaded.get(pack.id)!;
}

/**
 * Frame any map pack on its main landmass: outlying regions (Alaska / Hawaii, overseas territories,
 * remote islands, or polygons crossing the 180° meridian) stretch the full extent and shrink the
 * mainland. Use the 5th-95th percentile spread of region centres, grow it by the typical region
 * size, and zoom so that window fills the card. Falls back to the whole map when regions are few.
 */
function autoFrame(bounds?: Map<string, [number, number, number, number]>): Record<string, unknown> {
  const boxes = bounds ? [...bounds.values()].filter((b) => b.every(Number.isFinite)) : [];
  if (boxes.length < 6) return { layoutCenter: ['50%', '50%'], layoutSize: '92%', zoom: 1 };
  const pct = (arr: number[], p: number) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
  };
  const cx = boxes.map((b) => (b[0] + b[2]) / 2);
  const cy = boxes.map((b) => (b[1] + b[3]) / 2);
  const w = pct(boxes.map((b) => b[2] - b[0]), 0.5);
  const h = pct(boxes.map((b) => b[3] - b[1]), 0.5);
  // Trim only outliers that sit apart from the rest (Alaska / Hawaii, overseas territories): walk in from each end
  // while the gap to the next region centre is large. Contiguous land (e.g. all of Scotland) is never cut.
  const trimmed = (vals: number[], size: number): [number, number] => {
    const s = [...vals].sort((a, b) => a - b);
    const maxCut = Math.floor(s.length * 0.1);
    const gapLimit = Math.max(size * 3, (s[s.length - 1] - s[0]) * 0.08);
    let lo = 0;
    let hi = s.length - 1;
    for (let i = 0; i < maxCut && hi - lo > 2; i++) if (s[lo + 1] - s[lo] > gapLimit) lo = i + 1; else break;
    for (let i = 0; i < maxCut && hi - lo > 2; i++) if (s[hi] - s[hi - 1] > gapLimit) hi = s.length - 2 - i; else break;
    return [s[lo], s[hi]];
  };
  const [tx0, tx1] = trimmed(cx, w);
  const [ty0, ty1] = trimmed(cy, h);
  const x0 = tx0 - w;
  const x1 = tx1 + w;
  const y0 = ty0 - h;
  const y1 = ty1 + h;
  const fullW = Math.max(...boxes.map((b) => b[2])) - Math.min(...boxes.map((b) => b[0]));
  const fullH = Math.max(...boxes.map((b) => b[3])) - Math.min(...boxes.map((b) => b[1]));
  // ECharts first fits the WHOLE extent by its longest side, so zoom = longest full side / longest window side
  const zoom = (Math.max(fullW, fullH) / Math.max(x1 - x0, y1 - y0, 1e-6)) * 0.95;
  if (!Number.isFinite(zoom) || zoom < 1.15) return { layoutCenter: ['50%', '50%'], layoutSize: '92%', zoom: 1 };
  return { layoutCenter: ['50%', '50%'], layoutSize: '92%', center: [(x0 + x1) / 2, (y0 + y1) / 2], zoom: Math.min(zoom, 12) };
}

const MapVisual: React.FC<{
  config: ChartConfig;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  palette: string[];
  darkMode: boolean;
  height: number | string;
  onDataClick?: VisualRendererProps['onDataClick'];
  focusValues?: string[];
}> = ({ config, rows, columns, palette, darkMode, height, onDataClick, focusValues }) => {
  const divRef = useRef<HTMLDivElement | null>(null);
  const [pack, setPack] = useState<GeoPack | null>(null);
  const [mapStyle, setMapStyle] = useState<'filled' | 'bubble'>(config.mapStyle || 'filled');
  const [matchedRegionCol, setMatchedRegionCol] = useState<string>('');
  const [matchedCount, setMatchedCount] = useState<number>(-1);
  const [error, setError] = useState('');
  // City column (Gladstone, Logan City…): values placed as points on the country map instead of filled regions.
  const [cityMode, setCityMode] = useState<{ col: string; cc: string; points: Map<string, CityPoint>; missing: string[] } | null>(null);
  const clickRef = useRef(onDataClick);
  clickRef.current = onDataClick;

  useEffect(() => {
    setMapStyle(config.mapStyle || 'filled');
  }, [config.mapStyle]);

  // Region column: test explicit xField AND every text column against installed map packs so sub-region queries never silently fail.
  const textCols = columns.filter((c) => !isNumericCol(c, rows));
  useEffect(() => {
    let cancelled = false;
    loadGeoManifest().then(async (packs) => {
      const candidateCols = [
        ...(config.xField && columns.some((c) => c.name === config.xField) ? [config.xField] : []),
        ...textCols.map((c) => c.name)
      ].filter((v, i, arr) => arr.indexOf(v) === i);

      let best: { p: GeoPack; col: string; hits: number } | null = null;
      for (const p of packs) {
        const names = new Set(p.regions.map((reg) => normRegion(reg, p.id)));
        for (const col of candidateCols) {
          const hits = rows.filter((r) => names.has(normRegion(String(r[col] ?? ''), p.id))).length;
          const bonus = p.id === config.geoMap && hits > 0 ? 0.5 : 0;
          if (!best || hits + bonus > best.hits + (best.p.id === config.geoMap && best.hits > 0 ? 0.5 : 0)) {
            best = { p, col, hits };
          }
        }
      }
      // No region names matched (or only a stray one): try the values as cities on their country's map.
      if ((best?.hits ?? 0) < 2) {
        const idx = await loadCityIndex();
        if (cancelled) return;
        let city: ({ col: string } & NonNullable<ReturnType<typeof matchCities>>) | null = null;
        for (const col of idx ? candidateCols : []) {
          const m = matchCities(idx!, rows.map((r) => String(r[col] ?? '')));
          if (m && (!city || m.points.size > city.points.size)) city = { col, ...m };
        }
        if (city) {
          const packId = idx!.packByCountry[city.cc];
          const target = packs.find((p) => p.id === packId) || packs.find((p) => p.id === 'world_countries');
          if (target) {
            await ensureGeoRegistered(target);
            if (cancelled) return;
            setCityMode(city);
            setMatchedRegionCol(city.col);
            setMatchedCount(city.points.size);
            setPack(target);
            return;
          }
        }
      }
      if (!cancelled) setCityMode(null);
      const chosen = best?.p || packs.find((p) => p.id === config.geoMap) || packs[0];
      if (!chosen) {
        // No map geometry available here (e.g. an older offline export): show the breakdown instead of an error.
        if (!cancelled) {
          setMatchedRegionCol(candidateCols[0] || '');
          setMatchedCount(0);
        }
        return;
      }
      if (!cancelled) {
        setMatchedRegionCol(best?.col || candidateCols[0] || '');
        setMatchedCount(best?.hits ?? 0);
      }
      if ((best?.hits ?? 0) > 0) {
        await ensureGeoRegistered(chosen);
      }
      if (!cancelled) setPack(chosen);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.geoMap, config.xField, rows.length, columns.length]);

  useEffect(() => {
    if (!pack || !divRef.current || matchedCount === 0) return;
    if (cityMode) {
      const numColsC = columns.filter((c) => isNumericCol(c, rows) && !isIdName(c.name)).map((c) => c.name);
      const valueColC = (config.yFields || []).find((f) => numColsC.includes(f)) || numColsC[0];
      const byCity = new Map<string, { r: Record<string, unknown>; v: number; n: number }>();
      for (const r of rows) {
        const key = String(r[cityMode.col] ?? '').trim();
        if (!cityMode.points.has(key)) continue;
        const cur = byCity.get(key);
        const v = valueColC ? toNum(r[valueColC]) : 1;
        if (cur) {
          cur.v += v;
          cur.n++;
        } else byCity.set(key, { r, v, n: 1 });
      }
      const maxC = Math.max(1, ...[...byCity.values()].map((x) => x.v));
      const color = palette[0] || '#2563EB';
      const pts = [...byCity.entries()].map(([name, x]) => {
        const p = cityMode.points.get(name)!;
        return { name, value: [p.lon, p.lat, x.v], itemStyle: { color, opacity: 0.85, borderColor: '#ffffff', borderWidth: 1, shadowBlur: 6, shadowColor: `${color}55` } };
      });
      // Frame the cities, not the whole country (e.g. east-coast towns fill the card instead of a dot on Australia).
      const lons = pts.map((p) => p.value[0] as number);
      const lats = pts.map((p) => p.value[1] as number);
      const packBoxes = [...(geoBounds.get(pack.id)?.values() || [])];
      const fullW = packBoxes.length ? Math.max(...packBoxes.map((b) => b[2])) - Math.min(...packBoxes.map((b) => b[0])) : 360;
      const fullH = packBoxes.length ? Math.max(...packBoxes.map((b) => b[3])) - Math.min(...packBoxes.map((b) => b[1])) : 180;
      const spanW = Math.max(...lons) - Math.min(...lons);
      const spanH = Math.max(...lats) - Math.min(...lats);
      const zoomC = Math.min(12, Math.max(1, (Math.max(fullW, fullH) / Math.max(spanW, spanH, 1)) * 0.7));
      const chartC = echarts.init(divRef.current, undefined, { renderer: 'canvas' });
      chartC.setOption({
        tooltip: {
          trigger: 'item',
          backgroundColor: darkMode ? '#0f172a' : '#ffffff',
          borderColor: darkMode ? '#334155' : '#e2e8f0',
          textStyle: { color: darkMode ? '#f1f5f9' : '#0f172a', fontSize: 12 },
          formatter: (p: { name: string }) => {
            const x = byCity.get(p.name);
            if (!x) return p.name;
            const lines = Object.entries(x.r)
              .filter(([k]) => k !== cityMode.col)
              .map(([k, v]) => `${labelOf(k)}: <strong>${fmtCell(k, k === valueColC ? x.v : v, config)}</strong>`);
            return `<strong>${p.name}</strong><br/>${x.n > 1 ? `Records: <strong>${x.n}</strong><br/>` : ''}${lines.join('<br/>')}`;
          }
        },
        geo: {
          map: pack.id,
          roam: true,
          scaleLimit: { min: 0.8, max: 40 },
          layoutCenter: ['50%', '50%'],
          layoutSize: '92%',
          center: [(Math.max(...lons) + Math.min(...lons)) / 2, (Math.max(...lats) + Math.min(...lats)) / 2],
          zoom: zoomC,
          itemStyle: { areaColor: darkMode ? '#1e293b' : '#e2e8f0', borderColor: darkMode ? '#0f172a' : '#ffffff', borderWidth: 0.7 },
          emphasis: { itemStyle: { areaColor: darkMode ? '#334155' : '#cbd5e1' }, label: { show: false } }
        },
        series: [
          {
            type: 'scatter',
            coordinateSystem: 'geo',
            symbolSize: (val: number[]) => Math.max(8, Math.min(36, 8 + Math.sqrt(Math.max(0, val[2] || 0) / maxC) * 28)),
            label: { show: pts.length <= 25, formatter: '{b}', position: 'right', fontSize: 9, color: darkMode ? '#cbd5e1' : '#334155' },
            emphasis: { label: { show: true, fontWeight: 'bold' } },
            data: pts
          }
        ]
      } as echarts.EChartsOption);
      chartC.on('click', (params: { name?: string }) => {
        const x = params.name ? byCity.get(params.name) : undefined;
        if (x) clickRef.current?.(cityMode.col, String(x.r[cityMode.col]), x.r);
      });
      const obsC = new ResizeObserver(() => !chartC.isDisposed() && chartC.resize());
      obsC.observe(divRef.current);
      return () => {
        obsC.disconnect();
        chartC.dispose();
      };
    }
    const regionCol = matchedRegionCol || (config.xField && columns.some((c) => c.name === config.xField) ? config.xField : textCols[0]?.name) || '';
    const numCols = columns.filter((c) => isNumericCol(c, rows) && !isIdName(c.name)).map((c) => c.name);
    const valueCol = (config.yFields || []).find((f) => numCols.includes(f)) || numCols[0];
    // Colour by category only for a real grouping (e.g. majority alliance, <= 12 values). Colouring by the
    // region column itself, or by a 50-value field, is meaningless: shade by the measure instead.
    const catCandidate =
      config.colorField && columns.some((c) => c.name === config.colorField)
        ? config.colorField
        : textCols.find((c) => c.name !== regionCol && new Set(rows.map((r) => String(r[c.name]))).size <= 8)?.name;
    const catCol =
      catCandidate && catCandidate !== regionCol && new Set(rows.map((r) => String(r[catCandidate] ?? ''))).size <= 12
        ? catCandidate
        : undefined;

    // Map data values onto the pack's region names (and track row count per region when multiple sub-rows share a region)
    const geoByNorm = new Map(pack.regions.map((r) => [normRegion(r, pack.id), r]));
    const dataByGeo = new Map<string, Record<string, unknown>>();
    const countByGeo = new Map<string, number>();
    for (const r of rows) {
      const g = geoByNorm.get(normRegion(String(r[regionCol] ?? ''), pack.id));
      if (g) {
        dataByGeo.set(g, r);
        countByGeo.set(g, (countByGeo.get(g) || 0) + 1);
      }
    }
    const cats = catCol ? [...new Set(rows.map((r) => String(r[catCol] ?? '')))] : [];
    const colorOf = (cat: string) => config.categoryColors?.[cat] || palette[cats.indexOf(cat) % palette.length];
    const txt = darkMode ? '#cbd5e1' : '#475569';
    const empty = darkMode ? '#1e293b' : '#e2e8f0';

    // When a map query returns only text columns (no numeric measure), automatically shade regions by record count!
    const useCountMetric = !catCol && !valueCol;
    const data = [...dataByGeo.entries()].map(([name, r]) => ({
      name,
      value: valueCol ? toNum(r[valueCol]) : countByGeo.get(name) || 1,
      ...(catCol
        ? { itemStyle: { areaColor: colorOf(String(r[catCol] ?? '')) } }
        : {})
    }));
    const maxVal = Math.max(1, ...data.map((d) => d.value));

    // A slicer value that names a region (e.g. the selected state) is highlighted and zoomed to.
    const focus = (focusValues || []).map((v) => geoByNorm.get(normRegion(v, pack.id))).find(Boolean);
    const box = focus ? geoBounds.get(pack.id)?.get(focus) : undefined;
    if (focus && !dataByGeo.has(focus)) {
      data.push({ name: focus, value: 0, itemStyle: { areaColor: config.categoryColors?.[focus] || palette[0] || '#2563EB' } });
    }
    for (const d of data) {
      if (focus && d.name !== focus) (d as { itemStyle?: { areaColor?: string; opacity?: number } }).itemStyle = { ...(d as { itemStyle?: object }).itemStyle, opacity: 0.35 };
    }

    const chart = echarts.init(divRef.current, undefined, { renderer: 'canvas' });
    const boundsMap = geoBounds.get(pack.id);
    const zoomCfg = box
      ? {
          center: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
          zoom: Math.min(24, Math.max(1.2, 22 / Math.max(box[2] - box[0], box[3] - box[1], 0.5)))
        }
      : autoFrame(boundsMap);

    const tooltipCfg = {
      trigger: 'item' as const,
      backgroundColor: darkMode ? '#0f172a' : '#ffffff',
      borderColor: darkMode ? '#334155' : '#e2e8f0',
      textStyle: { color: darkMode ? '#f1f5f9' : '#0f172a', fontSize: 12 },
      formatter: (p: { name: string }) => {
        const r = dataByGeo.get(p.name);
        if (!r) return `<strong>${p.name}</strong><br/>No data`;
        const cnt = countByGeo.get(p.name) || 1;
        const lines = Object.entries(r)
          .filter(([k]) => k !== regionCol)
          .map(([k, v]) => `${labelOf(k)}: <strong>${fmtCell(k, v, config)}</strong>`);
        const countLine = cnt > 1 ? `Records in region: <strong>${cnt}</strong><br/>` : '';
        return `<strong>${String(r[regionCol] ?? p.name)}</strong><br/>${countLine}${lines.join('<br/>')}`;
      }
    };

    if (mapStyle === 'bubble') {
      const bubbleData = [...dataByGeo.entries()]
        .map(([name, r]) => {
          const b = boundsMap?.get(name);
          if (!b) return null;
          const cx = (b[0] + b[2]) / 2;
          const cy = (b[1] + b[3]) / 2;
          const val = valueCol ? toNum(r[valueCol]) : countByGeo.get(name) || 1;
          const cColor = catCol ? colorOf(String(r[catCol] ?? '')) : palette[0] || '#509EE3';
          return {
            name,
            value: [cx, cy, val],
            itemStyle: { color: cColor, shadowBlur: 8, shadowColor: `${cColor}66` }
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      chart.setOption({
        tooltip: tooltipCfg,
        geo: {
          map: pack.id,
          roam: true,
          scaleLimit: { min: 0.8, max: 35 },
          ...zoomCfg,
          itemStyle: { areaColor: empty, borderColor: darkMode ? '#0f172a' : '#ffffff', borderWidth: 0.7 },
          emphasis: { itemStyle: { areaColor: darkMode ? '#334155' : '#cbd5e1' }, label: { show: false } }
        },
        series: [
          {
            type: 'scatter',
            coordinateSystem: 'geo',
            symbolSize: (val: number[]) => {
              const v = val[2] || 0;
              return Math.max(9, Math.min(34, 9 + Math.sqrt(Math.max(0, v) / maxVal) * 25));
            },
            data: bubbleData
          }
        ]
      } as echarts.EChartsOption);
    } else {
      chart.setOption({
        tooltip: tooltipCfg,
        visualMap:
          !catCol && (valueCol || useCountMetric)
            ? {
                min: 0,
                max: maxVal,
                left: 8,
                bottom: 8,
                text: ['High', 'Low'],
                calculable: true,
                textStyle: { color: txt, fontSize: 10 },
                inRange: { color: darkMode ? ['#1e3a8a', '#60a5fa'] : ['#dbeafe', palette[0] || '#1d4ed8'] }
              }
            : undefined,
        series: [
          {
            type: 'map',
            map: pack.id,
            roam: true,
            showLegendSymbol: false,
            scaleLimit: { min: 0.8, max: 35 },
            ...zoomCfg,
            label: { show: false },
            itemStyle: { areaColor: empty, borderColor: darkMode ? '#0f172a' : '#ffffff', borderWidth: 0.6 },
            emphasis: { label: { show: true, color: darkMode ? '#fff' : '#0f172a', fontSize: 10 }, itemStyle: { areaColor: '#facc15' } },
            select: { disabled: true },
            data
          }
        ]
      } as echarts.EChartsOption);
    }
    chart.on('click', (params: { name?: string }) => {
      const r = params.name ? dataByGeo.get(params.name) : undefined;
      if (r && regionCol) clickRef.current?.(regionCol, String(r[regionCol]), r);
    });
    const obs = new ResizeObserver(() => !chart.isDisposed() && chart.resize());
    obs.observe(divRef.current);
    return () => {
      obs.disconnect();
      chart.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pack, cityMode, rows, columns, darkMode, mapStyle, config.colorField, config.categoryColors, config.xField, (focusValues || []).join('|')]);

  const legendCats = useMemo(() => {
    const catCol = config.colorField && columns.some((c) => c.name === config.colorField) ? config.colorField : undefined;
    // Same rule as the fill: no legend when the "category" is the region itself or has too many values
    if (!catCol || catCol === (matchedRegionCol || config.xField)) return [];
    const cats = [...new Set(rows.map((r) => String(r[catCol] ?? '')))];
    if (cats.length > 12) return [];
    return cats.map((c, i) => ({ c, color: config.categoryColors?.[c] || palette[i % palette.length] }));
  }, [rows, columns, config.colorField, config.categoryColors, config.xField, matchedRegionCol, palette]);

  if (error) return <div className="text-xs text-slate-400 p-4">{error}</div>;

  // Never show an empty grey map when the query returns granular sub-regions (e.g. constituencies/districts/stores) without GeoJSON polygons!
  if (matchedCount === 0) {
    const dimCol = (config.xField && columns.some((c) => c.name === config.xField) ? config.xField : textCols[0]?.name) || columns[0]?.name || '';
    const numCols = columns.filter((c) => isNumericCol(c, rows) && !isIdName(c.name)).map((c) => c.name);
    const valCol = (config.yFields || []).find((f) => numCols.includes(f)) || numCols[0] || '';
    const fallbackRows = valCol ? rows : rows.map((r) => ({ ...r, count: 1 }));
    const fallbackY = valCol || 'count';
    return (
      <div className="space-y-2">
        <div className="text-[11px] px-3 py-1.5 rounded-lg bg-[#EEF6FC] dark:bg-sky-500/10 border border-[#509EE3]/25 text-[#2C6FA8] dark:text-sky-300">
          No map shapes are available for <strong>{labelOf(dimCol)}</strong> values (maps cover countries and states / provinces), so this shows a ranked breakdown by <strong>{labelOf(dimCol)}</strong> ({rows.length} rows).
        </div>
        <EChartVisual
          config={{ ...config, chartType: 'bar_horizontal', xField: dimCol, yFields: [fallbackY] }}
          displayRows={fallbackRows}
          columns={valCol ? columns : [...columns, { name: 'count', type: 'INTEGER' }]}
          darkMode={darkMode}
          height={Math.max(360, Math.min(580, rows.length * 26 + 80))}
          palette={palette}
          xField={dimCol}
          yFields={[fallbackY]}
          primaryY={fallbackY}
          onDataClick={onDataClick}
        />
      </div>
    );
  }

  return (
    <div className="relative w-full overflow-hidden rounded-lg">
      {legendCats.length > 0 && (
        <div className="absolute top-2 left-2 z-10 flex flex-wrap gap-2 text-[11px] bg-white/85 dark:bg-slate-900/85 backdrop-blur-xs px-2.5 py-1 rounded-lg border border-[#E8EDF3] dark:border-slate-800">
          {legendCats.map(({ c, color }) => (
            <span key={c} className="inline-flex items-center gap-1.5 text-[#4C5773] dark:text-slate-200 font-medium">
              <span className="w-2.5 h-2.5 rounded-full" style={{ background: color }} />
              {c}
            </span>
          ))}
        </div>
      )}
      {cityMode && (
        <div className="absolute bottom-1 left-2 right-2 z-10 flex flex-wrap items-end justify-between gap-2 text-[10px] text-[#696E7B] dark:text-slate-400 pointer-events-none">
          <span className="bg-white/85 dark:bg-slate-900/85 px-1.5 py-0.5 rounded">
            {cityMode.points.size} {labelOf(cityMode.col)} value{cityMode.points.size === 1 ? '' : 's'} placed
            {cityMode.missing.length > 0 ? ` · not found: ${cityMode.missing.slice(0, 6).join(', ')}${cityMode.missing.length > 6 ? ` +${cityMode.missing.length - 6}` : ''}` : ''}
          </span>
          <span className="bg-white/85 dark:bg-slate-900/85 px-1.5 py-0.5 rounded">City locations: GeoNames (CC BY 4.0)</span>
        </div>
      )}
      <div className={`absolute top-2 right-2 z-10 flex items-center gap-1 bg-white/90 dark:bg-slate-900/90 backdrop-blur-xs p-0.5 rounded-lg border border-[#E8EDF3] dark:border-slate-800 text-[10px] font-bold ${cityMode ? 'hidden' : ''}`}>
        <button
          type="button"
          onClick={() => setMapStyle('filled')}
          className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
            mapStyle === 'filled' ? 'bg-[#509EE3] text-white' : 'text-[#696E7B] dark:text-slate-400'
          }`}
        >
          Filled
        </button>
        <button
          type="button"
          onClick={() => setMapStyle('bubble')}
          className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
            mapStyle === 'bubble' ? 'bg-[#509EE3] text-white' : 'text-[#696E7B] dark:text-slate-400'
          }`}
        >
          Bubble
        </button>
      </div>
      <div ref={divRef} style={{ width: '100%', height: typeof height === 'number' ? `${height}px` : height }} />
    </div>
  );
};

// ============================================================================
// Power BI / Tableau Interactive Data Grid & Pivot Matrix (TanStack Table)
// ============================================================================

const DataGridVisual: React.FC<{
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  config: ChartConfig;
  darkMode: boolean;
  onRowClick?: (row: Record<string, unknown>) => void;
}> = ({ rows, columns, config, onRowClick }) => {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState('');

  const colNames = useMemo(
    () => (columns.length > 0 ? columns.map((c) => c.name) : rows[0] ? Object.keys(rows[0]) : []),
    [columns, rows]
  );

  const maxByCol = useMemo(() => {
    const out: Record<string, number> = {};
    for (const c of colNames) {
      out[c] = Math.max(...rows.map((r) => Math.abs(Number(r[c]) || 0)), 1);
    }
    return out;
  }, [colNames, rows]);

  const columnHelper = createColumnHelper<Record<string, unknown>>();
  const tableCols = useMemo(
    () =>
      colNames.map((name) =>
        columnHelper.accessor((row) => row[name], {
          id: name,
          header: () => <span className="capitalize">{name.replace(/_/g, ' ')}</span>,
          cell: (info) => {
            const v = info.getValue();
            if (typeof v === 'number') {
              // "margin" alone can be an absolute amount (votes, dollars); only explicit % names get a % sign.
              const isPct = /(pct|percent|share|margin_pct|rate|^of_votes$)/i.test(name);
              const isCurr = /(rev|sales|profit|cost|price|amount|budget)/i.test(name);
              const formatted = formatMetricValue(v, isPct ? 'percent' : isCurr ? 'currency' : 'number', config.currencySymbol);
              const barPct = Math.min(100, Math.round((Math.abs(v) / (maxByCol[name] || 1)) * 100));

              return (
                <div className="relative py-0.5 px-1.5 rounded overflow-hidden">
                  {config.inCellDataBars && (
                    <div
                      className={`absolute inset-y-0 left-0 rounded-sm pointer-events-none ${
                        v < 0 ? 'bg-rose-500/20' : 'bg-blue-500/20'
                      }`}
                      style={{ width: `${barPct}%` }}
                    />
                  )}
                  <span
                    className={`relative font-medium tabular-nums ${
                      config.conditionalFormatting && isPct
                        ? v >= 30
                          ? 'text-emerald-400 font-bold'
                          : v < 15
                            ? 'text-rose-400 font-bold'
                            : 'text-amber-400'
                        : ''
                    }`}
                  >
                    {formatted}
                  </span>
                </div>
              );
            }
            return <span className="truncate">{String(v ?? '—')}</span>;
          }
        })
      ),
    [colNames, maxByCol, config]
  );

  const table = useReactTable({
    data: rows,
    columns: tableCols,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel()
  });

  const [pageSize, setPageSize] = useState<number>(25);
  const [pageIndex, setPageIndex] = useState<number>(0);

  const filteredRows = table.getRowModel().rows;
  const totalRows = filteredRows.length;
  const effectivePageSize = pageSize <= 0 ? Math.max(1, totalRows) : pageSize;
  const totalPages = Math.max(1, Math.ceil(totalRows / effectivePageSize));
  const safePageIndex = Math.min(pageIndex, totalPages - 1);
  const startIdx = safePageIndex * effectivePageSize;
  const endIdx = Math.min(totalRows, startIdx + effectivePageSize);
  const pageRows = filteredRows.slice(startIdx, endIdx);

  useEffect(() => {
    setPageIndex(0);
  }, [rows, globalFilter, pageSize]);

  const exportExcel = () => {
    const exportRows = filteredRows.map((r) => r.original);
    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Data');
    XLSX.writeFile(wb, `${(config.title || 'export').replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`);
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="relative flex-1 max-w-xs">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
          <input
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder="Filter rows..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 focus:outline-none focus:border-blue-500"
          />
        </div>
        <button
          onClick={exportExcel}
          className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-slate-600 dark:text-slate-300"
        >
          <Download className="w-3.5 h-3.5" /> Excel
        </button>
      </div>
      <div className="overflow-auto flex-1 max-h-[560px] rounded-xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900">
        <table className="w-full text-xs text-left border-collapse">
          <thead className="bg-[#F9FBFC] dark:bg-slate-800/90 sticky top-0 z-10">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                <th className="px-3 py-2.5 w-12 font-semibold text-[#696E7B] dark:text-slate-400 border-b border-[#E8EDF3] dark:border-slate-700 whitespace-nowrap">
                  #
                </th>
                {hg.headers.map((header) => (
                  <th
                    key={header.id}
                    onClick={header.column.getToggleSortingHandler()}
                    className="px-3 py-2.5 font-semibold text-[#509EE3] dark:text-sky-400 border-b border-[#E8EDF3] dark:border-slate-700 cursor-pointer select-none whitespace-nowrap"
                  >
                    <span className="inline-flex items-center gap-1">
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      <ArrowUpDown className="w-3 h-3 opacity-40" />
                    </span>
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-[#F0F3F6] dark:divide-slate-800/70">
            {pageRows.map((row, rowIdx) => (
              <tr
                key={row.id}
                onClick={() => onRowClick?.(row.original)}
                className="hover:bg-[#EEF6FC]/70 dark:hover:bg-blue-500/10 cursor-pointer transition-colors"
              >
                <td className="px-3 py-2 whitespace-nowrap">
                  <span className="inline-flex items-center justify-center min-w-[24px] h-5 px-1.5 rounded-md bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3] dark:text-sky-400 font-bold text-[11px] tabular-nums">
                    {startIdx + rowIdx + 1}
                  </span>
                </td>
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className="px-3 py-2 whitespace-nowrap text-[#22242B] dark:text-slate-200">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#696E7B] dark:text-slate-400">
        <div className="inline-flex items-center gap-2">
          <span>
            Showing <strong>{totalRows === 0 ? 0 : startIdx + 1}–{endIdx}</strong> of <strong>{totalRows.toLocaleString()}</strong> rows
          </span>
          <label className="inline-flex items-center gap-1">
            <span>Rows:</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 text-[#22242B] dark:text-slate-200 font-semibold cursor-pointer"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={0}>All ({totalRows})</option>
            </select>
          </label>
        </div>

        <div className="inline-flex items-center gap-1">
          {totalPages > 1 && (
            <>
              <button
                type="button"
                disabled={safePageIndex === 0}
                onClick={() => setPageIndex(0)}
                className="p-1 rounded-md border border-[#E2E8F0] dark:border-slate-700 disabled:opacity-35 hover:border-[#509EE3] cursor-pointer"
                title="First page"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={safePageIndex === 0}
                onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                className="p-1 rounded-md border border-[#E2E8F0] dark:border-slate-700 disabled:opacity-35 hover:border-[#509EE3] cursor-pointer"
                title="Previous page"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 font-semibold tabular-nums">
                Page {safePageIndex + 1} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePageIndex >= totalPages - 1}
                onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
                className="p-1 rounded-md border border-[#E2E8F0] dark:border-slate-700 disabled:opacity-35 hover:border-[#509EE3] cursor-pointer"
                title="Next page"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={safePageIndex >= totalPages - 1}
                onClick={() => setPageIndex(totalPages - 1)}
                className="p-1 rounded-md border border-[#E2E8F0] dark:border-slate-700 disabled:opacity-35 hover:border-[#509EE3] cursor-pointer"
                title="Last page"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          {config.inCellDataBars && (
            <span className="ml-2 inline-flex items-center gap-1 text-blue-400">
              <Sparkles className="w-3 h-3" /> Data Bars
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// #3. Power BI Decomposition Tree (Interactive Root-to-Leaf AI Split)
// ============================================================================

const DecompositionTreeVisual: React.FC<{
  config: ChartConfig;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  palette: string[];
}> = ({ config, rows, columns, palette }) => {
  const numCols = columns.filter((c) => isNumericCol(c, rows) && !isIdName(c.name)).map((c) => c.name);
  const dimCols = columns.filter((c) => !isNumericCol(c, rows) && !isIdName(c.name)).map((c) => c.name);
  const metricCol = (config.yFields || []).find((f) => numCols.includes(f)) || numCols[0] || '';
  const [levels, setLevels] = useState<string[]>(() => (dimCols[0] ? [dimCols[0]] : []));
  const [selectedPath, setSelectedPath] = useState<Record<number, string>>({});

  const totalMetric = useMemo(
    () => (metricCol ? rows.reduce((acc, r) => acc + toNum(r[metricCol]), 0) : rows.length),
    [rows, metricCol]
  );

  const remainingDims = dimCols.filter((d) => !levels.includes(d));

  const addBestSplit = () => {
    if (remainingDims.length === 0) return;
    let bestDim = remainingDims[0];
    let bestSpread = -1;
    for (const d of remainingDims) {
      const grp = new Map<string, number>();
      for (const r of rows) {
        const k = String(r[d] ?? 'Unknown');
        grp.set(k, (grp.get(k) || 0) + (metricCol ? toNum(r[metricCol]) : 1));
      }
      const vals = [...grp.values()];
      const spread = vals.length > 1 ? Math.max(...vals) - Math.min(...vals) : 0;
      if (spread > bestSpread) {
        bestSpread = spread;
        bestDim = d;
      }
    }
    setLevels((prev) => [...prev, bestDim]);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-bold text-[#696E7B]">Drill Levels:</span>
        {remainingDims.length > 0 && (
          <>
            <select
              value=""
              onChange={(e) => e.target.value && setLevels((prev) => [...prev, e.target.value])}
              className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-[#D8E0EA] dark:border-slate-700 text-xs cursor-pointer"
            >
              <option value="">+ Add Split Dimension...</option>
              {remainingDims.map((d) => (
                <option key={d} value={d}>
                  {labelOf(d)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={addBestSplit}
              className="px-2.5 py-1 rounded-lg bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" /> AI Auto-Split
            </button>
          </>
        )}
        {levels.length > 1 && (
          <button
            type="button"
            onClick={() => {
              setLevels(levels.slice(0, 1));
              setSelectedPath({});
            }}
            className="text-[11px] text-rose-500 font-semibold hover:underline cursor-pointer"
          >
            Reset Tree
          </button>
        )}
      </div>

      <div className="flex gap-3 overflow-x-auto pb-2">
        <div className="min-w-[180px] shrink-0 rounded-xl border-2 border-[#509EE3] bg-[#EEF6FC]/60 dark:bg-sky-500/10 p-3.5 flex flex-col justify-center">
          <div className="text-[10px] font-bold uppercase text-[#509EE3]">Root Total</div>
          <div className="text-xl font-extrabold tabular-nums text-[#22242B] dark:text-white mt-0.5">
            {formatMetricValue(totalMetric, config.numberFormat, config.currencySymbol)}
          </div>
          <div className="text-[11px] text-[#696E7B] dark:text-slate-400">{metricCol ? labelOf(metricCol) : 'Records'}</div>
        </div>

        {levels.map((dim, lvlIdx) => {
          let scoped = rows;
          for (let p = 0; p < lvlIdx; p++) {
            const picked = selectedPath[p];
            if (picked) scoped = scoped.filter((r) => String(r[levels[p]] ?? 'Unknown') === picked);
          }
          const totals = new Map<string, number>();
          for (const r of scoped) {
            const k = String(r[dim] ?? 'Unknown');
            totals.set(k, (totals.get(k) || 0) + (metricCol ? toNum(r[metricCol]) : 1));
          }
          const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
          const parentSum = Math.max(1, sorted.reduce((a, [, v]) => a + Math.abs(v), 0));
          const maxNode = Math.max(1, ...sorted.map(([, v]) => Math.abs(v)));
          const activeVal = selectedPath[lvlIdx] || sorted[0]?.[0];
          const color = palette[lvlIdx % palette.length];

          return (
            <div key={dim} className="min-w-[235px] shrink-0 rounded-xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-extrabold uppercase text-[#696E7B] pb-1 border-b border-[#F0F3F6] dark:border-slate-800">
                <span>{labelOf(dim)}</span>
                <button
                  type="button"
                  onClick={() => setLevels((prev) => prev.filter((_, i) => i !== lvlIdx))}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer"
                  title="Remove level"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
              {sorted.map(([name, val]) => {
                const pct = Math.round((Math.abs(val) / parentSum) * 1000) / 10;
                const barW = Math.round((Math.abs(val) / maxNode) * 100);
                const isSelected = activeVal === name;
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setSelectedPath((prev) => ({ ...prev, [lvlIdx]: name }))}
                    className={`w-full text-left p-2 rounded-lg border transition cursor-pointer ${
                      isSelected
                        ? 'border-[#509EE3] bg-[#EEF6FC]/70 dark:bg-sky-500/15'
                        : 'border-transparent hover:bg-[#F9FBFC] dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-semibold text-[#22242B] dark:text-slate-100 truncate">{name}</span>
                      <span className="font-bold tabular-nums text-[#22242B] dark:text-white shrink-0">
                        {formatMetricValue(val, 'compact', config.currencySymbol)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <div className="flex-1 h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div className="h-full rounded-full" style={{ width: `${barW}%`, background: color }} />
                      </div>
                      <span className="text-[10px] font-semibold text-slate-400 tabular-nums w-10 text-right">{pct}%</span>
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================================================
// #3. Power BI Key Influencers Visual (Statistical Driver Cards + Lift Bars)
// ============================================================================

const KeyInfluencersVisual: React.FC<{
  config: ChartConfig;
  rows: Record<string, unknown>[];
  palette: string[];
}> = ({ config, rows, palette }) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const active = rows[selectedIdx] || rows[0];
  if (!active) return null;

  const groupAvg = toNum(active.group_avg);
  const overallAvg = toNum(active.overall_avg);
  const maxBar = Math.max(Math.abs(groupAvg), Math.abs(overallAvg), 1);

  return (
    <div className="grid md:grid-cols-12 gap-4">
      <div className="md:col-span-7 space-y-2 max-h-[420px] overflow-y-auto pr-1">
        {rows.map((r, idx) => {
          const delta = toNum(r.impact_delta);
          const lift = toNum(r.lift_ratio);
          const isPos = delta >= 0;
          return (
            <button
              key={idx}
              type="button"
              onClick={() => setSelectedIdx(idx)}
              className={`w-full text-left p-3 rounded-xl border flex items-center justify-between gap-3 transition cursor-pointer ${
                idx === selectedIdx
                  ? 'border-[#509EE3] bg-[#EEF6FC]/70 dark:bg-sky-500/15'
                  : 'border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-[#509EE3]/60'
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-[#22242B] dark:text-white truncate">
                  {String(r.influencer ?? '')}
                </div>
                <div className="text-[11px] text-[#696E7B] dark:text-slate-400">
                  Group avg: <strong>{formatMetricValue(r.group_avg, config.numberFormat, config.currencySymbol)}</strong> · {String(r.sample_count ?? '')} records
                </div>
              </div>
              <div
                className={`px-3 py-1.5 rounded-full text-xs font-extrabold tabular-nums shrink-0 ${
                  isPos ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                }`}
              >
                {lift > 0 ? `${lift}x` : `${isPos ? '+' : ''}${delta}`}
              </div>
            </button>
          );
        })}
      </div>

      <div className="md:col-span-5 rounded-xl border border-[#E8EDF3] dark:border-slate-800 bg-[#F9FBFC] dark:bg-slate-950 p-4 flex flex-col justify-center space-y-4">
        <div>
          <div className="text-[10.5px] font-bold uppercase text-[#509EE3]">Selected Driver Impact</div>
          <div className="text-sm font-extrabold text-[#22242B] dark:text-white mt-0.5">{String(active.influencer ?? '')}</div>
          <div className="text-xs text-[#696E7B] dark:text-slate-400 mt-1">
            Shifts average by{' '}
            <strong className={toNum(active.impact_delta) >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
              {toNum(active.impact_delta) >= 0 ? '+' : ''}
              {formatMetricValue(active.impact_delta, config.numberFormat, config.currencySymbol)}
            </strong>{' '}
            compared to the overall mean.
          </div>
        </div>
        <div className="space-y-3 text-xs">
          <div>
            <div className="flex justify-between font-bold mb-1">
              <span>{String(active.factor_value ?? 'Selected')}</span>
              <span className="tabular-nums">{formatMetricValue(groupAvg, config.numberFormat, config.currencySymbol)}</span>
            </div>
            <div className="h-5 rounded-lg bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div className="h-full rounded-lg" style={{ width: `${Math.round((Math.abs(groupAvg) / maxBar) * 100)}%`, background: palette[0] }} />
            </div>
          </div>
          <div>
            <div className="flex justify-between font-semibold text-[#696E7B] mb-1">
              <span>Overall Average</span>
              <span className="tabular-nums">{formatMetricValue(overallAvg, config.numberFormat, config.currencySymbol)}</span>
            </div>
            <div className="h-5 rounded-lg bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div className="h-full rounded-lg bg-slate-400" style={{ width: `${Math.round((Math.abs(overallAvg) / maxBar) * 100)}%` }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// #7. Tableau Small Multiples (Synchronized Trellis Grid)
// ============================================================================

const SmallMultiplesVisual: React.FC<{
  config: ChartConfig;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  palette: string[];
  darkMode: boolean;
}> = ({ config, rows, columns, palette, darkMode }) => {
  const textCols = columns.filter((c) => !isNumericCol(c, rows) && !isIdName(c.name)).map((c) => c.name);
  const numCols = columns.filter((c) => isNumericCol(c, rows) && !isIdName(c.name)).map((c) => c.name);
  const facetCol = config.format?.smallMultipleField || config.seriesField || textCols[1] || textCols[0] || '';
  const xCol = textCols.find((c) => c !== facetCol) || textCols[0] || columns[0]?.name || '';
  const yCol = (config.yFields || []).find((f) => numCols.includes(f)) || numCols[0] || '';

  const groups = useMemo(() => {
    const map = new Map<string, Record<string, unknown>[]>();
    for (const r of rows) {
      const k = String(r[facetCol] ?? 'Other');
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(r);
    }
    return [...map.entries()].slice(0, 12);
  }, [rows, facetCol]);

  const sharedMax = useMemo(
    () => Math.max(1, ...rows.map((r) => toNum(r[yCol]))),
    [rows, yCol]
  );

  return (
    <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
      {groups.map(([facetVal, grpRows], idx) => (
        <div
          key={facetVal}
          className="rounded-xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2"
        >
          <div className="flex items-center justify-between text-xs font-extrabold text-[#22242B] dark:text-white border-b border-[#F0F3F6] dark:border-slate-800 pb-1.5">
            <span className="truncate">{facetVal}</span>
            <span className="text-[10px] text-slate-400">{grpRows.length} pts</span>
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {grpRows.slice(0, 8).map((r, rIdx) => {
              const val = toNum(r[yCol]);
              const pct = Math.min(100, Math.round((Math.abs(val) / sharedMax) * 100));
              return (
                <div key={rIdx} className="text-[11px]">
                  <div className="flex justify-between gap-2">
                    <span className={`truncate ${darkMode ? 'text-slate-300' : 'text-[#4C5773]'}`}>{String(r[xCol] ?? '')}</span>
                    <span className="font-bold tabular-nums shrink-0">{formatMetricValue(val, 'compact', config.currencySymbol)}</span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden mt-0.5">
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: palette[idx % palette.length] }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
};

// ============================================================================
// #7. Auto Cohort Retention Heatmap Matrix (Month 0 -> Month 6)
// ============================================================================

const CohortRetentionVisual: React.FC<{
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
}> = ({ rows, columns }) => {
  const monthCols = columns.map((c) => c.name).filter((n) => /^m\d+$/i.test(n));
  return (
    <div className="overflow-x-auto rounded-xl border border-[#E8EDF3] dark:border-slate-800">
      <table className="w-full text-xs text-center border-collapse">
        <thead className="bg-[#F9FBFC] dark:bg-slate-800/90 text-[#4C5773] dark:text-slate-300">
          <tr>
            <th className="px-3 py-2 text-left font-bold">Cohort</th>
            <th className="px-3 py-2 font-bold">Users</th>
            {monthCols.map((mc) => (
              <th key={mc} className="px-2.5 py-2 font-bold uppercase">
                {mc}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#F0F3F6] dark:divide-slate-800">
          {rows.map((r, i) => (
            <tr key={i}>
              <td className="px-3 py-2 text-left font-bold text-[#22242B] dark:text-white whitespace-nowrap">{String(r.cohort ?? '')}</td>
              <td className="px-3 py-2 font-semibold tabular-nums text-[#696E7B] dark:text-slate-300">{toNum(r.cohort_size).toLocaleString()}</td>
              {monthCols.map((mc) => {
                const pct = toNum(r[mc]);
                const alpha = Math.min(0.92, Math.max(0.06, pct / 100));
                return (
                  <td
                    key={mc}
                    className="px-2.5 py-2 font-bold tabular-nums"
                    style={{
                      backgroundColor: pct > 0 ? `rgba(37, 99, 235, ${alpha})` : 'transparent',
                      color: pct >= 45 ? '#ffffff' : undefined
                    }}
                  >
                    {pct > 0 ? `${pct}%` : '—'}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
