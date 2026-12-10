import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import type { Dashboard, DashboardDesignConfig, VisualThemeDefinition } from '@wondertech/shared';
import { BUILT_IN_THEMES, renderInlineIconSvg, resolveSemanticIconId } from '@wondertech/shared';
import { runRawSql } from './duckdb.js';
import { store } from './store.js';
import { getAssetDataUri, readVisualAssetBuffer } from './visualAssetService.js';
import { getThemeById, recommendVisualDesignForWorkspace } from './visualIntelligenceEngine.js';
import { clampNumber, isSafeCssColor, safeThemeForRender } from './visualValidation.js';
import {
  EXECUTIVE_BRIEF_EXPORT_CSS,
  EXECUTIVE_BRIEF_EXPORT_JS,
  renderExecutiveBriefExportHtml,
  resolveExportBrief
} from './executiveBriefExportHtml.js';
import { briefBundleScriptTag, briefMountHtml } from './briefStandaloneEmbed.js';

// ============================================================================
// WonderTech BI — Unified Visual Export Engine
// Shared Visual Specification -> Offline Single-File HTML, Offline ZIP Package,
// Print/PDF Report Mode, and Styled Multi-Sheet Excel Workbook
// ============================================================================

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

let cachedEcharts: string | null = null;
function loadLocalEchartsJs(): string {
  if (cachedEcharts !== null) return cachedEcharts;
  const candidates = [
    path.join(REPO_ROOT, 'node_modules/echarts/dist/echarts.min.js'),
    path.join(REPO_ROOT, 'apps/web/node_modules/echarts/dist/echarts.min.js')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      cachedEcharts = fs.readFileSync(p, 'utf-8');
      return cachedEcharts;
    }
  }
  cachedEcharts = '';
  return '';
}

function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeSlug(s: string): string {
  return (s || 'wondertech_report').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'report';
}

interface ResolvedExportContext {
  dashboardName: string;
  description: string;
  workspaceId: string;
  designConfig: DashboardDesignConfig;
  theme: VisualThemeDefinition;
  coverDataUri: string | null;
  patternDataUri: string | null;
  logoDataUri: string | null;
  orgName: string;
  footerText: string;
  executiveSummary: string;
  dashboard: Dashboard;
  cards: {
    id: string;
    title: string;
    chartType: string;
    iconId: string;
    iconSvg: string;
    xField?: string;
    yFields: string[];
    columns: { name: string; type: string }[];
    rows: Record<string, unknown>[];
    /** Rows the card's query really returns (null when the count itself failed). */
    totalRows: number | null;
    /** True when `rows` holds fewer rows than the query returns. */
    truncated: boolean;
    /** Set when the card's query failed; the export says so instead of showing an empty visual as if it had no data. */
    error?: string;
    aiInsight?: string;
  }[];
}

/** HTML charts plot at most this many rows; tables show at most HTML_TABLE_ROWS. Both say so when they trim. */
const HTML_CHART_ROWS = 200;
const HTML_TABLE_ROWS = 25;
/** Rows per card written to the Excel workbook (Excel's own sheet limit is 1,048,575 data rows). */
const EXCEL_MAX_ROWS = Math.min(1_048_575, Math.max(1, Number(process.env.VISUAL_EXCEL_MAX_ROWS || 100_000)));

async function resolveExportContext(dashboardId: string, maxRows = HTML_CHART_ROWS): Promise<ResolvedExportContext> {
  const dash = store.data.dashboards.find((d) => d.id === dashboardId);
  if (!dash) throw new Error('Dashboard not found.');

  let designConfig = dash.designConfig;
  if (!designConfig) {
    const rec = await recommendVisualDesignForWorkspace(dash.workspaceId, { objective: dash.name });
    designConfig = rec.suggestedDesignConfig;
  }

  // Defense in depth: themes/configs stored before validation existed may hold CSS/HTML injection payloads.
  // Every value interpolated into the exported document is re-checked here and replaced by a built-in default.
  const fallbackTheme = BUILT_IN_THEMES[0];
  const baseTheme = safeThemeForRender(getThemeById(designConfig.themeId, dash.workspaceId), fallbackTheme);
  const safeCustomColors = Object.fromEntries(
    Object.entries(designConfig.customColors || {}).filter(([k, v]) => k in baseTheme.colors && isSafeCssColor(v))
  );
  const theme: VisualThemeDefinition = {
    ...baseTheme,
    colors: { ...baseTheme.colors, ...safeCustomColors }
  };
  designConfig = {
    ...designConfig,
    coverHeightPx: clampNumber(designConfig.coverHeightPx, 40, 800, 160),
    coverOpacity: clampNumber(designConfig.coverOpacity, 0, 1, 0.92)
  };

  const coverDataUri = designConfig.coverAssetId
    ? getAssetDataUri(designConfig.coverAssetId, dash.workspaceId)
    : null;
  const patternDataUri = designConfig.backgroundAssetId
    ? getAssetDataUri(designConfig.backgroundAssetId, dash.workspaceId)
    : null;
  const logoDataUri = designConfig.organizationBranding?.logoAssetId
    ? getAssetDataUri(designConfig.organizationBranding.logoAssetId, dash.workspaceId)
    : null;

  const orgName =
    designConfig.organizationBranding?.orgName || store.data.branding.appName || 'WonderTech BI';
  const footerText =
    designConfig.organizationBranding?.reportFooter ||
    `${orgName} · Generated offline by WonderTech BI Visual Intelligence`;

  const domain = designConfig.aiRecommendation?.domain || theme.category;
  const cards: ResolvedExportContext['cards'] = [];

  for (const page of dash.pages || []) {
    for (const card of page.cards || []) {
      const q = store.data.questions.find((x) => x.id === card.questionId);
      if (!q) continue;
      let rows: Record<string, unknown>[] = [];
      let columns: { name: string; type: string }[] = [];
      let totalRows: number | null = 0;
      let truncated = false;
      let error: string | undefined;
      try {
        const res = await runRawSql(dash.workspaceId, q.sql, { maxRows });
        rows = res.rows;
        columns = res.columns;
        truncated = Boolean(res.warnings?.length) && rows.length >= maxRows;
        totalRows = rows.length;
        if (truncated) {
          // The result is larger than what we keep: count it so every trimmed visual can state "N of M rows".
          try {
            const inner = q.sql.trim().replace(/;+\s*$/, '');
            const cnt = await runRawSql(dash.workspaceId, `SELECT COUNT(*) AS n FROM (${inner}) AS _wt_export_count`, { maxRows: 1 });
            totalRows = Number(cnt.rows[0]?.n ?? NaN);
            if (!Number.isFinite(totalRows)) totalRows = null;
          } catch {
            totalRows = null;
          }
        }
      } catch (err) {
        rows = [];
        columns = [];
        totalRows = null;
        error = err instanceof Error ? err.message : String(err);
      }
      const title = card.title || q.name;
      const iconId = designConfig.cardIconOverrides?.[card.id] || resolveSemanticIconId(title, domain);
      const iconSvg = renderInlineIconSvg(iconId, theme.colors.primary, 18);
      cards.push({
        id: card.id,
        title,
        chartType: q.chartConfig.chartType || 'bar',
        iconId,
        iconSvg,
        xField: q.chartConfig.xField || columns[0]?.name,
        yFields:
          q.chartConfig.yFields && q.chartConfig.yFields.length > 0
            ? q.chartConfig.yFields
            : columns.slice(1).map((c) => c.name),
        columns,
        rows,
        totalRows,
        truncated,
        error,
        aiInsight: q.aiInsight
      });
    }
  }

  return {
    dashboardName: dash.name,
    description: dash.description || '',
    workspaceId: dash.workspaceId,
    designConfig,
    theme,
    coverDataUri,
    patternDataUri,
    logoDataUri,
    orgName,
    footerText,
    executiveSummary: dash.executiveSummary || '',
    dashboard: dash,
    cards
  };
}

function buildThemeCss(ctx: ResolvedExportContext, patternUrl: string | null, orientation: 'portrait' | 'landscape'): string {
  const c = ctx.theme.colors;
  const bgCss =
    ctx.designConfig.backgroundMode === 'pattern' && patternUrl
      ? `background-color: ${c.background}; background-image: url("${patternUrl}"); background-repeat: repeat;`
      : `background-color: ${c.background};`;

  return `
    @page { size: A4 ${orientation}; margin: 14mm; }
    * { box-sizing: border-box; }
    :root { --surface: ${c.surface}; --card: ${c.surface}; --text: ${c.textPrimary}; }
    ${EXECUTIVE_BRIEF_EXPORT_CSS}
    body {
      margin: 0;
      font-family: ${ctx.theme.typography.fontFamily};
      font-size: ${ctx.theme.typography.baseSizePx}px;
      color: ${c.textPrimary};
      ${bgCss}
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .wrap { max-width: 1280px; margin: 0 auto; padding: 24px; }
    .cover {
      position: relative;
      border-radius: ${ctx.theme.radius.card};
      overflow: hidden;
      border: 1px solid ${c.border};
      background: ${c.surface};
      margin-bottom: 20px;
      box-shadow: ${ctx.theme.shadow};
    }
    .cover-img { width: 100%; height: ${ctx.designConfig.coverHeightPx || 160}px; object-fit: cover; display: block; opacity: ${ctx.designConfig.coverOpacity ?? 0.92}; }
    .cover-body { padding: 20px 24px; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .cover-title { margin: 0; font-family: ${ctx.theme.typography.headingFont}; font-size: 24px; font-weight: 800; color: ${c.textPrimary}; }
    .cover-sub { margin: 4px 0 0; font-size: 13px; color: ${c.textSecondary}; }
    .badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; background: ${c.primary}22; color: ${c.primary}; border: 1px solid ${c.primary}44; }
    .summary { background: ${c.cardBg}; border: 1px solid ${c.border}; border-left: 4px solid ${c.primary}; border-radius: ${ctx.theme.radius.card}; padding: 16px 20px; margin-bottom: 20px; }
    .grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 16px; }
    .card {
      grid-column: span 6;
      background: ${c.cardBg};
      border: 1px solid ${c.border};
      border-radius: ${ctx.theme.radius.card};
      padding: 16px;
      box-shadow: ${ctx.theme.shadow};
      page-break-inside: avoid;
    }
    .card.kpi { grid-column: span 3; border-top: 3px solid ${c.primary}; }
    .card-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
    .card-title { margin: 0; font-size: 14px; font-weight: 700; color: ${c.textPrimary}; }
    .kpi-val { font-size: 28px; font-weight: 800; color: ${c.primary}; margin: 6px 0; font-variant-numeric: tabular-nums; }
    .chart-box { width: 100%; height: 280px; }
    .row-note { margin-top: 8px; font-size: 11px; color: ${c.textSecondary}; font-style: italic; }
    .insight { margin-top: 10px; font-size: 12px; color: ${c.textSecondary}; border-top: 1px solid ${c.border}; padding-top: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid ${c.border}; }
    th { color: ${c.textSecondary}; font-weight: 700; }
    .footer { margin-top: 28px; padding-top: 12px; border-top: 1px solid ${c.border}; display: flex; justify-content: space-between; font-size: 11px; color: ${c.textSecondary}; }
    @media (max-width: 960px) { .card, .card.kpi { grid-column: span 12; } }
    @media print { .no-print { display: none !important; } body { background-image: none !important; } }
  `;
}

function buildHtmlDocument(
  ctx: ResolvedExportContext,
  opts: {
    inlineCss: string;
    cssHref?: string;
    echartsInline?: string;
    echartsSrc?: string;
    coverUrl: string | null;
    printMode?: boolean;
  }
): string {
  const payload = JSON.stringify({
    palette: ctx.theme.chartPalette,
    textColor: ctx.theme.colors.textPrimary,
    subTextColor: ctx.theme.colors.textSecondary,
    borderColor: ctx.theme.colors.border,
    printMode: Boolean(opts.printMode),
    cards: ctx.cards.map((c) => ({
      id: c.id,
      title: c.title,
      chartType: c.chartType,
      xField: c.xField,
      yFields: c.yFields,
      columns: c.columns,
      rows: c.rows.slice(0, HTML_CHART_ROWS)
    }))
  }).replace(/<\//g, '<\\/');

  const totalLabel = (card: ResolvedExportContext['cards'][number]): string =>
    card.totalRows === null ? `more than ${card.rows.length.toLocaleString()}` : card.totalRows.toLocaleString();
  const rowNote = (card: ResolvedExportContext['cards'][number], shown: number): string =>
    card.truncated || card.rows.length > shown
      ? `<div class="row-note" role="note">Showing ${Math.min(shown, card.rows.length).toLocaleString()} of ${totalLabel(card)} rows. Export to Excel for the full data.</div>`
      : '';

  const cardsHtml = ctx.cards
    .map((card) => {
      if (card.error) {
        return `<article class="card">
          <div class="card-head">${card.iconSvg}<h3 class="card-title">${escapeHtml(card.title)}</h3></div>
          <div class="row-note" role="alert">This visual could not be computed at export time: ${escapeHtml(card.error.slice(0, 300))}</div>
        </article>`;
      }
      const isKpi = card.chartType === 'kpi' || (card.rows.length === 1 && card.columns.length <= 2);
      if (isKpi) {
        const firstVal = card.rows[0] ? Object.values(card.rows[0])[card.columns.length > 1 ? 1 : 0] : '—';
        const formatted = typeof firstVal === 'number' ? firstVal.toLocaleString() : String(firstVal ?? '—');
        return `<article class="card kpi">
          <div class="card-head">${card.iconSvg}<h3 class="card-title">${escapeHtml(card.title)}</h3></div>
          <div class="kpi-val">${escapeHtml(formatted)}</div>
          ${card.aiInsight ? `<div class="insight">${escapeHtml(card.aiInsight)}</div>` : ''}
        </article>`;
      }
      if (card.chartType === 'table') {
        const head = card.columns.map((c) => `<th>${escapeHtml(c.name)}</th>`).join('');
        const body = card.rows
          .slice(0, HTML_TABLE_ROWS)
          .map((r) => `<tr>${card.columns.map((c) => `<td>${escapeHtml(r[c.name] ?? '')}</td>`).join('')}</tr>`)
          .join('');
        return `<article class="card">
          <div class="card-head">${card.iconSvg}<h3 class="card-title">${escapeHtml(card.title)}</h3></div>
          <div style="overflow-x:auto;"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
          ${rowNote(card, HTML_TABLE_ROWS)}
          ${card.aiInsight ? `<div class="insight">${escapeHtml(card.aiInsight)}</div>` : ''}
        </article>`;
      }
      return `<article class="card">
        <div class="card-head">${card.iconSvg}<h3 class="card-title">${escapeHtml(card.title)}</h3></div>
        <div id="chart_${escapeHtml(card.id)}" class="chart-box" role="img" aria-label="${escapeHtml(card.title)}"></div>
        ${rowNote(card, HTML_CHART_ROWS)}
        ${card.aiInsight ? `<div class="insight">${escapeHtml(card.aiInsight)}</div>` : ''}
      </article>`;
    })
    .join('\n');

  const coverHtml =
    ctx.designConfig.showCoverHeader !== false
      ? `<header class="cover">
          ${ctx.designConfig.showDecorativeImagery !== false && opts.coverUrl ? `<img class="cover-img" src="${opts.coverUrl}" alt="${escapeHtml(ctx.dashboardName)} cover" />` : ''}
          <div class="cover-body">
            <div>
              ${ctx.logoDataUri ? `<img src="${ctx.logoDataUri}" alt="${escapeHtml(ctx.orgName)} logo" style="height:28px;margin-bottom:8px;display:block;" />` : ''}
              <h1 class="cover-title">${escapeHtml(ctx.dashboardName)}</h1>
              ${ctx.description ? `<p class="cover-sub">${escapeHtml(ctx.description)}</p>` : ''}
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <span class="badge">${escapeHtml(ctx.theme.name)}</span>
              <span class="badge">${escapeHtml(ctx.designConfig.reportStyle.toUpperCase())} REPORT</span>
            </div>
          </div>
        </header>`
      : '';

  const styleBlock = opts.cssHref
    ? `<link rel="stylesheet" href="${opts.cssHref}" />`
    : `<style>${opts.inlineCss}</style>`;

  const echartsScript = opts.echartsSrc
    ? `<script src="${opts.echartsSrc}"></script>`
    : `<script>${opts.echartsInline || ''}</script>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(ctx.dashboardName)} — ${escapeHtml(ctx.orgName)}</title>
  ${styleBlock}
  ${briefBundleScriptTag()}
</head>
<body>
  <main class="wrap">
    ${coverHtml}
    ${briefMountHtml(ctx.dashboard, renderExecutiveBriefExportHtml(ctx.dashboard), { dark: ctx.theme.mode === 'dark' }) || (ctx.executiveSummary ? `<section class="summary"><strong>Executive Summary</strong><p style="margin:6px 0 0;line-height:1.55;">${escapeHtml(ctx.executiveSummary)}</p></section>` : '')}
    <section class="grid">${cardsHtml}</section>
    <footer class="footer">
      <span>${escapeHtml(ctx.footerText)}</span>
      <span>Exported ${new Date().toISOString().slice(0, 10)} · 100% Self-Contained Offline Report</span>
    </footer>
  </main>
  ${echartsScript}
  <script>
    (function(){
      var DATA = ${payload};
      if (!window.echarts) return;
      DATA.cards.forEach(function(card){
        var el = document.getElementById('chart_' + card.id);
        if (!el || !card.rows.length) return;
        var chart = window.echarts.init(el);
        var xVals = card.rows.map(function(r){ return String(r[card.xField] ?? ''); });
        var opt = {
          color: DATA.palette,
          tooltip: { trigger: (card.chartType === 'pie' || card.chartType === 'donut') ? 'item' : 'axis' },
          legend: { bottom: 0, textStyle: { color: DATA.subTextColor } }
        };
        if (card.chartType === 'pie' || card.chartType === 'donut') {
          var yf = card.yFields[0] || (card.columns[1] && card.columns[1].name);
          opt.series = [{ type: 'pie', radius: card.chartType === 'donut' ? ['44%','70%'] : '68%', data: card.rows.map(function(r){ return { name: String(r[card.xField] ?? ''), value: Number(r[yf] ?? 0) }; }) }];
        } else if (card.chartType === 'heatmap') {
          var yCat = card.seriesField || (card.columns[1] && card.columns[1].name) || card.xField;
          var xs = [];
          var ys = [];
          var seenX = {};
          var seenY = {};
          card.rows.forEach(function(r){
            var xv = String(r[card.xField] ?? '');
            var yv = String(r[yCat] ?? '');
            if (!seenX[xv]) { seenX[xv] = true; xs.push(xv); }
            if (!seenY[yv]) { seenY[yv] = true; ys.push(yv); }
          });
          var pts = card.rows.map(function(r){
            return [xs.indexOf(String(r[card.xField] ?? '')), ys.indexOf(String(r[yCat] ?? '')), Number(r[card.yFields[0] ?? ''] ?? 0)];
          });
          var maxV = Math.max.apply(Math, pts.map(function(p){ return p[2]; }).concat([1]));
          var minV = Math.min.apply(Math, pts.map(function(p){ return p[2]; }).concat([0]));
          var stops = minV < 0 ? ['#2166ac','#67a9cf','#f7f7f7','#ef8a62','#b2182b'] : ['#e5f5f9','#99d8c9','#2ca25f','#00441b'];
          opt.grid = { left: 100, right: 30, top: 20, bottom: 62 };
          opt.xAxis = { type: 'category', data: xs, axisLabel: { color: DATA.subTextColor, fontSize: 10 } };
          opt.yAxis = { type: 'category', data: ys, axisLabel: { color: DATA.subTextColor, fontSize: 10 }, inverse: true };
          opt.visualMap = { min: minV, max: maxV, calculable: true, orient: 'horizontal', left: 'center', bottom: 10, textStyle: { color: DATA.subTextColor, fontSize: 10 }, inRange: { color: stops }, seriesIndex: 0 };
          opt.series = [{ type: 'heatmap', data: pts, label: { show: true, fontSize: 9, color: '#ffffff' }, itemStyle: { borderWidth: 1, borderColor: '#ffffff' } }];
        } else if (card.chartType === 'bubble') {
          var xNum = card.xField || (card.columns[0] && card.columns[0].name);
          var yNum = card.yFields[0] || (card.columns[1] && card.columns[1].name);
          var pts = card.rows.map(function(r){
            return [Number(r[xNum] ?? 0), Number(r[yNum] ?? 0), Number(r[card.sizeField ?? ''] ?? 10), String(r[card.xField] ?? '')];
          });
          opt.grid = { left: 60, right: 20, top: 20, bottom: 40 };
          opt.xAxis = { type: 'value', name: xNum, axisLabel: { color: DATA.subTextColor } };
          opt.yAxis = { type: 'value', name: yNum, axisLabel: { color: DATA.subTextColor } };
          opt.series = [{ type: 'scatter', symbolSize: (function(d){ return Math.max(10, Math.min(40, Math.sqrt(Math.abs(d[2] ?? 10)) * 2)); }), itemStyle: { opacity: 0.85 }, data: pts.map(function(p){ return { value: p, name: p[3] }; }) }];
        } else {
          opt.grid = { left: 54, right: 20, top: 20, bottom: 48 };
          opt.xAxis = { type: 'category', data: xVals, axisLabel: { color: DATA.subTextColor } };
          opt.yAxis = { type: 'value', axisLabel: { color: DATA.subTextColor }, splitLine: { lineStyle: { color: DATA.borderColor } } };
          var sType = (card.chartType === 'line' || card.chartType === 'area') ? 'line' : 'bar';
          opt.series = card.yFields.map(function(yf){ return { name: yf, type: sType, smooth: sType === 'line', areaStyle: card.chartType === 'area' ? { opacity: 0.2 } : undefined, data: card.rows.map(function(r){ return Number(r[yf] ?? 0); }) }; });
        }
        chart.setOption(opt);
        window.addEventListener('resize', function(){ chart.resize(); });
      });
      if (DATA.printMode) setTimeout(function(){ window.print(); }, 450);
    })();
    ${EXECUTIVE_BRIEF_EXPORT_JS}
  </script>
</body>
</html>`;
}

export async function exportThemedOfflineHtml(
  dashboardId: string,
  options: { printMode?: boolean; orientation?: 'portrait' | 'landscape' } = {}
): Promise<{ filename: string; html: string; sizeBytes: number; sizeWarning?: string }> {
  const ctx = await resolveExportContext(dashboardId);
  const css = buildThemeCss(ctx, ctx.patternDataUri, options.orientation || 'landscape');
  const html = buildHtmlDocument(ctx, {
    inlineCss: css,
    echartsInline: loadLocalEchartsJs(),
    coverUrl: ctx.coverDataUri,
    printMode: options.printMode
  });
  const sizeBytes = Buffer.byteLength(html, 'utf-8');
  return {
    filename: `${safeSlug(ctx.dashboardName)}_${options.printMode ? 'print_pdf' : 'offline'}.html`,
    html,
    sizeBytes,
    sizeWarning: sizeBytes > 8 * 1024 * 1024 ? 'Single-file HTML exceeds 8 MB; consider the Offline ZIP package.' : undefined
  };
}

// ----------------------------------------------------------------------------
// Zero-Dependency Standard PKZIP Builder for Multi-File Offline HTML Package
// ----------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function createStoredZip(entries: { name: string; data: Buffer }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf-8');
    const data = entry.data;
    const crc = crc32(data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // store (no compression)
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export async function exportOfflineHtmlZipPackage(
  dashboardId: string
): Promise<{ filename: string; buffer: Buffer; files: string[] }> {
  const ctx = await resolveExportContext(dashboardId);
  const entries: { name: string; data: Buffer }[] = [];

  let coverRel: string | null = null;
  if (ctx.designConfig.coverAssetId) {
    const loaded = readVisualAssetBuffer(ctx.designConfig.coverAssetId, ctx.workspaceId);
    if (loaded) {
      coverRel = `./assets/images/${loaded.asset.filename}`;
      entries.push({ name: `wondertech-report/assets/images/${loaded.asset.filename}`, data: loaded.buffer });
    }
  }

  let patternRel: string | null = null;
  if (ctx.designConfig.backgroundAssetId) {
    const loaded = readVisualAssetBuffer(ctx.designConfig.backgroundAssetId, ctx.workspaceId);
    if (loaded) {
      patternRel = `../assets/images/${loaded.asset.filename}`;
      entries.push({ name: `wondertech-report/assets/images/${loaded.asset.filename}`, data: loaded.buffer });
    }
  }

  const css = buildThemeCss(ctx, patternRel, 'landscape');
  const html = buildHtmlDocument(ctx, {
    inlineCss: '',
    cssHref: './css/report.css',
    echartsSrc: './js/echarts.min.js',
    coverUrl: coverRel,
    printMode: false
  });

  entries.push({ name: 'wondertech-report/index.html', data: Buffer.from(html, 'utf-8') });
  entries.push({ name: 'wondertech-report/css/report.css', data: Buffer.from(css, 'utf-8') });
  entries.push({ name: 'wondertech-report/js/echarts.min.js', data: Buffer.from(loadLocalEchartsJs(), 'utf-8') });
  entries.push({
    name: 'wondertech-report/README.txt',
    data: Buffer.from(
      `WonderTech BI Offline Report Package\nDashboard: ${ctx.dashboardName}\nTheme: ${ctx.theme.name}\nOpen wondertech-report/index.html in any modern browser without internet access.\n`,
      'utf-8'
    )
  });

  return {
    filename: `${safeSlug(ctx.dashboardName)}_offline_package.zip`,
    buffer: createStoredZip(entries),
    files: entries.map((e) => e.name)
  };
}

// ----------------------------------------------------------------------------
// Styled Multi-Sheet Excel Workbook (exceljs: real styles, number/date formats, logo image)
// Native Excel charts are not written: exceljs has no chart support. Every visual's full data is exported instead.
// ----------------------------------------------------------------------------

const DATE_TYPE_RE = /^(DATE|TIMESTAMP(_S|_MS|_NS)?|TIMESTAMP WITH TIME ZONE|TIMESTAMPTZ|DATETIME)$/i;
const DECIMAL_TYPE_RE = /^(DECIMAL|NUMERIC|DOUBLE|FLOAT|REAL|FLOAT4|FLOAT8)/i;

/** '2024-03-05', '2024-03-05 10:20:30[.123][+00]' or ISO -> a Date in UTC (exceljs converts Dates to serials in UTC). */
function toUtcDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?/.exec(value);
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), Number(`0.${m[7] ?? '0'}`) * 1000);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/** Theme color -> ARGB for Excel. Only #rgb / #rrggbb are convertible; anything else uses the fallback. */
function toArgb(color: string | undefined, fallback: string): string {
  const hex = (c: string | undefined) => {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((c || '').trim());
    if (!m) return null;
    const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
    return `FF${h.toUpperCase()}`;
  };
  return hex(color) ?? hex(fallback) ?? 'FF1F2937';
}

/** Black or white text, whichever reads better on the given ARGB fill. */
function contrastText(argb: string): string {
  const r = parseInt(argb.slice(2, 4), 16), g = parseInt(argb.slice(4, 6), 16), b = parseInt(argb.slice(6, 8), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? 'FF111827' : 'FFFFFFFF';
}

/** Excel cell value that never loses data: numbers stay numbers, lists/objects become JSON text. */
function toCellValue(v: unknown): ExcelJS.CellValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return v.toString();
  return JSON.stringify(v);
}

/** Excel sheet names: max 31 chars, no \ / ? * [ ] :, no leading/trailing apostrophe, unique case-insensitively. */
function uniqueSheetName(raw: string, fallback: string, used: Set<string>): string {
  const base = raw.replace(/[\\/?*[\]:]/g, '').replace(/^'+|'+$/g, '').trim().slice(0, 28) || fallback;
  let name = base;
  let suffix = 2;
  while (used.has(name.toLowerCase()) || name.toLowerCase() === 'history') name = `${base.slice(0, 25)}_${suffix++}`;
  used.add(name.toLowerCase());
  return name;
}

export async function exportVisualStyledExcel(
  dashboardId: string
): Promise<{ filename: string; buffer: Buffer; sheetNames: string[] }> {
  const ctx = await resolveExportContext(dashboardId, EXCEL_MAX_ROWS);
  const fallback = BUILT_IN_THEMES[0].colors;
  const primary = toArgb(ctx.theme.colors.primary, fallback.primary);
  const onPrimary = contrastText(primary);
  const borderColor = toArgb(ctx.theme.colors.border, '#D1D5DB');
  const zebra = 'FFF5F7FA';
  const thin = { style: 'thin' as const, color: { argb: borderColor } };
  const cellBorder = { top: thin, left: thin, bottom: thin, right: thin };
  const headerFill: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: primary } };

  const wb = new ExcelJS.Workbook();
  wb.creator = ctx.orgName;
  wb.title = ctx.dashboardName;
  wb.subject = `Theme: ${ctx.theme.name} | Style: ${ctx.designConfig.reportStyle}`;
  wb.created = new Date();

  // Sheet 1: Executive Summary
  const sum = wb.addWorksheet('Executive Summary', { views: [{ showGridLines: false }] });
  sum.columns = [{ width: 38 }, { width: 16 }, { width: 14 }, { width: 14 }, { width: 30 }, { width: 22 }];

  const logoAssetId = ctx.designConfig.organizationBranding?.logoAssetId;
  const logo = logoAssetId ? readVisualAssetBuffer(logoAssetId, ctx.workspaceId) : null;
  const logoExt = logo?.asset.mimeType === 'image/png' ? 'png' : logo?.asset.mimeType === 'image/jpeg' ? 'jpeg' : logo?.asset.mimeType === 'image/gif' ? 'gif' : null;
  if (logo && logoExt) {
    // Excel cannot embed SVG; raster logos (PNG/JPEG/GIF) are placed top-right of the title band.
    const imageId = wb.addImage({ buffer: logo.buffer as unknown as ExcelJS.Buffer, extension: logoExt });
    const h = 40;
    const w = logo.asset.width && logo.asset.height ? Math.min(160, Math.round((logo.asset.width / logo.asset.height) * h)) : 120;
    sum.addImage(imageId, { tl: { col: 5, row: 0.1 }, ext: { width: w, height: h }, editAs: 'oneCell' });
  }

  sum.mergeCells('A1:E1');
  const title = sum.getCell('A1');
  title.value = ctx.dashboardName;
  title.font = { bold: true, size: 18, color: { argb: onPrimary } };
  title.alignment = { vertical: 'middle' };
  for (let c = 1; c <= 6; c++) sum.getRow(1).getCell(c).fill = headerFill;
  sum.getRow(1).height = 36;
  sum.mergeCells('A2:F2');
  sum.getCell('A2').value = 'WonderTech BI — Executive Visual Report';
  sum.getCell('A2').font = { italic: true, color: { argb: 'FF6B7280' } };

  const meta: [string, string | Date][] = [
    ['Organization', ctx.orgName],
    ['Theme', ctx.theme.name],
    ['Report Style', ctx.designConfig.reportStyle],
    ['Exported At', new Date()]
  ];
  let r = 4;
  for (const [k, v] of meta) {
    sum.getCell(`A${r}`).value = k;
    sum.getCell(`A${r}`).font = { bold: true };
    sum.getCell(`B${r}`).value = v;
    if (v instanceof Date) sum.getCell(`B${r}`).numFmt = 'yyyy-mm-dd hh:mm "UTC"';
    r++;
  }
  if (ctx.executiveSummary) {
    r++;
    sum.mergeCells(`A${r}:F${r}`);
    const cell = sum.getCell(`A${r}`);
    cell.value = ctx.executiveSummary;
    cell.alignment = { wrapText: true, vertical: 'top' };
    sum.getRow(r).height = Math.min(200, 18 * Math.ceil(ctx.executiveSummary.length / 110));
    r++;
  }
  r++;

  const headerRowNo = r;
  const headers = ['Visual / KPI Title', 'Chart Type', 'Row Count', 'Rows Exported', 'Complete', 'Primary Value'];
  const hr = sum.getRow(headerRowNo);
  headers.forEach((h, i) => {
    const c = hr.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: onPrimary } };
    c.fill = headerFill;
    c.border = cellBorder;
    c.alignment = { vertical: 'middle' };
  });
  hr.height = 22;

  ctx.cards.forEach((card, idx) => {
    const firstRow = card.rows[0];
    let primaryVal: string | number = '';
    if (firstRow) {
      const candidate = Object.values(firstRow)[card.columns.length > 1 ? 1 : 0];
      primaryVal = typeof candidate === 'number' ? candidate : String(candidate ?? '');
    }
    const status = card.error ? `ERROR: ${card.error.slice(0, 200)}` : card.truncated ? `NO - capped at ${EXCEL_MAX_ROWS.toLocaleString()} rows` : 'Yes';
    const row = sum.getRow(headerRowNo + 1 + idx);
    row.values = [card.title, card.chartType, card.totalRows ?? 'unknown', card.rows.length, status, primaryVal];
    for (let c = 1; c <= 6; c++) {
      const cell = row.getCell(c);
      cell.border = cellBorder;
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
    }
    row.getCell(3).numFmt = '#,##0';
    row.getCell(4).numFmt = '#,##0';
    if (typeof primaryVal === 'number') row.getCell(6).numFmt = Number.isInteger(primaryVal) ? '#,##0' : '#,##0.00';
    const statusFill = card.error ? 'FFFDE2E2' : card.truncated ? 'FFFEF3C7' : 'FFDCFCE7';
    const statusText = card.error ? 'FF991B1B' : card.truncated ? 'FF92400E' : 'FF166534';
    row.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusFill } };
    row.getCell(5).font = { bold: true, color: { argb: statusText } };
  });
  sum.views = [{ state: 'frozen', ySplit: headerRowNo, showGridLines: false }];

  const footRow = headerRowNo + ctx.cards.length + 2;
  sum.mergeCells(`A${footRow}:F${footRow}`);
  sum.getCell(`A${footRow}`).value = ctx.footerText;
  sum.getCell(`A${footRow}`).font = { size: 9, color: { argb: 'FF6B7280' } };

  // One data sheet per visual: full rows, typed cells, styled frozen + filterable header.
  const usedNames = new Set<string>(['executive summary']);
  ctx.cards.forEach((card, i) => {
    const ws = wb.addWorksheet(uniqueSheetName(card.title, `Visual_${i + 1}`, usedNames));
    if (card.error) {
      ws.getCell('A1').value = `This visual could not be computed at export time: ${card.error.slice(0, 500)}`;
      ws.getCell('A1').font = { bold: true, color: { argb: 'FF991B1B' } };
      ws.getColumn(1).width = 100;
      return;
    }
    const cols = card.columns.length > 0 ? card.columns : Object.keys(card.rows[0] ?? {}).map((name) => ({ name, type: 'VARCHAR' }));
    const kinds = cols.map((c) => {
      const t = c.type.trim();
      return DATE_TYPE_RE.test(t) ? (/^DATE$/i.test(t) ? 'date' : 'datetime') : DECIMAL_TYPE_RE.test(t) ? 'decimal' : 'other';
    });
    const header = ws.getRow(1);
    cols.forEach((c, ci) => {
      const cell = header.getCell(ci + 1);
      cell.value = c.name;
      cell.font = { bold: true, color: { argb: onPrimary } };
      cell.fill = headerFill;
      cell.border = cellBorder;
    });
    if (card.truncated) {
      header.getCell(1).note = `Showing ${card.rows.length.toLocaleString()} of ${card.totalRows === null ? 'more' : card.totalRows.toLocaleString()} rows (export limit VISUAL_EXCEL_MAX_ROWS).`;
    }
    const widths = cols.map((c) => Math.max(10, c.name.length + 2));
    card.rows.forEach((src, ri) => {
      const values = cols.map((c, ci) => {
        const v = src[c.name];
        if ((kinds[ci] === 'date' || kinds[ci] === 'datetime') && v !== null && v !== undefined) {
          const d = toUtcDate(v);
          if (d) return d;
        }
        const out = toCellValue(v);
        if (ri < 200 && out !== null) widths[ci] = Math.max(widths[ci], Math.min(50, String(out).length + 2));
        return out;
      });
      ws.addRow(values);
    });
    cols.forEach((_, ci) => {
      const col = ws.getColumn(ci + 1);
      col.width = kinds[ci] === 'datetime' ? 20 : kinds[ci] === 'date' ? 12 : widths[ci];
      if (kinds[ci] === 'date') col.numFmt = 'yyyy-mm-dd';
      else if (kinds[ci] === 'datetime') col.numFmt = 'yyyy-mm-dd hh:mm:ss';
      else if (kinds[ci] === 'decimal') col.numFmt = '#,##0.00';
    });
    // Column numFmt also applies to the header cell: give headers the text format so no reader treats them as dates.
    cols.forEach((_, ci) => { header.getCell(ci + 1).numFmt = '@'; });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    if (cols.length > 0) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, card.rows.length + 1), column: cols.length } };
  });

  // Dedicated styled Decision Playbook & Deep Findings sheet when structured Executive Brief exists
  const brief = resolveExportBrief(ctx.dashboard);
  if (brief && (brief.findings.length > 0 || brief.actions.length > 0)) {
    const bp = wb.addWorksheet('Decision Playbook');
    let br = 1;
    bp.mergeCells(`A${br}:G${br}`);
    bp.getCell(`A${br}`).value = `Executive Intelligence Brief — ${brief.headline}`;
    bp.getCell(`A${br}`).font = { size: 14, bold: true, color: { argb: primary } };
    br += 2;
    if (brief.verdict) {
      bp.mergeCells(`A${br}:G${br}`);
      bp.getCell(`A${br}`).value = brief.verdict;
      bp.getCell(`A${br}`).alignment = { wrapText: true, vertical: 'top' };
      bp.getRow(br).height = Math.min(120, 18 * Math.ceil(brief.verdict.length / 110));
      br += 2;
    }
    if (brief.findings.length > 0) {
      bp.getCell(`A${br}`).value = 'DEEP FINDINGS';
      bp.getCell(`A${br}`).font = { bold: true, color: { argb: primary } };
      br++;
      const fh = bp.getRow(br);
      ['Pillar', 'Finding Title', 'Detailed Analytical Evidence'].forEach((h, i) => {
        const cell = fh.getCell(i + 1);
        cell.value = h;
        cell.font = { bold: true, color: { argb: onPrimary } };
        cell.fill = headerFill;
        cell.border = cellBorder;
      });
      br++;
      for (const f of brief.findings) {
        const row = bp.getRow(br++);
        row.values = [f.pillar || 'drivers', f.title || '', f.text || ''];
        for (let ci = 1; ci <= 3; ci++) {
          row.getCell(ci).border = cellBorder;
          row.getCell(ci).alignment = { wrapText: true, vertical: 'top' };
        }
      }
      br++;
    }
    if (brief.actions.length > 0) {
      bp.getCell(`A${br}`).value = 'PRIORITISED DECISION PLAYBOOK';
      bp.getCell(`A${br}`).font = { bold: true, color: { argb: primary } };
      br++;
      const ah = bp.getRow(br);
      ['Priority', 'Owner', 'Action Title', 'Target Scope', 'Concrete Action & Steps', 'Data Evidence', 'Expected Impact / KPI'].forEach((h, i) => {
        const cell = ah.getCell(i + 1);
        cell.value = h;
        cell.font = { bold: true, color: { argb: onPrimary } };
        cell.fill = headerFill;
        cell.border = cellBorder;
      });
      br++;
      for (const a of brief.actions) {
        const stepsTxt = (a.steps || []).length ? `\nSteps:\n${a.steps!.map((s, si) => `${si + 1}. ${s}`).join('\n')}` : '';
        const row = bp.getRow(br++);
        row.values = [
          a.priority,
          a.owner || '',
          a.title,
          a.scope || '',
          `${a.action}${stepsTxt}`,
          a.rationale || '',
          [a.expectedImpact, a.kpi ? `KPI: ${a.kpi}` : ''].filter(Boolean).join(' | ')
        ];
        for (let ci = 1; ci <= 7; ci++) {
          row.getCell(ci).border = cellBorder;
          row.getCell(ci).alignment = { wrapText: true, vertical: 'top' };
        }
      }
    }
    [16, 22, 28, 26, 44, 38, 34].forEach((w, idx) => { bp.getColumn(idx + 1).width = w; });
  }

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  return {
    filename: `${safeSlug(ctx.dashboardName)}_executive.xlsx`,
    buffer: buf,
    sheetNames: wb.worksheets.map((w) => w.name)
  };
}
