/**
 * Pre-computed heatmap matrix for the server-rendered exports (single-visual HTML, visual export engine), built with
 * the same shared model as the app's renderer (@wondertech/shared buildHeatmapMatrix), so every output shows the
 * same row x column grid, colours and labels. The page script only draws it (see HEATMAP_INLINE_JS).
 */
import { buildHeatmapMatrix, heatmapColor, heatmapColorScale, heatmapTextColor, HEATMAP_DIVERGING, HEATMAP_SEQUENTIAL } from '@wondertech/shared';

export interface HeatmapSpec {
  xs: string[];
  ys: string[];
  data: { value: [number, number, number, number]; label: { color: string } }[];
  /** Colour-scale bounds (square-root space when the data is skewed). */
  cLo: number;
  cHi: number;
  labels: string[];
  lo: number;
  hi: number;
  ramp: string[];
  hiText: string;
  loText: string;
  yLabelW: number;
  rotate: number;
  bottom: number;
  rowTitle: string;
  colTitle: string;
  measure: string;
}

function shortNumber(v: number, currency?: string, percent = false): string {
  if (percent) return `${Number(v.toFixed(1)).toLocaleString('en-US')}%`;
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  const unit = currency || '';
  if (abs >= 1e9) return `${sign}${unit}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${unit}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e4) return `${sign}${unit}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${unit}${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

export function buildHeatmapSpec(
  rows: Record<string, unknown>[],
  columns: { name: string; type?: string }[],
  config: { xField?: string; seriesField?: string; yFields?: string[]; numberFormat?: string; currencySymbol?: string }
): HeatmapSpec {
  const m = buildHeatmapMatrix(rows, columns, config);
  const diverging = m.min < 0 && m.max > 0;
  const ramp = diverging ? HEATMAP_DIVERGING : HEATMAP_SEQUENTIAL;
  const span = Math.max(Math.abs(m.min), Math.abs(m.max));
  const lo = diverging ? -span : m.min;
  const hi = diverging ? span : m.max;
  const scale = heatmapColorScale(m.cells.map((c) => c[2]));
  const isCount = /(count|_num$|^num_|number|qty|quantity|units|records|orders$)/i.test(m.measure);
  const isCurrency = config.numberFormat === 'currency' || (!isCount && /(amount|revenue|sales|profit|cost|price|payment|spend|income|balance|funded|received)/i.test(m.measure));
  const isPercent = config.numberFormat === 'percent' || /(_pct|percent|rate|share)$/i.test(m.measure);
  const fmt = (v: number) => shortNumber(v, isCurrency ? config.currencySymbol || '$' : undefined, isPercent);
  const longestX = Math.max(1, ...m.xs.map((x) => x.length));
  const rotate = m.xs.length > 8 && longestX > 4 ? 45 : longestX > 14 ? 45 : 0;
  const xLabelH = rotate ? Math.min(90, longestX * 4.6 + 14) : 26;
  return {
    xs: m.xs,
    ys: m.ys,
    data: m.cells.map(([x, y, v]) => ({ value: [x, y, v, scale.t(v)], label: { color: heatmapTextColor(heatmapColor(scale.t(v), scale.t(lo), scale.t(hi), ramp)) } })),
    cLo: scale.t(lo),
    cHi: scale.t(hi),
    labels: m.cells.map(([, , v]) => fmt(v)),
    lo,
    hi,
    ramp,
    hiText: fmt(hi),
    loText: fmt(lo),
    yLabelW: Math.min(170, Math.max(36, ...m.ys.map((y) => y.length * 6.4)) + 14),
    rotate,
    bottom: xLabelH + 10 + (m.colTitle ? 18 : 0),
    rowTitle: m.rowTitle,
    colTitle: m.colTitle,
    measure: m.measure
  };
}

/**
 * Browser-side drawing of a HeatmapSpec (plain ES5: it runs inside exported pages). `sub` is the axis text colour,
 * `grid` the cell border colour.
 */
export const HEATMAP_INLINE_JS = `function wtHeatmapOption(h, sub, grid) {
  return {
    tooltip: { confine: true, formatter: function (p) { return (h.rowTitle ? h.rowTitle.replace(/_/g, ' ') + ': ' : '') + '<b>' + h.ys[p.value[1]] + '</b><br/>' + (h.colTitle ? h.colTitle.replace(/_/g, ' ') + ': ' : '') + '<b>' + h.xs[p.value[0]] + '</b><br/>' + h.measure.replace(/_/g, ' ') + ': <b>' + h.labels[p.dataIndex] + '</b>'; } },
    grid: { left: h.yLabelW, right: 78, top: 12, bottom: h.bottom },
    xAxis: { type: 'category', data: h.xs, name: h.colTitle ? h.colTitle.replace(/_/g, ' ') : '', nameLocation: 'middle', nameGap: h.bottom - 22, nameTextStyle: { color: sub, fontSize: 11, fontWeight: 600 }, axisLabel: { color: sub, fontSize: 11, interval: 0, rotate: h.rotate }, axisTick: { show: false }, axisLine: { show: false } },
    yAxis: { type: 'category', data: h.ys, inverse: true, axisLabel: { color: sub, fontSize: 11, interval: 0 }, axisTick: { show: false }, axisLine: { show: false } },
    visualMap: { type: 'continuous', min: h.cLo, max: h.cHi, dimension: 3, calculable: false, inRange: { color: h.ramp }, orient: 'vertical', right: 8, top: 'middle', itemWidth: 12, itemHeight: 200, text: [h.hiText, h.loText], textGap: 6, textStyle: { color: sub, fontSize: 10 }, seriesIndex: 0 },
    series: [{ type: 'heatmap', data: h.data, label: { show: true, fontSize: 11, fontWeight: 600, formatter: function (p) { return h.labels[p.dataIndex]; } }, itemStyle: { borderWidth: 1, borderColor: grid }, emphasis: { itemStyle: { borderWidth: 2, borderColor: '#0f172a' } } }]
  };
}`;
