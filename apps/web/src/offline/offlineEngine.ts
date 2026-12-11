/**
 * Offline query engine for exported dashboards.
 *
 * A TypeScript port of the filtering logic the offline HTML export has always used (apps/api/src/exporters.ts,
 * computeRowsForCard / getFilteredCube / inferFields), so the React dashboard inside an export shows exactly the
 * numbers the export showed before:
 *  1. no filter            -> the card's DuckDB result as exported;
 *  2. one filter           -> the exact DuckDB slice pre-computed at export time (card.bySlicer);
 *  3. several filters      -> the first exact single-filter slice, labelled "Filtered by X only";
 *  4. no pre-computed slice -> the card's own rows filtered directly, or an additive re-aggregation of the cube;
 *     non-additive KPIs (averages, ratios, windows, WHERE subsets) are NOT re-aggregated and are labelled.
 */
import type { Dashboard, SavedQuestion } from '@wondertech/shared';
import type { OfflineSqlData } from './offlineSql';

type Row = Record<string, unknown>;

export interface OfflineCardPayload {
  cardId: string;
  title: string;
  subtitle?: string;
  chartConfig: SavedQuestion['chartConfig'];
  rows: Row[];
  columns: { name: string; type: string }[];
  bySlicer?: Record<string, Record<string, Row[]>>;
  aiInsight?: string;
  sql: string;
  w: number;
  h: number;
}

export interface OfflineDashboardBundle {
  exportedAt: string;
  branding: { appName?: string; logoText?: string; footerText?: string; defaultTheme?: string } & Record<string, unknown>;
  dashboard: Dashboard;
  questions?: SavedQuestion[];
  totalSourceRows: number;
  cubeMode: 'granular' | 'olap_cube';
  cubeRows: Row[];
  slicerOptions: Record<string, string[]>;
  cardData: Record<string, OfflineCardPayload>;
  geoMaps?: Record<string, unknown>;
  geoManifest?: { id: string; file: string; regions: string[] }[];
  /** Cities placed on maps (only the matched ones). */
  geoCities?: { cities: [string, string, string, number, number, number][]; packByCountry: Record<string, string> };
  /** Tables + schema for exact offline filtering with DuckDB-WASM (absent when the data was too large to embed). */
  sqlData?: OfflineSqlData;
}

export type ActiveFilter = [column: string, value: string];

export function matchColKey(row: Row | undefined, targetCol: string): string | null {
  if (!row || !targetCol) return null;
  if (targetCol in row) return targetCol;
  const norm = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const t = norm(targetCol);
  for (const k of Object.keys(row)) {
    const nk = norm(k);
    if (nk === t || nk.includes(t) || t.includes(nk)) return k;
  }
  return null;
}

function filteredCube(bundle: OfflineDashboardBundle, active: ActiveFilter[]): Row[] {
  return (bundle.cubeRows || []).filter((r) => {
    for (const [col, val] of active) {
      const rk = matchColKey(r, col);
      if (rk && String(r[rk] ?? '').toLowerCase() !== String(val).toLowerCase()) return false;
    }
    return true;
  });
}

export function inferFields(cfg: SavedQuestion['chartConfig'], rows: Row[]) {
  const sample = rows[0] || {};
  const keys = Object.keys(sample);
  const isNum = (k: string) => typeof sample[k] === 'number' && !/(^id$|_id$|^sn$|^sno$)/i.test(k);
  const numCols = keys.filter(isNum);
  const textCols = keys.filter((k) => !isNum(k) && !/(^id$|_id$|^sn$|^sno$)/i.test(k));
  let xField = cfg.xField && keys.includes(cfg.xField) ? cfg.xField : textCols[0] || keys[0] || '';
  if (rows.length > 1 && xField && new Set(rows.map((r) => String(r[xField] ?? ''))).size <= 1) {
    const betterX = textCols.find((tc) => tc !== xField && new Set(rows.map((r) => String(r[tc] ?? ''))).size > 1);
    if (betterX) xField = betterX;
  }
  const validY = (cfg.yFields || []).filter((y) => keys.includes(y));
  const yFields = validY.length > 0 ? validY : numCols.length > 0 ? numCols.slice(0, 2) : [keys[keys.length - 1]].filter(Boolean);
  return { xField, yFields };
}

export function computeOfflineRows(bundle: OfflineDashboardBundle, card: OfflineCardPayload, active: ActiveFilter[]): { rows: Row[]; note?: string } {
  const cfg = card.chartConfig;
  const cardRows = card.rows || [];
  if (active.length === 0) return { rows: cardRows };

  // 0. Exact DuckDB slice pre-computed at export time.
  if (card.bySlicer) {
    for (const [col, val] of active) {
      const sliceCol = card.bySlicer[col] || Object.entries(card.bySlicer).find(([k]) => k.toLowerCase() === String(col).toLowerCase())?.[1];
      if (sliceCol && Object.prototype.hasOwnProperty.call(sliceCol, val)) {
        const note = active.length > 1 ? `Filtered by ${String(col).replace(/^__month__:/, 'month ').replace(/_/g, ' ')} only (combined filters need the live app)` : undefined;
        return { rows: sliceCol[val] || [], note };
      }
    }
  }

  const sqlText = String(card.sql || '');
  const additiveKpi = /^\s*SELECT\s+(ROUND\s*\(\s*)?(SUM|COUNT)\s*\(/i.test(sqlText) && !/\b(WHERE|AVG|ROW_NUMBER|LAG|LEAD|OVER|FILTER|HAVING|WITH)\b|\/|\bJOIN\b/i.test(sqlText);
  const isKpiCard = cfg.chartType === 'kpi' || cfg.chartType === 'gauge' || (cfg.chartType as string) === 'multi_kpi';
  if (isKpiCard && !additiveKpi) return { rows: cardRows, note: 'Not filtered offline — open the live app for this filter' };

  // 1. Filter the card's own rows when they contain the filtered column.
  const sampleCard = cardRows[0] || {};
  const canFilterCardDirectly = active.some(([col]) => Boolean(matchColKey(sampleCard, col)));
  if (canFilterCardDirectly && cfg.chartType !== 'kpi') {
    const direct = cardRows.filter((r) => {
      for (const [col, val] of active) {
        const rk = matchColKey(r, col);
        if (rk && String(r[rk] ?? '').toLowerCase() !== String(val).toLowerCase()) return false;
      }
      return true;
    });
    if (direct.length > 0) return { rows: direct };
  }

  // 2. Additive re-aggregation of the filtered cube.
  const cube = filteredCube(bundle, active);
  if (cube.length === 0) return { rows: cardRows };
  const sample = cube[0] || {};
  const { xField, yFields } = inferFields(cfg, cardRows);
  const resolveCubeMetric = (y: string): string | null => {
    if (!y) return null;
    if (y in sample && typeof sample[y] === 'number') return y;
    const stripped = y.replace(/^(total_|sum_|avg_|count_|net_)/i, '');
    if (stripped in sample && typeof sample[stripped] === 'number') return stripped;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const ny = norm(stripped);
    for (const k of Object.keys(sample)) {
      if (typeof sample[k] === 'number' && (norm(k).includes(ny) || ny.includes(norm(k)))) return k;
    }
    return null;
  };

  if (cfg.chartType === 'kpi' || cfg.chartType === 'gauge') {
    const yName = yFields[0] || Object.keys(sampleCard)[0] || 'value';
    if (/candidates|records|orders|count|rows/i.test(yName) && ('record_count' in sample || 'orders' in sample)) {
      const cntKey = 'record_count' in sample ? 'record_count' : 'orders';
      return { rows: [{ [yName]: cube.reduce((a, r) => a + (Number(r[cntKey]) || 1), 0) }] };
    }
    const ck = resolveCubeMetric(yName);
    if (ck) return { rows: [{ [yName]: Math.round(cube.reduce((a, r) => a + (Number(r[ck]) || 0), 0) * 100) / 100 }] };
    return { rows: cardRows };
  }

  const cxField = matchColKey(sample, xField);
  if (cxField) {
    const mappedY = yFields.map((y) => ({ y, ck: resolveCubeMetric(y) })).filter((m): m is { y: string; ck: string } => Boolean(m.ck));
    if (mappedY.length > 0) {
      const map = new Map<string, Row>();
      for (const r of cube) {
        const k = String(r[cxField] ?? 'Unknown');
        if (!map.has(k)) {
          const init: Row = { [xField]: r[cxField] };
          mappedY.forEach((m) => (init[m.y] = 0));
          map.set(k, init);
        }
        const acc = map.get(k)!;
        mappedY.forEach((m) => (acc[m.y] = Math.round(((acc[m.y] as number) + (Number(r[m.ck]) || 0)) * 100) / 100));
      }
      const arr = Array.from(map.values());
      arr.sort((a, b) => (Number(b[mappedY[0].y]) || 0) - (Number(a[mappedY[0].y]) || 0));
      return { rows: arr };
    }
  }
  return { rows: cardRows };
}
