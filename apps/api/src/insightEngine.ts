/**
 * Deterministic decision-grade insight engine.
 *
 * Turns certified metrics (semantic engine) and verified visual results (DuckDB rows) into:
 * - cross-metric diagnostics (margin %, discount-to-gross %, refund-to-net %, AOV, return rate),
 * - segment diagnostics per visual (leader, #2, laggard, leader share, top-3 concentration, leader/laggard gap),
 * - trend diagnostics (first vs last period, peak, trough),
 * and from those a structured brief: verdict, findings by pillar, and a prioritised action playbook.
 *
 * Every figure written here is computed from the inputs, and every number used is returned in `allowedNumbers`
 * so an LLM narrative built on top can be checked with findUnsupportedNumbers. No markdown is ever emitted.
 */
import type { AISummaryAction, ExecutiveFinding, ExecutiveKpi, InsightPillar } from '@wondertech/shared';

export interface CertifiedFigure {
  id: string;
  name: string;
  value: number | null;
  formatted: string;
  unit?: string;
}

export interface VisualDigest {
  title: string;
  chartType?: string;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
}

export interface SegmentStat {
  visual: string;
  dimension: string;
  measure: string;
  measureLabel: string;
  groups: number;
  total: number;
  leader: { label: string; value: number };
  second?: { label: string; value: number };
  laggard: { label: string; value: number };
  leaderSharePct: number;
  top3SharePct: number;
  leaderVsSecondPct?: number;
  leaderVsLaggardX?: number;
  pillar: InsightPillar;
}

export interface TrendStat {
  visual: string;
  period: string;
  measure: string;
  measureLabel: string;
  points: number;
  first: { label: string; value: number };
  last: { label: string; value: number };
  changePct: number | null;
  peak: { label: string; value: number };
  trough: { label: string; value: number };
}

export interface Diagnostics {
  marginPct?: number;
  discountRatePct?: number;
  refundRatePct?: number;
  returnRatePct?: number;
  aov?: number;
}

export interface DeterministicBrief {
  headline: string;
  verdict: string;
  findings: ExecutiveFinding[];
  actions: AISummaryAction[];
  kpis: ExecutiveKpi[];
  segments: SegmentStat[];
  trends: TrendStat[];
  diagnostics: Diagnostics;
  /** Every number that may legitimately appear in a narrative built from these inputs. */
  allowedNumbers: number[];
  /** Compact plain-text fact sheet for an LLM prompt. */
  factSheet: string[];
}

// ----------------------------------------------------------------------------
// Formatting (plain text, en-US grouping, never markdown)
// ----------------------------------------------------------------------------

export function fmtNum(v: number): string {
  const abs = Math.abs(v);
  const decimals = abs >= 100 ? 2 : abs >= 1 ? 2 : 4;
  const out = v.toLocaleString('en-US', { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
  return out === '-0' ? '0' : out;
}

/** Measures where MORE is worse (casualties, accidents, defects, refunds, churn…): wording and actions flip. */
export function isHarmMeasure(label: string): boolean {
  return /(casualt|accident|death|fatal|injur|incident|defect|complain|refund|return|churn|crime|fraud|error|failure|outage|claim|absen|delay|collision|violation|loss)/i.test(label);
}

export function fmtPct(v: number): string {
  return `${v.toFixed(1)}%`;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

export function prettyLabel(name: string): string {
  return name
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Plain text from model/user text: strips markdown emphasis, headings, code ticks, quotes wrappers, pipes. */
export function stripMarkdown(text: unknown): string {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*#`]+/g, '')
    .replace(/\s*\|\s*/g, '; ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Click any bar", "use the slicers", "open the KPI cards" — UI instructions are not business actions. */
export function isGenericUiAdvice(text: string): boolean {
  return /\b(click|cross-?filter|slicers?|kpi cards|explain spike|1-click|one-click|drill (?:down|into the)|dashboard (?:tab|page)|use the (?:filters|slicers)|start with the headline)\b/i.test(text);
}

// ----------------------------------------------------------------------------
// Visual analysis
// ----------------------------------------------------------------------------

const PERIOD_NAME_RE = /(date|month|year|week|day|period|quarter|time|yyyymm|ym)$/i;
const PERIOD_VALUE_RE = /^(\d{4}-\d{2}(-\d{2})?|\d{4}[-/ ]?(q[1-4]|w\d{1,2})|[a-z]{3,9}[ -]\d{2,4}|\d{4})$/i;
const MEASURE_PRIORITY = [/net_sales|revenue|turnover|gmv/i, /sales/i, /profit/i, /amount|value|total/i, /orders?|count|units?|qty|quantity/i];

const toNum = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
};

function numericColumns(v: VisualDigest): string[] {
  const names = v.columns.length > 0 ? v.columns.map((c) => c.name) : Object.keys(v.rows[0] ?? {});
  return names.filter((n) => {
    const vals = v.rows.map((r) => r[n]).filter((x) => x !== null && x !== undefined && x !== '');
    return vals.length > 0 && vals.filter((x) => toNum(x) !== null).length / vals.length >= 0.9;
  });
}

function pickMeasure(nums: string[]): string | undefined {
  for (const re of MEASURE_PRIORITY) {
    const hit = nums.find((n) => re.test(n) && !/(^|_)(id|key|code|year|rank)$/i.test(n));
    if (hit) return hit;
  }
  return nums.find((n) => !/(^|_)(id|key|code|year|rank)$/i.test(n));
}

function pillarForMeasure(measure: string): InsightPillar {
  if (/refund|return|discount|loss|leak|churn|cancel/i.test(measure)) return 'risk';
  if (/profit|margin|cogs|cost/i.test(measure)) return 'profitability';
  return 'drivers';
}

function isPeriodDimension(v: VisualDigest, dim: string): boolean {
  if (PERIOD_NAME_RE.test(dim)) return true;
  const vals = v.rows.slice(0, 12).map((r) => String(r[dim] ?? '').trim()).filter(Boolean);
  return vals.length >= 3 && vals.every((x) => PERIOD_VALUE_RE.test(x));
}

export function analyzeVisual(v: VisualDigest): { segment?: SegmentStat; trend?: TrendStat } {
  if (!v.rows || v.rows.length < 2) return {};
  const nums = numericColumns(v);
  const allCols = v.columns.length > 0 ? v.columns.map((c) => c.name) : Object.keys(v.rows[0] ?? {});
  const dim = allCols.find((c) => !nums.includes(c));
  const measure = pickMeasure(nums);
  if (!dim || !measure) return {};
  const points = v.rows
    .map((r) => ({ label: String(r[dim] ?? '').trim() || '(blank)', value: toNum(r[measure]) }))
    .filter((p): p is { label: string; value: number } => p.value !== null);
  if (points.length < 2) return {};
  const measureLabel = prettyLabel(measure);

  if (isPeriodDimension(v, dim) || ['line', 'area'].includes(String(v.chartType))) {
    const ordered = [...points].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    const peak = ordered.reduce((m, p) => (p.value > m.value ? p : m), ordered[0]);
    const trough = ordered.reduce((m, p) => (p.value < m.value ? p : m), ordered[0]);
    return {
      trend: {
        visual: v.title,
        period: prettyLabel(dim),
        measure,
        measureLabel,
        points: ordered.length,
        first,
        last,
        changePct: first.value !== 0 ? round(((last.value - first.value) / Math.abs(first.value)) * 100, 1) : null,
        peak,
        trough
      }
    };
  }

  const sorted = [...points].sort((a, b) => b.value - a.value);
  const total = sorted.reduce((a, p) => a + p.value, 0);
  if (!(total > 0) || sorted.some((p) => p.value < 0)) return {};
  const leader = sorted[0];
  const second = sorted[1];
  const laggard = sorted[sorted.length - 1];
  const top3 = sorted.slice(0, 3).reduce((a, p) => a + p.value, 0);
  return {
    segment: {
      visual: v.title,
      dimension: prettyLabel(dim),
      measure,
      measureLabel,
      groups: sorted.length,
      total: round(total, 2),
      leader,
      second,
      laggard,
      leaderSharePct: round((leader.value / total) * 100, 1),
      top3SharePct: round((top3 / total) * 100, 1),
      leaderVsSecondPct: second && second.value > 0 ? round(((leader.value - second.value) / second.value) * 100, 1) : undefined,
      leaderVsLaggardX: laggard.value > 0 ? round(leader.value / laggard.value, 1) : undefined,
      pillar: pillarForMeasure(measure)
    }
  };
}

// ----------------------------------------------------------------------------
// Certified metrics
// ----------------------------------------------------------------------------

function kpiKind(id: string, name: string): ExecutiveKpi['kind'] {
  const s = `${id} ${name}`.toLowerCase();
  if (/margin/.test(s)) return 'margin';
  if (/(net|gross)[ _]sales|revenue/.test(s)) return 'revenue';
  if (/profit/.test(s)) return 'profit';
  if (/refund|return/.test(s)) return 'returns';
  if (/discount/.test(s)) return 'discount';
  if (/avg_order|average order|aov/.test(s)) return 'aov';
  if (/spend|marketing/.test(s)) return 'spend';
  if (/order/.test(s)) return 'orders';
  if (/unit|qty|quantity/.test(s)) return 'units';
  if (/sales|revenue/.test(s)) return 'revenue';
  return 'other';
}

const HIDDEN_KPI = (f: CertifiedFigure) => f.value == null || f.unit === 'date' || f.id.startsWith('orders_status_') || f.id === 'total_order_rows';

export function certifiedKpis(certified: CertifiedFigure[], limit = 10): ExecutiveKpi[] {
  return certified.filter((f) => !HIDDEN_KPI(f)).slice(0, limit).map((f) => ({ id: f.id, label: f.name, value: f.formatted, kind: kpiKind(f.id, f.name) }));
}

export function computeDiagnostics(certified: CertifiedFigure[]): Diagnostics {
  const v = (id: string) => certified.find((f) => f.id === id)?.value ?? null;
  const d: Diagnostics = {};
  const net = v('net_sales');
  const gross = v('gross_sales');
  const margin = v('gross_margin_pct');
  const profit = v('gross_profit');
  if (margin != null) d.marginPct = round(margin, 2);
  else if (profit != null && net) d.marginPct = round((profit / net) * 100, 2);
  const disc = v('discount_amount');
  if (disc != null && gross) d.discountRatePct = round((disc / gross) * 100, 2);
  const refunds = v('refunds_total');
  if (refunds != null && net) d.refundRatePct = round((refunds / net) * 100, 2);
  const rr = v('return_rate');
  if (rr != null) d.returnRatePct = round(rr, 2);
  const aov = v('avg_order_value');
  if (aov != null) d.aov = aov;
  return d;
}

// ----------------------------------------------------------------------------
// Brief builder
// ----------------------------------------------------------------------------

const PRIORITY_RANK: Record<AISummaryAction['priority'], number> = { Critical: 0, High: 1, Medium: 2, Strategic: 3, Monitor: 4 };

export function buildDeterministicBrief(input: { title: string; certified: CertifiedFigure[]; visuals: VisualDigest[] }): DeterministicBrief {
  const certified = input.certified || [];
  const cf = (id: string) => certified.find((f) => f.id === id && f.value != null);
  const diagnostics = computeDiagnostics(certified);
  const segments: SegmentStat[] = [];
  const trends: TrendStat[] = [];
  for (const v of input.visuals || []) {
    const a = analyzeVisual(v);
    if (a.segment) segments.push(a.segment);
    if (a.trend) trends.push(a.trend);
  }
  // Biggest breakdowns first; one segment per dimension so findings don't repeat the same cut.
  const seenDims = new Set<string>();
  // Lead with the dimensions executives manage (category/product, then region/branch, then channel/segment);
  // payment method and status rank last. Within a rank, the largest breakdown first.
  const dimRank = (d: string) =>
    /categor|product|department|brand|sku/i.test(d) ? 0 : /region|branch|store|city|location|country|state|outlet/i.test(d) ? 1 : /channel|segment|customer|sales ?rep|team/i.test(d) ? 2 : /payment|method|status|type/i.test(d) ? 4 : 3;
  // Two-way splits (Day/Dark, Urban/Rural) are context, not the lead driver: rank them after real breakdowns.
  // A long, flat breakdown (e.g. a map of 200 districts where the top one holds 3%) has no clear driver either.
  // A "Top 10" visual only holds part of the total, so its shares are not shares of the whole: never lead with it.
  const splitPenalty = (s: SegmentStat) =>
    s.groups <= 2 ? 10 : (s.groups > 30 && s.leaderSharePct < 10) || /\btop\s*\d+\b/i.test(s.visual) ? 8 : 0;
  const uniqueSegments = [...segments]
    .sort((a, b) => dimRank(a.dimension) + splitPenalty(a) - (dimRank(b.dimension) + splitPenalty(b)) || b.groups - a.groups || b.total - a.total)
    .filter((s) => {
      const key = `${s.dimension}|${s.measure}`;
      if (seenDims.has(key)) return false;
      seenDims.add(key);
      return true;
    });

  const allowed: number[] = [];
  const add = (...ns: (number | undefined | null)[]) => ns.forEach((n) => { if (typeof n === 'number' && Number.isFinite(n)) allowed.push(n); });
  certified.forEach((f) => add(f.value));
  add(diagnostics.marginPct, diagnostics.discountRatePct, diagnostics.refundRatePct, diagnostics.returnRatePct, diagnostics.aov);
  for (const s of segments) add(s.total, s.groups, s.leader.value, s.second?.value, s.laggard.value, s.leaderSharePct, s.top3SharePct, s.leaderVsSecondPct, s.leaderVsLaggardX);
  for (const t of trends) add(t.points, t.first.value, t.last.value, t.changePct, t.peak.value, t.trough.value);
  for (const v of input.visuals || []) for (const r of v.rows.slice(0, 50)) for (const x of Object.values(r)) add(toNum(x));

  const findings: ExecutiveFinding[] = [];
  const actions: AISummaryAction[] = [];
  const net = cf('net_sales') || cf('net_sales_after_refunds') || cf('gross_sales');
  const orders = cf('valid_orders') || cf('total_orders');
  const aov = cf('avg_order_value');
  const profit = cf('gross_profit');
  const margin = cf('gross_margin_pct');
  const disc = cf('discount_amount');
  const gross = cf('gross_sales');
  const refunds = cf('refunds_total');
  const retRate = cf('return_rate');
  const lead = uniqueSegments[0];
  const lead2 = uniqueSegments.find((s) => s !== lead && s.dimension !== lead?.dimension);
  const trend = trends.sort((a, b) => b.points - a.points)[0];

  // --- Scale & revenue performance
  if (net) {
    const parts = [`${net.name} reached ${net.formatted}`];
    if (orders) parts.push(`across ${orders.formatted} ${orders.name.toLowerCase()}`);
    let text = `${parts.join(' ')}${aov ? `, an average order value of ${aov.formatted}` : ''}.`;
    if (lead)
      text += isHarmMeasure(lead.measureLabel)
        ? ` ${lead.leader.label} accounts for ${fmtPct(lead.leaderSharePct)} of ${lead.measureLabel.toLowerCase()}, so reductions there move the total most.`
        : ` ${lead.leader.label} is the largest ${lead.dimension.toLowerCase()} at ${fmtPct(lead.leaderSharePct)} of ${lead.measureLabel.toLowerCase()}, so overall performance moves with it.`;
    findings.push({ pillar: 'scale', title: 'Scale & revenue performance', text });
  } else if (lead) {
    findings.push({
      pillar: 'scale',
      title: 'Scale & revenue performance',
      text: `${lead.visual} totals ${fmtNum(lead.total)} in ${lead.measureLabel.toLowerCase()} across ${lead.groups} ${lead.dimension.toLowerCase()} groups; ${lead.leader.label} contributes ${fmtNum(lead.leader.value)} (${fmtPct(lead.leaderSharePct)}).`
    });
  }
  if (trend && trend.changePct !== null) {
    const dir = trend.changePct >= 0 ? 'rose' : 'fell';
    findings.push({
      pillar: trend.changePct < -5 ? 'risk' : 'scale',
      title: trend.changePct >= 0 ? 'Momentum over time' : 'Declining momentum',
      text: `${trend.measureLabel} ${dir} from ${fmtNum(trend.first.value)} in ${trend.first.label} to ${fmtNum(trend.last.value)} in ${trend.last.label} (${trend.changePct >= 0 ? '+' : ''}${fmtPct(trend.changePct)}). The peak was ${trend.peak.label} at ${fmtNum(trend.peak.value)} and the low ${trend.trough.label} at ${fmtNum(trend.trough.value)}, which bounds the range planning should assume.`
    });
  }

  // --- Profitability & margin health
  if (profit && margin) {
    findings.push({
      pillar: 'profitability',
      title: 'Profitability & margin health',
      text: `Gross profit is ${profit.formatted} at a ${margin.formatted} gross margin${net ? ` on ${net.formatted} ${net.name.toLowerCase()}` : ''}. ${diagnostics.marginPct !== undefined && diagnostics.marginPct < 25 ? 'That margin leaves little room for discounting or cost increases.' : 'Margin is healthy enough to fund targeted growth if discounting is kept in check.'}`
    });
  } else if (margin) {
    findings.push({ pillar: 'profitability', title: 'Profitability & margin health', text: `Gross margin stands at ${margin.formatted}.` });
  }
  const profitSeg = uniqueSegments.find((s) => s.pillar === 'profitability');
  if (profitSeg) {
    findings.push({
      pillar: 'profitability',
      title: `Profit pools by ${profitSeg.dimension.toLowerCase()}`,
      text: `${profitSeg.leader.label} generates ${fmtNum(profitSeg.leader.value)} of ${profitSeg.measureLabel.toLowerCase()} (${fmtPct(profitSeg.leaderSharePct)}), while ${profitSeg.laggard.label} contributes only ${fmtNum(profitSeg.laggard.value)}.`
    });
  }

  // --- Top drivers & concentration
  for (const s of [lead, lead2].filter((x): x is SegmentStat => Boolean(x))) {
    const gap = s.leaderVsLaggardX ? ` The leader is ${s.leaderVsLaggardX}x the smallest group, ${s.laggard.label} at ${fmtNum(s.laggard.value)}.` : '';
    const second = s.second ? ` ${s.second.label} follows at ${fmtNum(s.second.value)}${s.leaderVsSecondPct !== undefined ? `, with the leader ${fmtPct(s.leaderVsSecondPct)} ahead` : ''}.` : '';
    findings.push({
      pillar: 'drivers',
      title: `${s.leader.label} leads ${s.dimension.toLowerCase()}`,
      text: `${s.leader.label} leads ${s.visual} with ${fmtNum(s.leader.value)} (${fmtPct(s.leaderSharePct)} of ${fmtNum(s.total)}); the top 3 of ${s.groups} groups hold ${fmtPct(s.top3SharePct)}.${second}${gap}`
    });
  }

  // --- Risk, returns & leakage
  const risks: string[] = [];
  if (refunds && diagnostics.refundRatePct !== undefined) risks.push(`refunds of ${refunds.formatted} reverse ${fmtPct(diagnostics.refundRatePct)} of ${net ? net.name.toLowerCase() : 'net sales'}${retRate ? ` (order return rate ${retRate.formatted})` : ''}`);
  if (disc && gross && diagnostics.discountRatePct !== undefined) risks.push(`discounts of ${disc.formatted} give away ${fmtPct(diagnostics.discountRatePct)} of ${gross.formatted} gross sales`);
  if (lead && lead.leaderSharePct >= 50) risks.push(`${fmtPct(lead.leaderSharePct)} of ${lead.measureLabel.toLowerCase()} depends on a single ${lead.dimension.toLowerCase()} (${lead.leader.label})`);
  const riskSeg = uniqueSegments.find((s) => s.pillar === 'risk');
  if (riskSeg) risks.push(`${riskSeg.leader.label} accounts for ${fmtPct(riskSeg.leaderSharePct)} of ${riskSeg.measureLabel.toLowerCase()} (${fmtNum(riskSeg.leader.value)})`);
  if (risks.length > 0) {
    findings.push({ pillar: 'risk', title: 'Risk, returns & margin leakage', text: `${risks[0].charAt(0).toUpperCase()}${risks[0].slice(1)}${risks.length > 1 ? `; ${risks.slice(1).join('; ')}` : ''}.` });
  }

  // --- Action playbook (scored; most severe first)
  if (disc && gross && diagnostics.discountRatePct !== undefined) {
    const r = diagnostics.discountRatePct;
    actions.push({
      title: 'Tighten discount governance',
      priority: r >= 10 ? 'Critical' : r >= 5 ? 'High' : 'Monitor',
      owner: 'Pricing & Commercial',
      scope: lead ? `Discount bands across ${lead.dimension.toLowerCase()}s, starting with ${lead.leader.label}` : 'All discount bands',
      action: `Cap discretionary discounts and require approval above a set threshold, keeping deep discounts only where they demonstrably lift order size.`,
      steps: ['Band orders by discount depth and compare units, order value and margin per band', 'Set an approval threshold for the deepest band', 'Review the effect after one full sales cycle'],
      rationale: `Discounts total ${disc.formatted}, ${fmtPct(r)} of ${gross.formatted} gross sales.`,
      expectedImpact: `Every percentage point of discount recovered flows straight to gross profit${margin ? `, lifting the ${margin.formatted} margin` : ''}.`,
      kpi: 'Discount-to-gross-sales %'
    });
  }
  if (refunds && diagnostics.refundRatePct !== undefined) {
    const r = diagnostics.refundRatePct;
    actions.push({
      title: 'Cut refund and return leakage',
      priority: r >= 5 ? 'Critical' : r >= 2 ? 'High' : 'Monitor',
      owner: 'Operations & Fulfillment',
      scope: riskSeg ? `${riskSeg.leader.label} first (${fmtPct(riskSeg.leaderSharePct)} of ${riskSeg.measureLabel.toLowerCase()})` : 'Products and branches with above-average returns',
      action: 'Run a root-cause review of returns by product, branch and reason, and fix the top causes (quality, description accuracy, delivery damage).',
      steps: ['Rank products and branches by return rate', 'Classify return reasons for the top offenders', 'Assign a fix owner per cause and track weekly'],
      rationale: `Refunds of ${refunds.formatted} reverse ${fmtPct(r)} of ${net ? net.name.toLowerCase() : 'net sales'}${retRate ? `; the order return rate is ${retRate.formatted}` : ''}.`,
      expectedImpact: 'Recovered refunds convert directly into net revenue and protect customer trust.',
      kpi: 'Refund-to-net-sales % and order return rate'
    });
  }
  if (margin && diagnostics.marginPct !== undefined) {
    const m = diagnostics.marginPct;
    actions.push({
      title: m < 25 ? 'Rebuild gross margin' : 'Protect gross margin',
      priority: m < 20 ? 'Critical' : m < 30 ? 'High' : 'Strategic',
      owner: 'Finance',
      scope: profitSeg ? `Low-profit ${profitSeg.dimension.toLowerCase()}s such as ${profitSeg.laggard.label}` : 'Lowest-margin products and categories',
      action: 'Reprice or renegotiate cost on the lowest-margin lines and steer promotion toward higher-margin lines.',
      steps: ['List lines below the average margin', 'Renegotiate supplier cost or raise price on the weakest lines', 'Shift promotional slots to above-average-margin lines'],
      rationale: `Gross margin is ${margin.formatted}${profit ? ` on ${profit.formatted} gross profit` : ''}.`,
      expectedImpact: 'Higher margin per sale without needing more volume.',
      kpi: 'Gross margin %'
    });
  }
  if (lead && isHarmMeasure(lead.measureLabel)) {
    // More is worse: target the largest concentration to bring the total down.
    actions.push({
      title: `Target ${lead.leader.label} to cut ${lead.measureLabel.toLowerCase()}`,
      priority: lead.leaderSharePct >= 50 ? 'Critical' : 'High',
      owner: 'Operations & Safety',
      scope: `${lead.leader.label} (${lead.dimension})`,
      action: `Run a focused reduction programme on ${lead.leader.label}: find the conditions behind its ${lead.measureLabel.toLowerCase()} and apply targeted interventions there first.`,
      steps: [`Break ${lead.leader.label} down by time, location and conditions`, 'Pick the 2-3 interventions with the largest expected reduction', 'Track the share monthly against the previous year'],
      rationale: `${lead.leader.label} accounts for ${fmtNum(lead.leader.value)} (${fmtPct(lead.leaderSharePct)} of ${fmtNum(lead.total)} ${lead.measureLabel.toLowerCase()})${lead.groups > 3 ? `; the top 3 hold ${fmtPct(lead.top3SharePct)}` : ''}.`,
      expectedImpact: `The largest reduction in total ${lead.measureLabel.toLowerCase()} for the effort spent.`,
      kpi: `${lead.measureLabel} in ${lead.leader.label}`
    });
  } else if (lead) {
    actions.push({
      title: `Double down on ${lead.leader.label}`,
      priority: lead.leaderSharePct >= 50 ? 'High' : 'Strategic',
      owner: /region|branch|store|city|location/i.test(lead.dimension) ? 'Regional Operations' : 'Category Management',
      scope: `${lead.leader.label} (${lead.dimension})`,
      action: `Secure stock, staffing and marketing for ${lead.leader.label}, and replicate what works there in the next-largest ${lead.dimension.toLowerCase()}${lead.second ? `, ${lead.second.label}` : ''}.`,
      steps: ['Guarantee availability of top sellers in the leader', 'Document the leader’s pricing, assortment and promotion playbook', `Pilot that playbook in ${lead.second?.label ?? 'the #2 group'}`],
      rationale: `${lead.leader.label} delivers ${fmtNum(lead.leader.value)} (${fmtPct(lead.leaderSharePct)} of ${fmtNum(lead.total)} ${lead.measureLabel.toLowerCase()})${lead.groups > 3 ? `; the top 3 hold ${fmtPct(lead.top3SharePct)}` : ''}.`,
      expectedImpact: lead.leaderSharePct >= 50 ? 'Protects the majority revenue pool while reducing dependence on it.' : 'Compounds growth where demand is already proven.',
      kpi: `${lead.measureLabel} share by ${lead.dimension.toLowerCase()}`
    });
    if (lead.leaderVsLaggardX && lead.leaderVsLaggardX >= 3 && lead.groups >= 3) {
      actions.push({
        title: `Fix or rationalise ${lead.laggard.label}`,
        priority: 'Medium',
        owner: /region|branch|store|city|location/i.test(lead.dimension) ? 'Regional Operations' : 'Category Management',
        scope: `${lead.laggard.label} (${lead.dimension})`,
        action: `Set a one-quarter turnaround target for ${lead.laggard.label}; if it is missed, reallocate its budget and shelf space to stronger groups.`,
        steps: ['Diagnose demand, pricing and availability gaps', 'Agree a measurable target for the quarter', 'Reallocate resources if the target is missed'],
        rationale: `${lead.laggard.label} brings in ${fmtNum(lead.laggard.value)}, while the leader is ${lead.leaderVsLaggardX}x larger.`,
        expectedImpact: 'Frees budget from the weakest group for higher-return uses.',
        kpi: `${lead.measureLabel} of ${lead.laggard.label}`
      });
    }
  }
  if (trend && trend.changePct !== null && trend.changePct > 5 && isHarmMeasure(trend.measureLabel)) {
    actions.push({
      title: 'Reverse the rising trend',
      priority: trend.changePct >= 15 ? 'Critical' : 'High',
      owner: 'Operations & Safety',
      scope: `${trend.period} from ${trend.first.label} to ${trend.last.label}`,
      action: 'Find which segments drove the increase and act there before the next period closes.',
      steps: ['Compare the latest period with the low point by segment', 'Identify the segments with the largest rise', 'Deploy targeted measures and track weekly'],
      rationale: `${trend.measureLabel} moved from ${fmtNum(trend.first.value)} (${trend.first.label}) to ${fmtNum(trend.last.value)} (${trend.last.label}), +${fmtPct(trend.changePct)}.`,
      expectedImpact: `Bring ${trend.measureLabel.toLowerCase()} back toward the ${fmtNum(trend.trough.value)} low.`,
      kpi: `${trend.measureLabel} per ${trend.period.toLowerCase()}`
    });
  }
  if (trend && trend.changePct !== null && trend.changePct < -5 && !isHarmMeasure(trend.measureLabel)) {
    actions.push({
      title: 'Reverse the downward trend',
      priority: trend.changePct <= -15 ? 'Critical' : 'High',
      owner: 'Marketing',
      scope: `${trend.period} from ${trend.first.label} to ${trend.last.label}`,
      action: 'Find which segments drove the decline and launch targeted recovery campaigns there before the next period closes.',
      steps: ['Compare the latest period with the peak by segment', 'Identify the segments with the largest drop', 'Launch focused campaigns and track weekly'],
      rationale: `${trend.measureLabel} moved from ${fmtNum(trend.first.value)} (${trend.first.label}) to ${fmtNum(trend.last.value)} (${trend.last.label}), ${fmtPct(trend.changePct)}.`,
      expectedImpact: `Return ${trend.measureLabel.toLowerCase()} toward the ${fmtNum(trend.peak.value)} peak.`,
      kpi: `${trend.measureLabel} per ${trend.period.toLowerCase()}`
    });
  }
  if (aov && orders) {
    actions.push({
      title: 'Lift average order value',
      priority: 'Strategic',
      owner: 'Retention & CRM',
      scope: lead ? `Repeat customers in ${lead.leader.label}` : 'Repeat customers',
      action: 'Introduce bundles and tiered loyalty thresholds set just above the current average order value.',
      steps: ['Identify frequently co-purchased items', 'Set a loyalty threshold above the current AOV', 'A/B test bundles against single-item offers'],
      rationale: `Average order value is ${aov.formatted} across ${orders.formatted} ${orders.name.toLowerCase()}.`,
      expectedImpact: 'More revenue per order from the existing customer base.',
      kpi: 'Average order value'
    });
  }
  actions.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
  const topActions = actions.slice(0, 4);

  // --- Verdict: health, biggest win, biggest risk
  const verdictParts: string[] = [];
  if (net) verdictParts.push(`${net.name} reached ${net.formatted}${margin ? ` at a ${margin.formatted} gross margin` : ''}.`);
  else if (lead) verdictParts.push(`${lead.visual} totals ${fmtNum(lead.total)}.`);
  if (lead)
    verdictParts.push(
      isHarmMeasure(lead.measureLabel)
        ? `The largest concentration is ${lead.leader.label}, with ${fmtPct(lead.leaderSharePct)} of ${lead.measureLabel.toLowerCase()}.`
        : `The biggest strength is ${lead.leader.label}, with ${fmtPct(lead.leaderSharePct)} of ${lead.measureLabel.toLowerCase()}.`
    );
  const critical = topActions.find((a) => a.priority === 'Critical' || a.priority === 'High');
  if (critical) verdictParts.push(`The most urgent issue (${critical.title.toLowerCase()}): ${critical.rationale}`);
  const verdict = verdictParts.join(' ') || `Verified results for ${input.title} are summarised below.`;
  const headline = net
    ? `${net.name} reached ${net.formatted}${margin ? ` with a ${margin.formatted} gross margin` : ''}`
    : lead
      ? `${lead.leader.label} leads with ${fmtPct(lead.leaderSharePct)} of ${lead.measureLabel.toLowerCase()}`
      : `Key takeaways for ${input.title}`;

  const kpis = certifiedKpis(certified);
  if (kpis.length === 0) {
    for (const v of input.visuals || []) {
      if (v.rows.length !== 1) continue;
      const n = numericColumns(v)[0];
      const val = n ? toNum(v.rows[0][n]) : null;
      if (val !== null) kpis.push({ label: v.title, value: fmtNum(val), kind: kpiKind(n!, v.title) });
      if (kpis.length >= 10) break;
    }
  }

  const factSheet = [
    ...certified.filter((f) => !HIDDEN_KPI(f)).map((f) => `Certified ${f.name}: ${f.formatted}`),
    ...(diagnostics.marginPct !== undefined ? [`Gross margin %: ${fmtPct(diagnostics.marginPct)}`] : []),
    ...(diagnostics.discountRatePct !== undefined ? [`Discounts as % of gross sales: ${fmtPct(diagnostics.discountRatePct)}`] : []),
    ...(diagnostics.refundRatePct !== undefined ? [`Refunds as % of net sales: ${fmtPct(diagnostics.refundRatePct)}`] : []),
    ...uniqueSegments.slice(0, 6).map(
      (s) =>
        `${s.visual}: ${s.groups} ${s.dimension} groups, total ${fmtNum(s.total)} ${s.measureLabel}; leader ${s.leader.label} ${fmtNum(s.leader.value)} (${fmtPct(s.leaderSharePct)})${s.second ? `; #2 ${s.second.label} ${fmtNum(s.second.value)}` : ''}; laggard ${s.laggard.label} ${fmtNum(s.laggard.value)}; top-3 share ${fmtPct(s.top3SharePct)}${s.leaderVsLaggardX ? `; leader/laggard ${s.leaderVsLaggardX}x` : ''}`
    ),
    ...trends.slice(0, 3).map(
      (t) => `${t.visual}: ${t.measureLabel} from ${fmtNum(t.first.value)} (${t.first.label}) to ${fmtNum(t.last.value)} (${t.last.label})${t.changePct !== null ? `, ${t.changePct >= 0 ? '+' : ''}${fmtPct(t.changePct)}` : ''}; peak ${t.peak.label} ${fmtNum(t.peak.value)}; low ${t.trough.label} ${fmtNum(t.trough.value)}`
    )
  ];

  return { headline, verdict, findings: findings.slice(0, 6), actions: topActions, kpis, segments: uniqueSegments, trends, diagnostics, allowedNumbers: allowed, factSheet };
}

// ----------------------------------------------------------------------------
// Normalising model output (plain text, enums, limits, no UI advice)
// ----------------------------------------------------------------------------

const PILLARS: InsightPillar[] = ['scale', 'profitability', 'drivers', 'risk'];
const PRIORITIES: AISummaryAction['priority'][] = ['Critical', 'High', 'Medium', 'Strategic', 'Monitor'];

export function normalizeFindings(raw: unknown, max = 6): ExecutiveFinding[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((f) => {
      const o = (f || {}) as Record<string, unknown>;
      const pillar = PILLARS.includes(String(o.pillar) as InsightPillar) ? (String(o.pillar) as InsightPillar) : 'drivers';
      return { pillar, title: stripMarkdown(o.title).slice(0, 90), text: stripMarkdown(o.text).slice(0, 600) };
    })
    .filter((f) => f.text.length > 20 && !isGenericUiAdvice(f.text))
    .slice(0, max);
}

export function normalizeActions(raw: unknown, max = 4): AISummaryAction[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((a) => {
      const o = (a || {}) as Record<string, unknown>;
      const priority = PRIORITIES.find((p) => p.toLowerCase() === String(o.priority || '').toLowerCase()) ?? 'Medium';
      const steps = Array.isArray(o.steps) ? o.steps.map((s) => stripMarkdown(s).slice(0, 200)).filter(Boolean).slice(0, 5) : undefined;
      return {
        title: stripMarkdown(o.title).slice(0, 80),
        priority,
        owner: o.owner ? stripMarkdown(o.owner).slice(0, 60) : undefined,
        scope: o.scope ? stripMarkdown(o.scope).slice(0, 160) : undefined,
        action: stripMarkdown(o.action).slice(0, 500),
        steps,
        rationale: stripMarkdown(o.evidence ?? o.rationale).slice(0, 400),
        expectedImpact: o.expectedImpact ? stripMarkdown(o.expectedImpact).slice(0, 300) : undefined,
        kpi: o.kpi ? stripMarkdown(o.kpi).slice(0, 120) : undefined
      } satisfies AISummaryAction;
    })
    .filter((a) => a.title && a.action.length > 15 && a.rationale && !isGenericUiAdvice(`${a.title} ${a.action}`))
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
    .slice(0, max);
}

/** All plain text of a brief (for number validation). */
export function briefText(b: { headline?: string; verdict?: string; findings?: ExecutiveFinding[]; actions?: AISummaryAction[] }): string {
  return [
    b.headline,
    b.verdict,
    ...(b.findings || []).flatMap((f) => [f.title, f.text]),
    ...(b.actions || []).flatMap((a) => [a.title, a.scope, a.action, ...(a.steps || []), a.rationale, a.expectedImpact, a.kpi])
  ]
    .filter(Boolean)
    .join(' \n ');
}

/** Legacy flat bullets for older clients. */
export function findingsToBullets(findings: ExecutiveFinding[]): string[] {
  const label: Record<InsightPillar, string> = { scale: 'Performance & Scale', profitability: 'Profitability & Efficiency', drivers: 'Concentration & Top Drivers', risk: 'Risk, Returns & Leakage' };
  return findings.map((f) => `${label[f.pillar]}: ${f.text}`);
}
