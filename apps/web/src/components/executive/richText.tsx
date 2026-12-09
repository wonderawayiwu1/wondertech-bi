import React from 'react';
import type { AISummaryAction, Dashboard, ExecutiveBrief, ExecutiveFinding, ExecutiveKpi, InsightPillar } from '@wondertech/shared';

/**
 * Inline rich text for AI/analyst prose. Renders **bold**, *italic*, __bold__ and `code` as real formatting,
 * strips headings (#), block quotes, stray markdown symbols and wrapping quotes, turns pipe lists into prose,
 * and highlights figures. Works on legacy text stored before structured briefs existed.
 */

/** Plain text: no markdown symbols at all (for titles, badges, copy-to-clipboard). */
export function plainText(text: unknown): string {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(^|\s)#+(?=\s)/g, '$1')
    .replace(/[*`]+/g, '')
    .replace(/\s*\|\s*/g, '; ')
    .replace(/\s+/g, ' ')
    .replace(/^["“”']+|["“”']+$/g, '')
    .trim();
}

/** Normalises prose but keeps inline emphasis markers for <RichText>. */
function normaliseProse(text: string): string {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(^|\s)#+(?=\s)/g, '$1')
    .replace(/\s*\|\s*/g, '; ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Figures worth highlighting: money, %, multipliers, numbers with separators/decimals or 3+ digits.
const FIGURE_RE = /([+-]?(?:[$€£₹]|GHS\s?|USD\s?|NGN\s?|KES\s?)?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|[+-]?(?:[$€£₹]|GHS\s?|USD\s?)?\d+\.\d+(?:%|x)?|[+-]?\d+(?:%|x)(?![\w])|[+-]?(?:[$€£₹]|GHS\s?|USD\s?)?\d{3,}(?:%|x)?)/g;

function renderFigures(text: string, key: string, highlight: boolean): React.ReactNode[] {
  if (!highlight) return [<React.Fragment key={key}>{text}</React.Fragment>];
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(FIGURE_RE)) {
    const idx = m.index ?? 0;
    // Skip numbers that are part of words/identifiers (e.g. "Q3", "2025-01" periods stay plain).
    const prev = text[idx - 1];
    const next = text[idx + m[0].length];
    if ((prev && /[A-Za-z_-]/.test(prev)) || (next && /[A-Za-z_-]/.test(next) && !/x/.test(m[0]))) continue;
    if (/^(19|20)\d{2}$/.test(m[0])) continue;
    if (idx > last) out.push(<React.Fragment key={`${key}-t${idx}`}>{text.slice(last, idx)}</React.Fragment>);
    out.push(
      <span key={`${key}-n${idx}`} className="wt-figure">
        {m[0]}
      </span>
    );
    last = idx + m[0].length;
  }
  if (last < text.length) out.push(<React.Fragment key={`${key}-end`}>{text.slice(last)}</React.Fragment>);
  return out;
}

const INLINE_RE = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|(?<![\w*])\*[^*\n]+\*(?![\w*]))/g;

export const RichText: React.FC<{ text: unknown; highlight?: boolean; className?: string }> = ({ text, highlight = true, className }) => {
  const src = normaliseProse(String(text ?? ''));
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of src.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) nodes.push(...renderFigures(src.slice(last, idx).replace(/[*`]/g, ''), `p${i}`, highlight));
    const tok = m[0];
    if (tok.startsWith('**') || tok.startsWith('__')) {
      nodes.push(
        <strong key={`b${i}`} className="font-semibold text-slate-900 dark:text-white">
          {renderFigures(tok.slice(2, -2), `b${i}`, highlight)}
        </strong>
      );
    } else if (tok.startsWith('`')) {
      nodes.push(
        <code key={`c${i}`} className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[0.92em] font-mono text-slate-700 dark:text-slate-200">
          {tok.slice(1, -1)}
        </code>
      );
    } else {
      nodes.push(<em key={`i${i}`}>{renderFigures(tok.slice(1, -1), `i${i}`, highlight)}</em>);
    }
    last = idx + tok.length;
    i++;
  }
  if (last < src.length) nodes.push(...renderFigures(src.slice(last).replace(/[*`]/g, ''), 'tail', highlight));
  return <span className={className}>{nodes}</span>;
};

/** UI instructions ("click any bar", "use the slicers") are not business actions. */
export function isGenericUiAdvice(text: string): boolean {
  return /\b(click|cross-?filter|slicers?|kpi cards|explain spike|1-click|one-click|drill (?:down|into the)|dashboard (?:tab|page)|use the (?:filters|slicers)|start with the headline)\b/i.test(text);
}

// ----------------------------------------------------------------------------
// Legacy dashboards → structured brief (display only; no new figures are created)
// ----------------------------------------------------------------------------

export function pillarOf(text: string): InsightPillar {
  const t = text.toLowerCase();
  if (/refund|return|risk|leak|discount|decline|drop|fell|loss|churn/.test(t)) return 'risk';
  if (/profit|margin|cost|cogs/.test(t)) return 'profitability';
  if (/lead|top|largest|concentrat|share|driver|category|region|branch|channel|segment/.test(t)) return 'drivers';
  return 'scale';
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<![A-Z])(?<=[.!?])\s+(?=[A-Z0-9$€£₹])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Pulls "Headline figures: A: 1 | B: 2" (or the certified snapshot) into KPI tiles. */
function legacyKpis(d: Dashboard, summary: string): { kpis: ExecutiveKpi[]; prose: string } {
  const m = summary.match(/Headline figures:\s*([\s\S]+?)\.?\s*$/i);
  let prose = summary;
  const kpis: ExecutiveKpi[] = [];
  if (m) {
    prose = summary.slice(0, m.index).trim();
    for (const chunk of m[1].split('|')) {
      const k = chunk.indexOf(':');
      if (k < 0) continue;
      const label = plainText(chunk.slice(0, k));
      const value = plainText(chunk.slice(k + 1)).replace(/\.$/, '');
      if (label && value) kpis.push({ label, value, kind: kindOf(label) });
    }
  }
  if (kpis.length === 0) {
    for (const mt of d.metricSnapshot?.metrics || []) {
      if (mt.value == null || mt.id.startsWith('orders_status_') || mt.id === 'total_order_rows') continue;
      kpis.push({ id: mt.id, label: mt.name, value: mt.formatted, kind: kindOf(`${mt.id} ${mt.name}`) });
      if (kpis.length >= 10) break;
    }
  }
  return { kpis, prose };
}

export function kindOf(label: string): ExecutiveKpi['kind'] {
  const s = label.toLowerCase();
  if (/margin/.test(s)) return 'margin';
  // "Net Sales Before/After Refunds" is revenue, not a returns metric.
  if (/(net|gross)[ _]sales|revenue/.test(s)) return 'revenue';
  if (/profit/.test(s)) return 'profit';
  if (/refund|return/.test(s)) return 'returns';
  if (/discount/.test(s)) return 'discount';
  if (/average order|aov|avg_order/.test(s)) return 'aov';
  if (/spend|marketing/.test(s)) return 'spend';
  if (/order/.test(s)) return 'orders';
  if (/unit|qty|quantity/.test(s)) return 'units';
  if (/sales|revenue/.test(s)) return 'revenue';
  return 'other';
}

function legacyAction(rec: string, i: number): AISummaryAction | null {
  const clean = plainText(rec);
  if (!clean || isGenericUiAdvice(clean)) return null;
  const colon = clean.indexOf(':');
  const hasTitle = colon > 0 && colon < 110;
  let title = hasTitle ? clean.slice(0, colon).trim() : `Priority action ${i + 1}`;
  let body = hasTitle ? clean.slice(colon + 1).trim() : clean;
  let scope: string | undefined;
  // "Title (Electronics)" names a scope; "Title (38.73%)" is just a figure and stays in the title.
  const scopeM = title.match(/^(.*?)\s*\(([^)]*[A-Za-z][^)]*)\)\s*$/);
  if (scopeM) {
    title = scopeM[1];
    scope = scopeM[2];
  }
  let rationale = '';
  const ev = body.match(/\s*Evidence:\s*(.+)$/i);
  if (ev) {
    rationale = ev[1];
    body = body.slice(0, ev.index).trim();
  }
  if (!rationale) {
    const figs = splitSentences(body).filter((s) => /\d/.test(s));
    rationale = figs[0] && figs.length < splitSentences(body).length ? figs[0] : '';
  }
  const text = `${title} ${body}`.toLowerCase();
  const priority: AISummaryAction['priority'] = /risk|refund|return|leak|discount/.test(text) ? 'High' : /margin|profit/.test(text) ? 'High' : /monitor|track/.test(text) ? 'Monitor' : 'Strategic';
  const owner = /discount|pric/.test(text) ? 'Pricing & Commercial' : /refund|return|fulfil|deliver/.test(text) ? 'Operations & Fulfillment' : /margin|cost|profit/.test(text) ? 'Finance' : /loyal|retention|customer|bundle|order value/.test(text) ? 'Retention & CRM' : /category|product|sku/.test(text) ? 'Category Management' : 'Commercial';
  return { title, priority, owner, scope, action: body, rationale };
}

/**
 * Display model for a dashboard: the stored structured brief when present, otherwise a structure derived from the
 * legacy executiveSummary/recommendations text (no figures invented; generic UI advice dropped).
 */
export function briefForDashboard(d: Dashboard): (ExecutiveBrief & { legacy: boolean; droppedGeneric: number }) | null {
  if (d.executiveBrief) return { ...d.executiveBrief, legacy: false, droppedGeneric: 0 };
  if (!d.executiveSummary && !(d.recommendations || []).length) return null;
  // Split "Headline figures: A: 1 | B: 2" on the raw text (pipes are still intact), then normalise the prose.
  const raw = String(d.executiveSummary || '').replace(/\s+/g, ' ').trim();
  const { kpis, prose: rawProse } = legacyKpis(d, raw);
  const prose = normaliseProse(rawProse);
  // Older autopilot text quoted the whole client brief inside the first sentence: keep the fact, drop the quote.
  const sentences = splitSentences(prose.replace(/\s*for client brief:\s*["“][\s\S]*?["”]\s*\.?/i, '.'))
    .map((s) => s.replace(/\.\s*\.$/, '.'))
    .filter((s) => plainText(s).length > 3);
  const verdict = sentences.slice(0, 2).join(' ');
  const findings: ExecutiveFinding[] = sentences.slice(2).map((s) => ({ pillar: pillarOf(s), title: '', text: s }));
  const recs = d.recommendations || [];
  const actions = recs.map(legacyAction).filter((a): a is AISummaryAction => Boolean(a));
  return {
    headline: plainText(d.name),
    verdict: verdict || plainText(prose).slice(0, 400),
    findings,
    actions,
    kpis,
    providerUsed: 'Saved report',
    verified: Boolean(d.metricSnapshot?.ok),
    generatedAt: d.updatedAt,
    source: 'autopilot',
    legacy: true,
    droppedGeneric: recs.length - actions.length
  };
}

/** Plain-text version of a brief for the clipboard. */
export function briefToClipboard(b: { headline?: string; verdict?: string; findings?: ExecutiveFinding[]; actions?: AISummaryAction[]; kpis?: ExecutiveKpi[] }, title: string): string {
  const lines: string[] = [`${plainText(title)} — Executive Brief`, ''];
  if (b.headline) lines.push(plainText(b.headline), '');
  if (b.verdict) lines.push('Verdict', plainText(b.verdict), '');
  if (b.kpis?.length) lines.push('Headline metrics', ...b.kpis.map((k) => `- ${plainText(k.label)}: ${plainText(k.value)}`), '');
  if (b.findings?.length) lines.push('Key findings', ...b.findings.map((f) => `- ${f.title ? `${plainText(f.title)}: ` : ''}${plainText(f.text)}`), '');
  if (b.actions?.length) {
    lines.push('Decision playbook');
    b.actions.forEach((a, i) => {
      lines.push(`${i + 1}. [${a.priority}] ${plainText(a.title)}${a.owner ? ` — ${plainText(a.owner)}` : ''}`);
      if (a.scope) lines.push(`   Scope: ${plainText(a.scope)}`);
      lines.push(`   Action: ${plainText(a.action)}`);
      (a.steps || []).forEach((s) => lines.push(`   • ${plainText(s)}`));
      if (a.rationale) lines.push(`   Evidence: ${plainText(a.rationale)}`);
      if (a.expectedImpact) lines.push(`   Impact: ${plainText(a.expectedImpact)}`);
      if (a.kpi) lines.push(`   KPI: ${plainText(a.kpi)}`);
    });
  }
  return lines.join('\n');
}
