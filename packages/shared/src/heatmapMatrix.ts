/**
 * Heatmap matrix model: turns query rows into a proper row x column grid of values, the way analysts read a
 * heatmap (risk matrix, region x year, model x task).
 *
 * - Two category columns -> columns x rows matrix (x field = columns, series field / second category = rows).
 * - One date column only -> calendar matrix: Year (rows) x Month (Jan..Dec columns).
 * - One category column only -> a single-row strip.
 * The measure is never used as an axis (that produced a diagonal of values).
 */

type Row = Record<string, unknown>;

export interface HeatmapMatrix {
  xs: string[];
  ys: string[];
  /** [xIndex, yIndex, value] for every filled cell (duplicates summed). */
  cells: [number, number, number][];
  colTitle: string;
  rowTitle: string;
  measure: string;
  min: number;
  max: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DATE_RE = /^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[ T].*)?$/;

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && v.trim() !== '' && !DATE_RE.test(v.trim()) && Number.isFinite(Number(v))) return Number(v);
  return null;
};

const isDateCol = (rows: Row[], col: string) => {
  const vals = rows.map((r) => r[col]).filter((v) => v !== null && v !== undefined);
  return vals.length > 0 && vals.every((v) => DATE_RE.test(String(v).trim()));
};

/** "2021-01-01 00:00:00" -> "Jan 2021"; other values as text. */
export function heatmapLabel(v: unknown): string {
  const s = String(v ?? '').trim();
  const m = s.match(DATE_RE);
  if (!m) return s || '(blank)';
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return s;
  return m[3] && m[3] !== '01' ? `${Number(m[3])} ${month} ${m[1]}` : `${month} ${m[1]}`;
}

/** Natural order: dates chronologically, numbers numerically, text as it first appears. */
function orderKeys(keys: string[], raw: Map<string, unknown>): string[] {
  const vals = keys.map((k) => raw.get(k));
  if (vals.every((v) => DATE_RE.test(String(v ?? '').trim()))) return [...keys].sort((a, b) => String(raw.get(a)).localeCompare(String(raw.get(b))));
  if (vals.every((v) => num(v) !== null)) return [...keys].sort((a, b) => (num(raw.get(a)) ?? 0) - (num(raw.get(b)) ?? 0));
  return keys;
}

export function buildHeatmapMatrix(
  rows: Row[],
  columns: { name: string; type?: string }[],
  config: { xField?: string; seriesField?: string; yFields?: string[] }
): HeatmapMatrix {
  const names = columns.length > 0 ? columns.map((c) => c.name) : Object.keys(rows[0] || {});
  const numericCols = names.filter((c) => rows.length > 0 && rows.every((r) => r[c] === null || r[c] === undefined || num(r[c]) !== null) && !isDateCol(rows, c));
  const measure = (config.yFields || []).find((f) => numericCols.includes(f)) || numericCols[numericCols.length - 1] || names[names.length - 1] || '';
  // Dimensions: every non-measure column that is not purely numeric (a numeric "year" column also counts if named so).
  const dims = names.filter((c) => c !== measure && (!numericCols.includes(c) || /(^|_)(year|month|quarter|week|day|hour|rank|grade|level|score|band|bucket|likelihood|severity|impact)($|_)/i.test(c)));

  let colOf: (r: Row) => unknown;
  let rowOf: (r: Row) => unknown;
  let colTitle = '';
  let rowTitle = '';
  let calendar = false;

  const xField = config.xField && dims.includes(config.xField) ? config.xField : dims[0];
  const seriesField = config.seriesField && dims.includes(config.seriesField) && config.seriesField !== xField ? config.seriesField : dims.find((d) => d !== xField);

  if (xField && seriesField) {
    colOf = (r) => r[xField];
    rowOf = (r) => r[seriesField];
    colTitle = xField;
    rowTitle = seriesField;
  } else if (xField && isDateCol(rows, xField)) {
    calendar = true;
    colOf = (r) => String(r[xField] ?? '').match(DATE_RE)?.[2] ?? '';
    rowOf = (r) => String(r[xField] ?? '').match(DATE_RE)?.[1] ?? '';
    colTitle = 'Month';
    rowTitle = 'Year';
  } else {
    colOf = (r) => (xField ? r[xField] : '');
    rowOf = () => measure;
    colTitle = xField || '';
    rowTitle = '';
  }

  const rawX = new Map<string, unknown>();
  const rawY = new Map<string, unknown>();
  const sums = new Map<string, number>();
  for (const r of rows) {
    const v = num(r[measure]);
    if (v === null) continue;
    const cx = colOf(r);
    const cy = rowOf(r);
    const kx = String(cx ?? '');
    const ky = String(cy ?? '');
    if (!rawX.has(kx)) rawX.set(kx, cx);
    if (!rawY.has(ky)) rawY.set(ky, cy);
    sums.set(`${kx}\u0000${ky}`, (sums.get(`${kx}\u0000${ky}`) || 0) + v);
  }
  let xKeys = orderKeys([...rawX.keys()], rawX);
  let yKeys = orderKeys([...rawY.keys()], rawY);
  // Risk-style scales read top-down from high to low (5 Very Likely at the top), like a risk matrix.
  if (/likelihood|probability|severity|impact|risk|rating|score|level/i.test(rowTitle) && yKeys.every((k) => num(rawY.get(k)) !== null)) yKeys = [...yKeys].reverse();
  if (calendar) xKeys = [...rawX.keys()].sort();

  const cells: [number, number, number][] = [];
  for (const [k, v] of sums) {
    const [kx, ky] = k.split('\u0000');
    cells.push([xKeys.indexOf(kx), yKeys.indexOf(ky), Math.round(v * 1e6) / 1e6]);
  }
  const vals = cells.map((c) => c[2]);
  return {
    xs: calendar ? xKeys.map((m) => MONTHS[Number(m) - 1] || m) : xKeys.map((k) => heatmapLabel(rawX.get(k))),
    ys: calendar ? yKeys : yKeys.map((k) => heatmapLabel(rawY.get(k))),
    cells,
    colTitle,
    rowTitle,
    measure,
    min: vals.length ? Math.min(...vals) : 0,
    max: vals.length ? Math.max(...vals) : 1
  };
}

/** Sequential ramp (light -> deep red, like the classic heatmap) and a diverging ramp for data with negatives. */
export const HEATMAP_SEQUENTIAL = ['#fff5eb', '#fdd0a2', '#fdae6b', '#f16913', '#d94801', '#a63603', '#67000d'];
export const HEATMAP_DIVERGING = ['#2166ac', '#67a9cf', '#d1e5f0', '#f7f7f7', '#fddbc7', '#ef8a62', '#b2182b'];

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Colour of a value on the ramp (same interpolation as the colour bar). */
export function heatmapColor(v: number, min: number, max: number, ramp: string[]): string {
  const t = max === min ? 1 : Math.max(0, Math.min(1, (v - min) / (max - min)));
  const pos = t * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(pos));
  const f = pos - i;
  const a = hex(ramp[i]);
  const b = hex(ramp[i + 1]);
  return `rgb(${a.map((x, k) => Math.round(x + (b[k] - x) * f)).join(',')})`;
}

/** Dark text on light cells, white text on dark cells (relative luminance). */
export function heatmapTextColor(rgb: string): string {
  const [r, g, b] = (rgb.match(/\d+/g) || ['0', '0', '0']).map(Number).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.32 ? '#1f2937' : '#ffffff';
}

/**
 * Colour scale for the cells. With heavily skewed data (one cell 100x the typical one) a linear scale paints every
 * other cell the same pale shade, so colour follows the square root of the value instead; labels, tooltips and the
 * colour bar's end labels always show the real values.
 */
export function heatmapColorScale(values: number[]): { skewed: boolean; t: (v: number) => number } {
  const abs = values.map((v) => Math.abs(v)).sort((a, b) => a - b);
  const median = abs[Math.floor(abs.length / 2)] || 0;
  const max = abs[abs.length - 1] || 0;
  const skewed = abs.length >= 4 && median > 0 && max / median > 8;
  return { skewed, t: (v: number) => (skewed ? Math.sign(v) * Math.sqrt(Math.abs(v)) : v) };
}
