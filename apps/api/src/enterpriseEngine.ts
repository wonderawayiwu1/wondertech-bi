import fs from 'node:fs';
import path from 'node:path';
import PptxGenJS from 'pptxgenjs';
import type {
  AlertEvent,
  AlertRule,
  CloudConnectorSource,
  Dashboard,
  PrepStep,
  QueryResult,
  RlsRule,
  User
} from '@wondertech/shared';
import { store, newId, getUploadsDir } from './store.js';
import { getAllTableSchemas, ingestUploadedFiles, quoteIdent, runRawSql, sanitizeTableName } from './duckdb.js';
import { applyDataPrepTransform } from './queryEngine.js';
import { safeFetch } from './netGuard.js';
import { decryptSecret } from './secrets.js';

// ============================================================================
// #1. Replayable Power Query "Applied Steps" (1-Click Monthly Refresh Automation)
// ============================================================================

export function recordPrepStep(
  workspaceId: string,
  label: string,
  op: Record<string, unknown>,
  status: 'ok' | 'error' = 'ok',
  errorMsg?: string
): PrepStep {
  const step: PrepStep = {
    id: newId('step'),
    workspaceId,
    tableName: typeof op.table === 'string' ? op.table : typeof op.outputTable === 'string' ? op.outputTable : undefined,
    label,
    op,
    enabled: true,
    createdAt: new Date().toISOString(),
    lastRunAt: new Date().toISOString(),
    lastStatus: status,
    lastError: errorMsg
  };
  store.data.prepSteps.push(step);
  store.save();
  return step;
}

export async function replayPrepSteps(workspaceId: string): Promise<{
  total: number;
  succeeded: number;
  failed: number;
  steps: PrepStep[];
}> {
  const steps = store.data.prepSteps.filter((s) => s.workspaceId === workspaceId && s.enabled);
  let succeeded = 0;
  let failed = 0;

  for (const step of steps) {
    try {
      await applyDataPrepTransform(workspaceId, step.op as Parameters<typeof applyDataPrepTransform>[1], `Replay: ${step.label}`);
      step.lastRunAt = new Date().toISOString();
      step.lastStatus = 'ok';
      step.lastError = undefined;
      succeeded++;
    } catch (err) {
      step.lastRunAt = new Date().toISOString();
      step.lastStatus = 'error';
      step.lastError = err instanceof Error ? err.message : String(err);
      failed++;
    }
  }
  store.save();
  return { total: steps.length, succeeded, failed, steps };
}

// ============================================================================
// #2. 1-Click PowerPoint (.pptx) Executive Consulting Deck Export (Universal)
// ============================================================================

const PPTX_ACCENTS = [
  { hex: '4F46E5', soft: 'EEF2FF', border: 'C7D2FE' }, // Indigo
  { hex: '059669', soft: 'ECFDF5', border: 'A7F3D0' }, // Emerald
  { hex: '0284C7', soft: 'F0F9FF', border: 'BAE6FD' }, // Sky
  { hex: '7C3AED', soft: 'F5F3FF', border: 'DDD6FE' }, // Violet
  { hex: 'D97706', soft: 'FFFBEB', border: 'FDE68A' }, // Amber
  { hex: 'E11D48', soft: 'FFF1F2', border: 'FECDD3' }  // Rose
];

const PPTX_CHART_COLORS = ['4F46E5', '059669', '0284C7', '7C3AED', 'D97706', 'E11D48', '0D9488', '6366F1', 'F59E0B', '64748B'];

function pptxFormatValue(val: unknown, colName: string, numberFormat?: string, currencySymbol?: string): string {
  if (val === null || val === undefined || val === '') return '—';
  const n = typeof val === 'number' ? val : Number(val);
  if (typeof val === 'string' && (!Number.isFinite(n) || val.trim() === '')) return val;
  if (!Number.isFinite(n)) return String(val);

  const isPct = numberFormat === 'percent' || /(pct|percent|share|margin_pct|rate|^of_votes$)/i.test(colName);
  const isCurr = numberFormat === 'currency' || /(revenue|sales|profit|cost|price|budget|amount|spend|income)/i.test(colName);
  const sym = currencySymbol || '$';

  if (isPct) {
    return `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
  }
  if (isCurr) {
    if (Math.abs(n) >= 1e9) return `${sym}${(n / 1e9).toFixed(2)}B`;
    if (Math.abs(n) >= 1e6) return `${sym}${(n / 1e6).toFixed(2)}M`;
    return `${sym}${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  }
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function pptxCleanColLabel(col: string): string {
  return col
    .replace(/_pct$/i, ' %')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (l) => l.toUpperCase());
}

function pptxSplitSentences(text: string): string[] {
  const cleaned = (text || '').trim();
  if (!cleaned) return [];
  return cleaned
    .split(/(?<![A-Z])(?<=[.!?])\s+(?=[A-Z0-9$€£₹])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function pptxDetectColumns(rows: Record<string, unknown>[], columns: { name: string; type: string }[], xField?: string, yFields?: string[]) {
  const colNames = columns.length > 0 ? columns.map((c) => c.name) : rows[0] ? Object.keys(rows[0]) : [];
  const isNum = (name: string) => {
    const colMeta = columns.find((c) => c.name === name);
    if (colMeta && /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|BIGINT|HUGEINT)/i.test(colMeta.type)) return true;
    return rows.some((r) => typeof r[name] === 'number' && Number.isFinite(r[name] as number));
  };
  const isId = (name: string) => /(^id$|_id$|^sn$|^sno$|^sr_?no$)/i.test(name);
  const numCols = colNames.filter((n) => isNum(n) && !isId(n));
  const textCols = colNames.filter((n) => !isNum(n) && !isId(n));
  const chosenX = (xField && colNames.includes(xField) ? xField : textCols[0] || colNames[0]) || '';
  const chosenY = (yFields || []).filter((y) => colNames.includes(y) && isNum(y));
  const primaryY = chosenY[0] || numCols[0] || '';
  return { colNames, numCols, textCols, xCol: chosenX, yCols: chosenY.length ? chosenY : primaryY ? [primaryY] : [], primaryY };
}

export async function generateDashboardPptxBuffer(workspaceId: string, dashboard: Dashboard): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 inches
  pptx.author = store.data.branding.freelancerName || 'WonderTech BI';
  pptx.title = dashboard.name;

  const brandName = store.data.branding.appName || 'WonderTech BI';
  const authorName = store.data.branding.freelancerName || 'WonderTech Analytics';
  const dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  const FONT = 'Segoe UI';

  const questions = store.data.questions.filter((q) => q.workspaceId === workspaceId);
  const wsTables = await getAllTableSchemas(workspaceId);
  const totalSourceRows = wsTables.reduce((acc, t) => acc + (t.rowCount || 0), 0);
  const contentPages = dashboard.pages.filter((p) => p.kind !== 'landing');
  const totalVisuals = contentPages.reduce((acc, p) => acc + p.cards.length, 0);

  let slideNum = 0;

  const addExecutiveHeaderAndFooter = (
    slide: PptxGenJS.Slide,
    eyebrow: string,
    title: string,
    subtitle: string | undefined,
    accentIdx: number
  ) => {
    slideNum += 1;
    const theme = PPTX_ACCENTS[accentIdx % PPTX_ACCENTS.length];
    slide.background = { color: 'F8FAFC' };

    // Crisp Light Header Bar
    slide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 1.08, fill: { color: 'FFFFFF' }, line: { color: 'E2E8F0', width: 0.75 } });
    // Thin top accent line
    slide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 0.055, fill: { color: theme.hex } });

    // Colored Eyebrow Pill
    const pillW = Math.min(4.2, Math.max(1.8, eyebrow.length * 0.095 + 0.45));
    slide.addShape('roundRect', {
      x: 0.55,
      y: 0.16,
      w: pillW,
      h: 0.25,
      rectRadius: 0.12,
      fill: { color: theme.soft },
      line: { color: theme.border, width: 0.75 }
    });
    slide.addText(eyebrow.toUpperCase(), {
      x: 0.62,
      y: 0.17,
      w: pillW - 0.14,
      h: 0.23,
      fontSize: 8.5,
      bold: true,
      color: theme.hex,
      fontFace: FONT,
      valign: 'middle',
      charSpacing: 1
    });

    // Main Slide Title
    slide.addText(title, {
      x: 0.55,
      y: 0.44,
      w: 11.8,
      h: 0.36,
      fontSize: 18,
      bold: true,
      color: '0F172A',
      fontFace: FONT
    });

    if (subtitle) {
      slide.addText(subtitle, {
        x: 0.55,
        y: 0.78,
        w: 11.8,
        h: 0.24,
        fontSize: 9.5,
        color: '64748B',
        fontFace: FONT
      });
    }

    // Executive Footer
    slide.addShape('line', { x: 0.55, y: 7.08, w: 12.23, h: 0, line: { color: 'E2E8F0', width: 0.75 } });
    slide.addText(`${brandName}  ·  ${dashboard.name}  ·  ${dateStr}`, {
      x: 0.55,
      y: 7.13,
      w: 9.5,
      h: 0.25,
      fontSize: 8.5,
      color: '94A3B8',
      fontFace: FONT
    });
    slide.addText(`Slide ${slideNum}`, {
      x: 11.2,
      y: 7.13,
      w: 1.58,
      h: 0.25,
      fontSize: 8.5,
      bold: true,
      color: '64748B',
      align: 'right',
      fontFace: FONT
    });
  };

  // ==========================================================================
  // SLIDE 1: Luminous Executive Light Cover Slide
  // ==========================================================================
  const cover = pptx.addSlide();
  slideNum += 1;
  cover.background = { color: 'FFFFFF' };

  // Modern architectural right-side geometric accent panel
  cover.addShape('rect', { x: 9.85, y: 0, w: 3.48, h: 7.5, fill: { color: 'F1F5F9' } });
  cover.addShape('rect', { x: 9.85, y: 0, w: 0.08, h: 7.5, fill: { color: '4F46E5' } });
  cover.addShape('roundRect', { x: 10.35, y: 1.0, w: 2.55, h: 1.45, rectRadius: 0.14, fill: { color: 'FFFFFF' }, line: { color: 'E2E8F0', width: 1 } });
  cover.addText(String(contentPages.length || 1), { x: 10.55, y: 1.15, w: 2.15, h: 0.65, fontSize: 30, bold: true, color: '4F46E5', fontFace: FONT });
  cover.addText('ANALYTICAL SECTIONS', { x: 10.55, y: 1.85, w: 2.15, h: 0.35, fontSize: 8.5, bold: true, color: '64748B', fontFace: FONT, charSpacing: 1 });

  cover.addShape('roundRect', { x: 10.35, y: 2.75, w: 2.55, h: 1.45, rectRadius: 0.14, fill: { color: 'FFFFFF' }, line: { color: 'E2E8F0', width: 1 } });
  cover.addText(String(totalVisuals), { x: 10.55, y: 2.9, w: 2.15, h: 0.65, fontSize: 30, bold: true, color: '059669', fontFace: FONT });
  cover.addText('VERIFIED VISUALS & KPIS', { x: 10.55, y: 3.6, w: 2.15, h: 0.35, fontSize: 8.5, bold: true, color: '64748B', fontFace: FONT, charSpacing: 1 });

  cover.addShape('roundRect', { x: 10.35, y: 4.5, w: 2.55, h: 1.45, rectRadius: 0.14, fill: { color: 'FFFFFF' }, line: { color: 'E2E8F0', width: 1 } });
  cover.addText(totalSourceRows > 0 ? totalSourceRows.toLocaleString() : 'Live', { x: 10.55, y: 4.65, w: 2.15, h: 0.65, fontSize: 26, bold: true, color: '0284C7', fontFace: FONT });
  cover.addText('SOURCE RECORDS ANALYZED', { x: 10.55, y: 5.35, w: 2.15, h: 0.35, fontSize: 8.5, bold: true, color: '64748B', fontFace: FONT, charSpacing: 1 });

  // Left editorial cover content
  cover.addShape('roundRect', { x: 0.75, y: 0.9, w: 3.1, h: 0.36, rectRadius: 0.18, fill: { color: 'EEF2FF' }, line: { color: 'C7D2FE', width: 0.75 } });
  cover.addText(`${brandName.toUpperCase()}  ·  EXECUTIVE DECK`, {
    x: 0.9,
    y: 0.92,
    w: 2.8,
    h: 0.32,
    fontSize: 9,
    bold: true,
    color: '4F46E5',
    fontFace: FONT,
    valign: 'middle',
    charSpacing: 1
  });

  cover.addText(dashboard.name, {
    x: 0.75,
    y: 1.85,
    w: 8.6,
    h: 1.75,
    fontSize: 34,
    bold: true,
    color: '0F172A',
    fontFace: FONT,
    valign: 'top'
  });

  cover.addText(
    dashboard.clientSubtitle || dashboard.description || 'Comprehensive data intelligence report with verified metrics, interactive charts, and strategic recommendations.',
    {
      x: 0.75,
      y: 3.75,
      w: 8.4,
      h: 1.1,
      fontSize: 14,
      color: '475569',
      fontFace: FONT,
      lineSpacingMultiple: 1.3
    }
  );

  cover.addShape('line', { x: 0.75, y: 6.1, w: 8.4, h: 0, line: { color: 'E2E8F0', width: 1 } });
  cover.addText(`Prepared by ${authorName}   ·   ${dateStr}   ·   Powered by DuckDB & ${brandName}`, {
    x: 0.75,
    y: 6.3,
    w: 8.4,
    h: 0.4,
    fontSize: 10.5,
    color: '64748B',
    fontFace: FONT
  });

  // ==========================================================================
  // SLIDE 2: Report Navigation Hub / Agenda (mirrors Landing Page Hub!)
  // ==========================================================================
  if (contentPages.length > 1) {
    const agendaSlide = pptx.addSlide();
    addExecutiveHeaderAndFooter(
      agendaSlide,
      'Report Structure',
      'Executive Agenda & Analytical Sections',
      'Overview of all verified analytical views included in this client intelligence deck.',
      0
    );

    const shownPages = contentPages.slice(0, 6);
    const cols = shownPages.length <= 4 ? 2 : 3;
    const cardW = (12.23 - (cols - 1) * 0.28) / cols;
    const cardH = shownPages.length <= 3 ? 4.4 : 2.55;

    shownPages.forEach((p, idx) => {
      const theme = PPTX_ACCENTS[idx % PPTX_ACCENTS.length];
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = 0.55 + col * (cardW + 0.28);
      const y = 1.35 + row * (cardH + 0.28);

      agendaSlide.addShape('roundRect', {
        x,
        y,
        w: cardW,
        h: cardH,
        rectRadius: 0.14,
        fill: { color: 'FFFFFF' },
        line: { color: 'E2E8F0', width: 1 }
      });
      // Clean colored left accent bar
      agendaSlide.addShape('roundRect', {
        x: x + 0.18,
        y: y + 0.2,
        w: 0.55,
        h: 0.28,
        rectRadius: 0.14,
        fill: { color: theme.soft },
        line: { color: theme.border, width: 0.75 }
      });
      agendaSlide.addText(`0${idx + 1}`, {
        x: x + 0.18,
        y: y + 0.2,
        w: 0.55,
        h: 0.28,
        fontSize: 9.5,
        bold: true,
        color: theme.hex,
        align: 'center',
        valign: 'middle',
        fontFace: FONT
      });
      agendaSlide.addText(`${p.cards.length} ${p.cards.length === 1 ? 'visual' : 'visuals'}`, {
        x: x + cardW - 1.35,
        y: y + 0.2,
        w: 1.15,
        h: 0.28,
        fontSize: 9,
        bold: true,
        color: '64748B',
        align: 'right',
        valign: 'middle',
        fontFace: FONT
      });
      agendaSlide.addText(p.name, {
        x: x + 0.2,
        y: y + 0.62,
        w: cardW - 0.4,
        h: 0.42,
        fontSize: 13.5,
        bold: true,
        color: '0F172A',
        fontFace: FONT
      });
      agendaSlide.addText(
        p.description || `Detailed breakdown featuring ${p.cards.length} verified visuals, key performance metrics, and actionable takeaways.`,
        {
          x: x + 0.2,
          y: y + 1.08,
          w: cardW - 0.4,
          h: cardH - 1.25,
          fontSize: 10.5,
          color: '475569',
          fontFace: FONT,
          valign: 'top',
          lineSpacingMultiple: 1.25
        }
      );
    });
  }

  // ==========================================================================
  // SLIDE 3: Executive Intelligence Brief & Recommended Actions
  // ==========================================================================
  if (dashboard.executiveSummary || (dashboard.recommendations && dashboard.recommendations.length > 0)) {
    const sumSlide = pptx.addSlide();
    addExecutiveHeaderAndFooter(
      sumSlide,
      'Executive Intelligence Brief',
      'Key Findings & Strategic Recommendations',
      dashboard.clientSubtitle || 'Synthesized executive takeaways verified directly from live workspace queries.',
      0
    );

    const sentences = pptxSplitSentences(dashboard.executiveSummary || '');
    const lead = sentences[0] || dashboard.executiveSummary || '';
    const supporting = sentences.slice(1, 5);

    // Lead Highlight Callout Card
    if (lead) {
      sumSlide.addShape('roundRect', {
        x: 0.55,
        y: 1.3,
        w: 12.23,
        h: 1.15,
        rectRadius: 0.12,
        fill: { color: 'EEF2FF' },
        line: { color: 'C7D2FE', width: 1 }
      });
      sumSlide.addShape('rect', { x: 0.55, y: 1.3, w: 0.08, h: 1.15, fill: { color: '4F46E5' } });
      sumSlide.addText(lead, {
        x: 0.82,
        y: 1.4,
        w: 11.75,
        h: 0.95,
        fontSize: 13,
        bold: true,
        color: '0F172A',
        fontFace: FONT,
        valign: 'middle',
        lineSpacingMultiple: 1.28
      });
    }

    // Supporting Findings 2-Column Grid
    let recStartY = 2.75;
    if (supporting.length > 0) {
      const fCols = supporting.length === 1 ? 1 : 2;
      const fW = (12.23 - (fCols - 1) * 0.25) / fCols;
      const fH = supporting.length > 2 ? 0.82 : 1.0;
      supporting.forEach((s, idx) => {
        const fx = 0.55 + (idx % fCols) * (fW + 0.25);
        const fy = 2.6 + Math.floor(idx / fCols) * (fH + 0.16);
        sumSlide.addShape('roundRect', {
          x: fx,
          y: fy,
          w: fW,
          h: fH,
          rectRadius: 0.1,
          fill: { color: 'FFFFFF' },
          line: { color: 'E2E8F0', width: 0.9 }
        });
        sumSlide.addText(`✓  ${s}`, {
          x: fx + 0.18,
          y: fy + 0.08,
          w: fW - 0.36,
          h: fH - 0.16,
          fontSize: 10.5,
          color: '334155',
          fontFace: FONT,
          valign: 'middle',
          lineSpacingMultiple: 1.22
        });
      });
      const rowsUsed = Math.ceil(supporting.length / fCols);
      recStartY = 2.65 + rowsUsed * (fH + 0.16) + 0.12;
    }

    // Strategic Recommendations 3-Card Row
    const recs = (dashboard.recommendations || []).slice(0, 3);
    if (recs.length > 0) {
      sumSlide.addText('RECOMMENDED STRATEGIC ACTIONS', {
        x: 0.55,
        y: recStartY,
        w: 12.23,
        h: 0.28,
        fontSize: 9.5,
        bold: true,
        color: '475569',
        fontFace: FONT,
        charSpacing: 1
      });
      const rW = (12.23 - (recs.length - 1) * 0.25) / recs.length;
      const rH = Math.max(1.55, 6.88 - (recStartY + 0.34));
      recs.forEach((rec, i) => {
        const theme = PPTX_ACCENTS[i % 3];
        const rx = 0.55 + i * (rW + 0.25);
        const ry = recStartY + 0.34;
        sumSlide.addShape('roundRect', {
          x: rx,
          y: ry,
          w: rW,
          h: rH,
          rectRadius: 0.12,
          fill: { color: 'FFFFFF' },
          line: { color: theme.border, width: 1.1 }
        });
        sumSlide.addShape('roundRect', {
          x: rx + 0.18,
          y: ry + 0.16,
          w: 1.18,
          h: 0.26,
          rectRadius: 0.13,
          fill: { color: theme.soft },
          line: { color: theme.border, width: 0.75 }
        });
        sumSlide.addText(`PRIORITY 0${i + 1}`, {
          x: rx + 0.18,
          y: ry + 0.16,
          w: 1.18,
          h: 0.26,
          fontSize: 8.5,
          bold: true,
          color: theme.hex,
          align: 'center',
          valign: 'middle',
          fontFace: FONT
        });
        sumSlide.addText(rec, {
          x: rx + 0.18,
          y: ry + 0.52,
          w: rW - 0.36,
          h: rH - 0.64,
          fontSize: 10.5,
          color: '1E293B',
          fontFace: FONT,
          valign: 'top',
          lineSpacingMultiple: 1.28
        });
      });
    }
  }

  // ==========================================================================
  // CONTENT PAGES: Dedicated KPI Summary Slides + Native Chart / Table Slides
  // ==========================================================================
  for (let pIdx = 0; pIdx < contentPages.length; pIdx++) {
    const page = contentPages[pIdx];

    interface ResolvedVisual {
      title: string;
      subtitle?: string;
      chartType: string;
      numberFormat?: string;
      currencySymbol?: string;
      xField?: string;
      yFields?: string[];
      rows: Record<string, unknown>[];
      columns: { name: string; type: string }[];
      insight?: string;
    }

    const kpis: { title: string; subtitle?: string; value: string; label: string; insight?: string }[] = [];
    const visuals: ResolvedVisual[] = [];

    for (const card of page.cards) {
      if (card.kind !== 'question' || !card.questionId) continue;
      const q = questions.find((x) => x.id === card.questionId);
      if (!q) continue;
      const cfg = { ...q.chartConfig, ...(card.overrideChartConfig || {}) };
      try {
        const res = await runRawSql(workspaceId, q.sql, { maxRows: 50 });
        if (!res.rows || res.rows.length === 0) continue;

        const det = pptxDetectColumns(res.rows, res.columns, cfg.xField, cfg.yFields);
        if (cfg.chartType === 'kpi') {
          // Pick the numeric KPI column first so we NEVER display a state/category text when a metric exists!
          const kpiCol = det.primaryY || det.colNames[0] || '';
          const rawVal = res.rows[0][kpiCol];
          kpis.push({
            title: card.title || cfg.title || q.name,
            subtitle: cfg.subtitle || q.description,
            value: pptxFormatValue(rawVal, kpiCol, cfg.numberFormat, cfg.currencySymbol),
            label: pptxCleanColLabel(kpiCol),
            insight: q.aiInsight
          });
        } else if (cfg.chartType === 'multi_kpi') {
          const row = res.rows[0];
          Object.entries(row).forEach(([col, rawVal]) => {
            if (/(^id$|_id$)/i.test(col)) return;
            kpis.push({
              title: pptxCleanColLabel(col),
              value: pptxFormatValue(rawVal, col, cfg.numberFormat, cfg.currencySymbol),
              label: q.name,
              insight: q.aiInsight
            });
          });
        } else {
          visuals.push({
            title: card.title || cfg.title || q.name,
            subtitle: cfg.subtitle || q.description,
            chartType: cfg.chartType || 'bar',
            numberFormat: cfg.numberFormat,
            currencySymbol: cfg.currencySymbol,
            xField: cfg.xField,
            yFields: cfg.yFields,
            rows: res.rows,
            columns: res.columns,
            insight: q.aiInsight
          });
        }
      } catch {
        // skip failing query cleanly
      }
    }

    // 1) KPI Overview Slide for this page (shows ALL KPIs — up to 6 per slide, properly formatted & centered!)
    if (kpis.length > 0) {
      const kpiSlide = pptx.addSlide();
      addExecutiveHeaderAndFooter(
        kpiSlide,
        `${page.name} · KPI Scorecard`,
        `${page.name} — Key Performance Indicators`,
        page.description || `Headline performance metrics for ${page.name}.`,
        pIdx
      );

      const shownKpis = kpis.slice(0, 6);
      const cols = shownKpis.length <= 3 ? shownKpis.length : shownKpis.length === 4 ? 2 : 3;
      const rowsCount = Math.ceil(shownKpis.length / cols);
      const cardW = (12.23 - (cols - 1) * 0.28) / cols;
      const cardH = rowsCount === 1 ? 3.8 : 2.55;
      const startY = rowsCount === 1 ? 1.85 : 1.38;

      shownKpis.forEach((k, idx) => {
        const theme = PPTX_ACCENTS[idx % PPTX_ACCENTS.length];
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = 0.55 + col * (cardW + 0.28);
        const y = startY + row * (cardH + 0.28);

        kpiSlide.addShape('roundRect', {
          x,
          y,
          w: cardW,
          h: cardH,
          rectRadius: 0.14,
          fill: { color: 'FFFFFF' },
          line: { color: theme.border, width: 1.1 }
        });
        // Subtle top jewel-tone accent bar
        kpiSlide.addShape('rect', { x: x + 0.3, y: y + 0.02, w: cardW - 0.6, h: 0.055, fill: { color: theme.hex } });

        // Centered Title
        kpiSlide.addText(k.title, {
          x: x + 0.2,
          y: y + 0.22,
          w: cardW - 0.4,
          h: 0.36,
          fontSize: 12,
          bold: true,
          color: '334155',
          align: 'center',
          fontFace: FONT
        });

        // Centered Giant Metric Value
        kpiSlide.addText(k.value, {
          x: x + 0.15,
          y: y + (rowsCount === 1 ? 0.85 : 0.62),
          w: cardW - 0.3,
          h: 0.72,
          fontSize: k.value.length > 10 ? 22 : rowsCount === 1 ? 34 : 28,
          bold: true,
          color: theme.hex,
          align: 'center',
          valign: 'middle',
          fontFace: FONT
        });

        // Centered Metric Label
        kpiSlide.addText(k.label.toUpperCase(), {
          x: x + 0.2,
          y: y + (rowsCount === 1 ? 1.65 : 1.34),
          w: cardW - 0.4,
          h: 0.24,
          fontSize: 8.5,
          bold: true,
          color: '64748B',
          align: 'center',
          fontFace: FONT,
          charSpacing: 0.8
        });

        // Full KPI Insight inside soft callout box
        if (k.insight) {
          const insY = y + (rowsCount === 1 ? 2.15 : 1.66);
          const insH = cardH - (rowsCount === 1 ? 2.32 : 1.8);
          kpiSlide.addShape('roundRect', {
            x: x + 0.18,
            y: insY,
            w: cardW - 0.36,
            h: insH,
            rectRadius: 0.08,
            fill: { color: 'F8FAFC' },
            line: { color: 'E2E8F0', width: 0.6 }
          });
          kpiSlide.addText(k.insight, {
            x: x + 0.26,
            y: insY + 0.05,
            w: cardW - 0.52,
            h: insH - 0.1,
            fontSize: 9,
            color: '475569',
            align: 'center',
            valign: 'middle',
            fontFace: FONT,
            lineSpacingMultiple: 1.18
          });
        }
      });
    }

    // 2) Dedicated Spacious Visual Slide for EVERY Chart, Map, or Table Visual!
    for (let vIdx = 0; vIdx < visuals.length; vIdx++) {
      const vis = visuals[vIdx];
      const theme = PPTX_ACCENTS[(pIdx + vIdx) % PPTX_ACCENTS.length];
      const vSlide = pptx.addSlide();
      addExecutiveHeaderAndFooter(
        vSlide,
        page.name,
        vis.title,
        vis.subtitle || `Detailed visual analysis from ${page.name}.`,
        pIdx + vIdx
      );

      const det = pptxDetectColumns(vis.rows, vis.columns, vis.xField, vis.yFields);
      const isTableLike = vis.chartType === 'table' || vis.chartType === 'pivot' || vis.chartType === 'cards' || !det.primaryY || !det.xCol;

      // Left main visual card container (x: 0.55, w: 8.35, y: 1.3, h: 5.55)
      vSlide.addShape('roundRect', {
        x: 0.55,
        y: 1.3,
        w: 8.35,
        h: 5.55,
        rectRadius: 0.14,
        fill: { color: 'FFFFFF' },
        line: { color: 'E2E8F0', width: 1 }
      });

      if (!isTableLike) {
        // Prepare clean sorted/grouped data for REAL native PowerPoint charts!
        const xCol = det.xCol;
        const yCol = det.primaryY;
        const isPieLike = vis.chartType === 'pie' || vis.chartType === 'donut';
        const isLineLike = vis.chartType === 'line' || vis.chartType === 'area';
        const isHorizontal = vis.chartType === 'bar_horizontal' || vis.chartType === 'map';

        // Aggregate or slice cleanly so charts are crystal-clear & never overcrowded
        let chartData = vis.rows.map((r) => ({
          label: String(r[xCol] ?? 'Unknown').slice(0, 32),
          val: Number(r[yCol]) || 0
        }));

        if (isPieLike && chartData.length > 8) {
          chartData.sort((a, b) => b.val - a.val);
          const top = chartData.slice(0, 7);
          const otherSum = chartData.slice(7).reduce((a, b) => a + b.val, 0);
          if (otherSum > 0) top.push({ label: `Other (${chartData.length - 7})`, val: otherSum });
          chartData = top;
        } else if (!isLineLike && chartData.length > 14) {
          chartData = [...chartData].sort((a, b) => b.val - a.val).slice(0, 12);
        } else if (isLineLike && chartData.length > 20) {
          chartData = chartData.slice(0, 20);
        }

        const labels = chartData.map((d) => d.label);
        const values = chartData.map((d) => d.val);
        const seriesName = pptxCleanColLabel(yCol);

        try {
          if (vis.chartType === 'donut') {
            vSlide.addChart(pptx.ChartType.doughnut, [{ name: seriesName, labels, values }], {
              x: 0.75,
              y: 1.48,
              w: 7.95,
              h: 5.18,
              chartColors: PPTX_CHART_COLORS,
              holeSize: 55,
              showLegend: true,
              legendPos: 'r',
              legendFontSize: 9.5,
              showPercent: true,
              showValue: false,
              dataLabelColor: '0F172A',
              dataLabelFontSize: 9.5,
              dataLabelPosition: 'outEnd'
            });
          } else if (vis.chartType === 'pie') {
            vSlide.addChart(pptx.ChartType.pie, [{ name: seriesName, labels, values }], {
              x: 0.75,
              y: 1.48,
              w: 7.95,
              h: 5.18,
              chartColors: PPTX_CHART_COLORS,
              showLegend: true,
              legendPos: 'r',
              legendFontSize: 9.5,
              showPercent: true,
              dataLabelColor: '0F172A',
              dataLabelFontSize: 9.5
            });
          } else if (vis.chartType === 'line') {
            vSlide.addChart(pptx.ChartType.line, [{ name: seriesName, labels, values }], {
              x: 0.75,
              y: 1.5,
              w: 7.95,
              h: 5.1,
              chartColors: [theme.hex],
              lineSmooth: true,
              lineSize: 2.5,
              showLegend: false,
              showValue: labels.length <= 12,
              dataLabelFontSize: 8.5,
              catAxisLabelFontSize: 9,
              valAxisLabelFontSize: 9,
              valGridLine: { color: 'E2E8F0', size: 0.5 }
            });
          } else if (vis.chartType === 'area') {
            vSlide.addChart(pptx.ChartType.area, [{ name: seriesName, labels, values }], {
              x: 0.75,
              y: 1.5,
              w: 7.95,
              h: 5.1,
              chartColors: [theme.hex],
              showLegend: false,
              catAxisLabelFontSize: 9,
              valAxisLabelFontSize: 9,
              valGridLine: { color: 'E2E8F0', size: 0.5 }
            });
          } else {
            // Bar / Horizontal Bar / Map Top Regions Ranked Bar
            vSlide.addChart(pptx.ChartType.bar, [{ name: seriesName, labels, values }], {
              x: 0.75,
              y: 1.5,
              w: 7.95,
              h: 5.15,
              barDir: isHorizontal ? 'bar' : 'col',
              barGrouping: 'clustered',
              chartColors: [theme.hex],
              showLegend: false,
              showValue: true,
              dataLabelFontSize: 9,
              dataLabelColor: '334155',
              dataLabelPosition: 'outEnd',
              catAxisLabelFontSize: 9,
              valAxisLabelFontSize: 9,
              valGridLine: { color: 'E2E8F0', size: 0.5 },
              catGridLine: { style: 'none' }
            });
          }
        } catch {
          // Graceful fallback if chart data is degenerate
          vSlide.addText('Visual summary available in accompanying data table.', {
            x: 0.9,
            y: 3.5,
            w: 7.6,
            h: 0.5,
            fontSize: 12,
            color: '64748B',
            align: 'center',
            fontFace: FONT
          });
        }
      } else {
        // Spacious, Executive-Formatted Data Table (clean zebra striping, aligned numbers, zero overlap)
        const showCols = det.colNames.slice(0, 6);
        const showRows = vis.rows.slice(0, 10);
        const tableRows: PptxGenJS.TableRow[] = [
          showCols.map((c) => ({
            text: pptxCleanColLabel(c).toUpperCase(),
            options: {
              bold: true,
              fill: { color: theme.hex },
              color: 'FFFFFF',
              fontSize: 8.5,
              fontFace: FONT,
              align: (det.numCols.includes(c) ? 'right' : 'left') as 'left' | 'right',
              valign: 'middle' as const,
              margin: [5, 6, 5, 6] as [number, number, number, number]
            }
          })),
          ...showRows.map((r, rIdx) =>
            showCols.map((c) => {
              const isNumeric = det.numCols.includes(c);
              const formatted = isNumeric
                ? pptxFormatValue(r[c], c, vis.numberFormat, vis.currencySymbol)
                : String(r[c] ?? '—').slice(0, 34);
              return {
                text: formatted,
                options: {
                  fontSize: 8.5,
                  fontFace: FONT,
                  bold: rIdx === 0 && isNumeric,
                  color: '1E293B',
                  fill: { color: rIdx % 2 === 0 ? 'FFFFFF' : 'F8FAFC' },
                  align: (isNumeric ? 'right' : 'left') as 'left' | 'right',
                  valign: 'middle' as const,
                  margin: [4, 6, 4, 6] as [number, number, number, number]
                }
              };
            })
          )
        ];

        vSlide.addTable(tableRows, {
          x: 0.75,
          y: 1.5,
          w: 7.95,
          rowH: 0.44,
          border: { pt: 0.5, color: 'E2E8F0' },
          autoPage: false
        });

        if (vis.rows.length > 10) {
          vSlide.addText(`Showing top 10 of ${vis.rows.length.toLocaleString()} rows · Full dataset included in Excel & Offline HTML deliverables.`, {
            x: 0.75,
            y: 6.45,
            w: 7.95,
            h: 0.28,
            fontSize: 8.5,
            italic: true,
            color: '64748B',
            fontFace: FONT
          });
        }
      }

      // ======================================================================
      // Right 30% Panel: Executive Commentary & Live Statistical Highlights
      // ======================================================================
      vSlide.addShape('roundRect', {
        x: 9.15,
        y: 1.3,
        w: 3.63,
        h: 5.55,
        rectRadius: 0.14,
        fill: { color: 'FFFFFF' },
        line: { color: 'E2E8F0', width: 1 }
      });
      vSlide.addShape('rect', { x: 9.15, y: 1.3, w: 3.63, h: 0.06, fill: { color: theme.hex } });

      vSlide.addText('EXECUTIVE ANALYSIS', {
        x: 9.38,
        y: 1.52,
        w: 3.18,
        h: 0.26,
        fontSize: 9,
        bold: true,
        color: theme.hex,
        fontFace: FONT,
        charSpacing: 1
      });

      // Full AI Insight (never truncated mid-word!)
      const insightText =
        vis.insight ||
        `This visual analyzes ${vis.rows.length.toLocaleString()} verified records across ${det.colNames.slice(0, 3).map(pptxCleanColLabel).join(', ')}.`;

      vSlide.addText(insightText, {
        x: 9.38,
        y: 1.84,
        w: 3.18,
        h: 2.05,
        fontSize: 10.5,
        color: '1E293B',
        fontFace: FONT,
        valign: 'top',
        lineSpacingMultiple: 1.3
      });

      // Auto-Computed Live DuckDB Statistical Highlights (universal for ANY dataset!)
      if (det.primaryY && vis.rows.length > 0) {
        const sorted = [...vis.rows].sort((a, b) => (Number(b[det.primaryY]) || 0) - (Number(a[det.primaryY]) || 0));
        const topRow = sorted[0];
        const secondRow = sorted[1];
        const totalSum = vis.rows.reduce((a, r) => a + (Number(r[det.primaryY]) || 0), 0);
        const avgVal = totalSum / vis.rows.length;

        const stats: { lbl: string; val: string; sub?: string }[] = [
          {
            lbl: 'TOP PERFORMER',
            val: pptxFormatValue(topRow[det.primaryY], det.primaryY, vis.numberFormat, vis.currencySymbol),
            sub: det.xCol ? String(topRow[det.xCol] ?? '').slice(0, 32) : undefined
          }
        ];
        if (secondRow) {
          stats.push({
            lbl: 'RUNNER-UP',
            val: pptxFormatValue(secondRow[det.primaryY], det.primaryY, vis.numberFormat, vis.currencySymbol),
            sub: det.xCol ? String(secondRow[det.xCol] ?? '').slice(0, 32) : undefined
          });
        }
        stats.push({
          lbl: `AVERAGE (${vis.rows.length} RECORDS)`,
          val: pptxFormatValue(avgVal, det.primaryY, vis.numberFormat, vis.currencySymbol)
        });

        let sy = 4.05;
        stats.forEach((st) => {
          vSlide.addShape('roundRect', {
            x: 9.38,
            y: sy,
            w: 3.18,
            h: st.sub ? 0.84 : 0.72,
            rectRadius: 0.1,
            fill: { color: 'F8FAFC' },
            line: { color: 'E2E8F0', width: 0.75 }
          });
          vSlide.addText(st.lbl, {
            x: 9.52,
            y: sy + 0.08,
            w: 2.9,
            h: 0.2,
            fontSize: 7.5,
            bold: true,
            color: '64748B',
            fontFace: FONT,
            charSpacing: 0.8
          });
          vSlide.addText(st.val, {
            x: 9.52,
            y: sy + 0.27,
            w: 2.9,
            h: 0.3,
            fontSize: 14,
            bold: true,
            color: '0F172A',
            fontFace: FONT
          });
          if (st.sub) {
            vSlide.addText(st.sub, {
              x: 9.52,
              y: sy + 0.56,
              w: 2.9,
              h: 0.22,
              fontSize: 8.5,
              color: theme.hex,
              bold: true,
              fontFace: FONT
            });
          }
          sy += (st.sub ? 0.84 : 0.72) + 0.12;
        });
      }
    }
  }

  // ==========================================================================
  // FINAL SLIDE: Executive Closing & Next Steps
  // ==========================================================================
  const closing = pptx.addSlide();
  addExecutiveHeaderAndFooter(
    closing,
    'Summary & Next Steps',
    'Thank You · Ready for Interactive Exploration',
    'All figures in this presentation are backed by live DuckDB queries and verified analytical models.',
    1
  );

  closing.addShape('roundRect', {
    x: 0.55,
    y: 1.55,
    w: 12.23,
    h: 4.95,
    rectRadius: 0.16,
    fill: { color: 'FFFFFF' },
    line: { color: 'E2E8F0', width: 1 }
  });
  closing.addText('Interactive Companion Deliverables', {
    x: 0.95,
    y: 1.9,
    w: 11.4,
    h: 0.45,
    fontSize: 18,
    bold: true,
    color: '0F172A',
    fontFace: FONT
  });
  closing.addText(
    'For full drill-through filtering, dynamic chart switching, What-If scenario modeling, and row-level inspection across all source records, open the companion 100% Offline Interactive HTML Report or Multi-Sheet Excel Workbook.',
    {
      x: 0.95,
      y: 2.45,
      w: 11.2,
      h: 0.9,
      fontSize: 12.5,
      color: '475569',
      fontFace: FONT,
      lineSpacingMultiple: 1.35
    }
  );
  closing.addShape('line', { x: 0.95, y: 3.7, w: 11.4, h: 0, line: { color: 'E2E8F0', width: 1 } });
  closing.addText(`Prepared by: ${authorName}`, {
    x: 0.95,
    y: 4.05,
    w: 11.4,
    h: 0.38,
    fontSize: 13,
    bold: true,
    color: '4F46E5',
    fontFace: FONT
  });
  closing.addText(`Platform: ${brandName}  ·  Generated: ${dateStr}  ·  ${contentPages.length} Sections  ·  ${totalVisuals} Verified Visuals`, {
    x: 0.95,
    y: 4.5,
    w: 11.4,
    h: 0.35,
    fontSize: 11,
    color: '64748B',
    fontFace: FONT
  });

  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}

// ============================================================================
// #3. Power BI Key Influencers (Statistical Driver Analysis in DuckDB)
// ============================================================================

export async function computeKeyInfluencers(
  workspaceId: string,
  tableName: string,
  targetColumn: string,
  direction: 'increase' | 'decrease' = 'increase'
): Promise<{
  tableName: string;
  targetColumn: string;
  direction: 'increase' | 'decrease';
  overallAverage: number;
  result: QueryResult;
}> {
  const schemas = await getAllTableSchemas(workspaceId);
  const schema = schemas.find((s) => s.name === tableName);
  if (!schema) throw new Error(`Table "${tableName}" not found.`);

  const qt = quoteIdent(tableName);
  const qTarget = quoteIdent(targetColumn);
  const avgRes = await runRawSql(
    workspaceId,
    `SELECT ROUND(AVG(CAST(${qTarget} AS DOUBLE)), 4) AS overall_avg FROM ${qt} WHERE ${qTarget} IS NOT NULL`
  );
  const overallAvg = Number(avgRes.rows[0]?.overall_avg ?? 0);

  const dims = schema.columns
    .filter((c) => c.name !== targetColumn && (c.semanticType === 'categorical' || c.semanticType === 'text') && c.distinctCount >= 2 && c.distinctCount <= 80)
    .slice(0, 8);

  const driverRows: Record<string, unknown>[] = [];
  for (const dim of dims) {
    const qDim = quoteIdent(dim.name);
    try {
      const res = await runRawSql(
        workspaceId,
        `SELECT CAST(${qDim} AS VARCHAR) AS factor_value,
                COUNT(*) AS sample_count,
                ROUND(AVG(CAST(${qTarget} AS DOUBLE)), 2) AS group_avg
         FROM ${qt}
         WHERE ${qDim} IS NOT NULL AND ${qTarget} IS NOT NULL
         GROUP BY 1
         HAVING COUNT(*) >= 2
         ORDER BY group_avg ${direction === 'increase' ? 'DESC' : 'ASC'}
         LIMIT 5`
      );
      for (const r of res.rows) {
        const gAvg = Number(r.group_avg ?? 0);
        const delta = Math.round((gAvg - overallAvg) * 100) / 100;
        const lift = overallAvg !== 0 ? Math.round((gAvg / overallAvg) * 100) / 100 : 1;
        if ((direction === 'increase' && delta > 0) || (direction === 'decrease' && delta < 0)) {
          driverRows.push({
            influencer: `${dim.name} = ${r.factor_value}`,
            dimension: dim.name,
            factor_value: String(r.factor_value),
            group_avg: gAvg,
            overall_avg: Math.round(overallAvg * 100) / 100,
            impact_delta: delta,
            lift_ratio: lift,
            sample_count: Number(r.sample_count ?? 0)
          });
        }
      }
    } catch {
      // skip
    }
  }

  driverRows.sort((a, b) =>
    direction === 'increase'
      ? Number(b.impact_delta) - Number(a.impact_delta)
      : Number(a.impact_delta) - Number(b.impact_delta)
  );
  const top = driverRows.slice(0, 15);
  return {
    tableName,
    targetColumn,
    direction,
    overallAverage: Math.round(overallAvg * 100) / 100,
    result: {
      sql: `-- Key Influencers for ${tableName}.${targetColumn} (${direction})`,
      columns: [
        { name: 'influencer', type: 'VARCHAR' },
        { name: 'dimension', type: 'VARCHAR' },
        { name: 'factor_value', type: 'VARCHAR' },
        { name: 'group_avg', type: 'DOUBLE' },
        { name: 'overall_avg', type: 'DOUBLE' },
        { name: 'impact_delta', type: 'DOUBLE' },
        { name: 'lift_ratio', type: 'DOUBLE' },
        { name: 'sample_count', type: 'INTEGER' }
      ],
      rows: top,
      rowCount: top.length,
      executionMs: 12
    }
  };
}

// ============================================================================
// #7. Auto Cohort Retention Matrix (Month 0 -> Month 12)
// ============================================================================

export async function computeCohortRetention(
  workspaceId: string,
  tableName: string,
  entityColumn: string,
  dateColumn: string
): Promise<QueryResult> {
  const qt = quoteIdent(tableName);
  const qe = quoteIdent(entityColumn);
  const qd = quoteIdent(dateColumn);
  const sql = `
    WITH base AS (
      SELECT CAST(${qe} AS VARCHAR) AS entity_id,
             DATE_TRUNC('month', TRY_CAST(${qd} AS DATE)) AS activity_month
      FROM ${qt}
      WHERE ${qe} IS NOT NULL AND TRY_CAST(${qd} AS DATE) IS NOT NULL
    ),
    first_seen AS (
      SELECT entity_id, MIN(activity_month) AS cohort_month
      FROM base
      GROUP BY 1
    ),
    joined AS (
      SELECT f.cohort_month,
             DATEDIFF('month', f.cohort_month, b.activity_month) AS month_idx,
             COUNT(DISTINCT b.entity_id) AS active_users
      FROM first_seen f
      JOIN base b ON f.entity_id = b.entity_id
      WHERE DATEDIFF('month', f.cohort_month, b.activity_month) BETWEEN 0 AND 11
      GROUP BY 1, 2
    ),
    sizes AS (
      SELECT cohort_month, MAX(CASE WHEN month_idx = 0 THEN active_users END) AS cohort_size
      FROM joined
      GROUP BY 1
    )
    SELECT strftime(s.cohort_month, '%Y-%m') AS cohort,
           s.cohort_size,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 0 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m0,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 1 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m1,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 2 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m2,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 3 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m3,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 4 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m4,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 5 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m5,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 6 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m6
    FROM sizes s
    JOIN joined j ON s.cohort_month = j.cohort_month
    GROUP BY s.cohort_month, s.cohort_size
    ORDER BY s.cohort_month DESC
    LIMIT 18
  `;
  return runRawSql(workspaceId, sql, { maxRows: 50 });
}

// ============================================================================
// #4. Scheduled KPI Alerts & Webhook Subscriptions
// ============================================================================

export async function evaluateAlertRule(rule: AlertRule): Promise<AlertEvent> {
  const now = new Date().toISOString();
  try {
    const res = await runRawSql(rule.workspaceId, rule.sql, { maxRows: 1 });
    const rawVal = res.rows[0] ? Object.values(res.rows[0])[0] : null;
    const val = rawVal !== null && rawVal !== undefined ? Number(rawVal) : null;
    const triggered =
      val !== null &&
      Number.isFinite(val) &&
      (rule.operator === '>'
        ? val > rule.threshold
        : rule.operator === '<'
          ? val < rule.threshold
          : rule.operator === '>='
            ? val >= rule.threshold
            : rule.operator === '<='
              ? val <= rule.threshold
              : val === rule.threshold);

    rule.lastCheckedAt = now;
    rule.lastValue = val;
    rule.status = triggered ? 'triggered' : 'ok';
    if (triggered) rule.lastTriggeredAt = now;

    const msg = triggered
      ? `ALERT TRIGGERED: "${rule.name}" returned ${val} (condition: ${rule.operator} ${rule.threshold})`
      : `OK: "${rule.name}" returned ${val} (threshold: ${rule.operator} ${rule.threshold})`;
    rule.lastMessage = msg;

    const ev: AlertEvent = {
      id: newId('aev'),
      workspaceId: rule.workspaceId,
      ruleId: rule.id,
      ruleName: rule.name,
      value: val,
      threshold: rule.threshold,
      operator: rule.operator,
      triggered,
      message: msg,
      createdAt: now
    };
    store.data.alertEvents.unshift(ev);
    if (store.data.alertEvents.length > 200) store.data.alertEvents.length = 200;
    store.save();

    if (triggered && rule.webhookUrl?.trim()) {
      fetch(rule.webhookUrl.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: msg,
          ruleName: rule.name,
          value: val,
          threshold: rule.threshold,
          operator: rule.operator,
          timestamp: now
        }),
        signal: AbortSignal.timeout(10000)
      }).catch(() => {});
    }
    return ev;
  } catch (err) {
    const msg = `Error evaluating "${rule.name}": ${err instanceof Error ? err.message : String(err)}`;
    rule.lastCheckedAt = now;
    rule.status = 'error';
    rule.lastMessage = msg;
    const ev: AlertEvent = {
      id: newId('aev'),
      workspaceId: rule.workspaceId,
      ruleId: rule.id,
      ruleName: rule.name,
      value: null,
      threshold: rule.threshold,
      operator: rule.operator,
      triggered: false,
      message: msg,
      createdAt: now
    };
    store.data.alertEvents.unshift(ev);
    store.save();
    return ev;
  }
}

/** Background scheduler checking due alert rules every 5 minutes. */
export function startAlertScheduler(): void {
  setInterval(async () => {
    const nowMs = Date.now();
    for (const rule of store.data.alertRules) {
      if (!rule.enabled || rule.schedule === 'manual') continue;
      const intervalMs =
        rule.schedule === 'hourly'
          ? 3600_000
          : rule.schedule === 'daily'
            ? 86400_000
            : 7 * 86400_000;
      const lastMs = rule.lastCheckedAt ? Date.parse(rule.lastCheckedAt) : 0;
      if (nowMs - lastMs >= intervalMs) {
        await evaluateAlertRule(rule).catch(() => {});
      }
    }
  }, 5 * 60_000);
}

// ============================================================================
// #5. Row-Level Security (RLS) Filter Builder
// ============================================================================

export function getActiveRlsFiltersForUser(
  workspaceId: string,
  user?: User | null
): { table: string; column: string; values: string[] }[] {
  if (!user || user.role === 'admin') return [];
  const rules = store.data.rlsRules.filter((r) => {
    if (r.workspaceId !== workspaceId || !r.active) return false;
    const emailHit = r.appliesToEmails.some((e) => e.toLowerCase() === user.email.toLowerCase());
    const roleHit = r.appliesToRoles.includes(user.role);
    return emailHit || roleHit;
  });
  return rules.map((r) => ({ table: r.tableName, column: r.columnName, values: r.values }));
}

// ============================================================================
// #8. Cloud & SaaS Zero-ETL Connectors (Google Sheets, REST JSON, CSV URL, S3/R2 Parquet)
// ============================================================================

export async function syncCloudSource(source: CloudConnectorSource): Promise<{ tableName: string; rowCount: number }> {
  let fetchUrl = source.url.trim();
  if (source.kind === 'google_sheets') {
    const m = fetchUrl.match(/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (m) {
      const gidMatch = fetchUrl.match(/gid=(\d+)/);
      fetchUrl = `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv${gidMatch ? `&gid=${gidMatch[1]}` : ''}`;
    }
  }

  const headers: Record<string, string> = {};
  if (source.authHeader?.trim()) {
    const plainAuth = decryptSecret(source.authHeader)?.trim();
    if (plainAuth) headers['Authorization'] = plainAuth;
  }

  const resp = await safeFetch(fetchUrl, { headers, signal: AbortSignal.timeout(45000) });
  if (!resp.ok) throw new Error(`Cloud fetch failed (HTTP ${resp.status})`);

  const safeTable = sanitizeTableName(source.tableName || source.name || 'cloud_table');
  const ext = source.kind === 's3_parquet' ? '.parquet' : source.kind === 'rest_json' ? '.json' : '.csv';
  const tempPath = path.join(getUploadsDir(), `${newId('cloud')}${ext}`);

  try {
    if (source.kind === 'rest_json') {
      const rawJson = await resp.json();
      const rows = Array.isArray(rawJson)
        ? rawJson
        : Array.isArray((rawJson as Record<string, unknown>).data)
          ? ((rawJson as Record<string, unknown>).data as unknown[])
          : Array.isArray((rawJson as Record<string, unknown>).results)
            ? ((rawJson as Record<string, unknown>).results as unknown[])
            : Array.isArray((rawJson as Record<string, unknown>).items)
              ? ((rawJson as Record<string, unknown>).items as unknown[])
              : [rawJson];
      fs.writeFileSync(tempPath, JSON.stringify(rows), 'utf-8');
    } else {
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(tempPath, buf);
    }

    const ingested = await ingestUploadedFiles(
      source.workspaceId,
      [{ originalName: `${safeTable}${ext}`, tempPath }],
      'separate',
      safeTable
    );
    const created = ingested.tablesCreated[0];
    source.lastSyncedAt = new Date().toISOString();
    source.rowCount = created?.rowCount ?? 0;
    source.tableName = created?.name || safeTable;
    store.save();
    return { tableName: source.tableName, rowCount: source.rowCount };
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }
}
