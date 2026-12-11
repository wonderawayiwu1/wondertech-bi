// ============================================================================
// Problem statement generator: when a client hands over data with no brief, profile every table and column
// and write the brief a client would have written: background, problem, objectives, KPIs with formulas,
// a full question bank, predictive tasks and page-by-page dashboard requirements.
//
// The data-grounded parts (inventory, KPIs, questions, predictions, dashboards) are built here from the real
// schema, so they only ever name columns that exist and work with no AI configured. When an AI provider is
// configured it adds the client narrative (background, problem, objectives, stakeholders, hypotheses, risks);
// its answer is validated and discarded if unusable. The "DASHBOARD n:" sections are the format Autopilot
// splits into report pages.
// ============================================================================
import type { ColumnProfile, TableRelationship, TableSchema } from '@wondertech/shared';
import { getAllTableSchemas, isUsableRelationship, pickFactTable, quoteIdent, runRawSql } from './duckdb.js';
import { store } from './store.js';
import { callOpenAICompatible, isLLMActive, providerLabel } from './aiAnalyst.js';

export interface GeneratedProblemStatement {
  statement: string;
  title: string;
  domain: string;
  dashboards: number;
  questions: number;
  tables: number;
  usedAI: boolean;
  provider: string;
  note?: string;
}

type Role = 'id' | 'measure' | 'period' | 'date' | 'dimension' | 'geo' | 'target' | 'text' | 'flag' | 'other';

/** A column named after a year or a date ("2014", "_2015", "20150501"): one column per period (wide layout). */
const PERIOD_COL_RE = /^_?((19|20)\d{2})((0[1-9]|1[0-2])(\d{2})?)?$/;
const periodLabel = (name: string) => {
  const m = name.match(PERIOD_COL_RE);
  if (!m) return name;
  const y = m[1];
  const mo = m[4];
  return mo ? `${y}-${mo}` : y;
};
const plural = (s: string) => (/s$/i.test(s) ? s : /y$/i.test(s) && !/[aeiou]y$/i.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`);
const entity = (label: string) => label.replace(/\s+(Id|Key|Index|Number|No|Code)$/i, '').replace(/\s+Name\s+Index$/i, '');

interface ColInfo {
  table: string;
  name: string;
  label: string;
  type: string;
  role: Role;
  distinct: number;
  nullPct: number;
  min?: string;
  max?: string;
  top?: { value: string; count: number }[];
}

interface TableInfo {
  name: string;
  label: string;
  rows: number;
  cols: ColInfo[];
  dateRange?: { col: string; from: string; to: string };
}

const pretty = (n: string) =>
  n
    .replace(/^_+/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (l) => l.toUpperCase());

const ID_RE = /(^id$|_id$|^.*_key$|_no$|_number$|^.*_code$|_index$|^index$|^row_?key$|^uuid$|^guid$|^sku$)/i;
const GEO_RE = /(country|state|region|city|province|territory|county|district|zone|location|market|area|constituency|postcode|continent)/i;
const TARGET_RE = /(status|churn|default|outcome|result|approved|approval|fraud|label|target|class|severity|risk|grade|attrition|converted|won|lost|survived|passed|flag)/i;
const TEXT_RE = /(comment|note|remark|description|memo|feedback|review|address|email|phone|url|name$)/i;
const BOOL_TYPE_RE = /BOOL/i;

const DOMAINS: { name: string; words: RegExp; industry: string; stakeholders: string[] }[] = [
  { name: 'Sales & Revenue Performance', industry: 'Retail / Distribution', words: /(order|sales|revenue|product|customer|quantity|unit_price|discount|profit|channel|warehouse|sku)/gi, stakeholders: ['Chief Commercial Officer', 'Head of Sales', 'Finance Controller', 'Supply Chain Manager'] },
  { name: 'Financial Reporting & Performance', industry: 'Corporate Finance', words: /(balance|cash|expense|income|budget|ledger|account|liabilit|asset|equity|depreciation|invoice|clearing|due_date)/gi, stakeholders: ['Chief Financial Officer', 'Financial Controller', 'Treasury Manager', 'Board / Audit Committee'] },
  { name: 'Lending & Credit Risk', industry: 'Banking / Lending', words: /(loan|interest|int_rate|installment|dti|emp_length|annual_income|credit|borrower|term|purpose|grade|default)/gi, stakeholders: ['Chief Risk Officer', 'Head of Lending', 'Credit Committee', 'Collections Manager'] },
  { name: 'Workforce & HR Analytics', industry: 'Human Resources', words: /(employee|salary|department|hire|attrition|tenure|job|manager|performance|leave)/gi, stakeholders: ['Chief People Officer', 'HR Business Partners', 'Department Heads'] },
  { name: 'Healthcare & Patient Analytics', industry: 'Healthcare', words: /(patient|diagnos|hospital|admission|discharge|treatment|doctor|ward|readmission)/gi, stakeholders: ['Medical Director', 'Hospital Administrator', 'Quality & Safety Lead'] },
  { name: 'Marketing & Campaign Performance', industry: 'Marketing', words: /(campaign|click|impression|ctr|conversion|lead|spend|cpc|channel|ad_|audience)/gi, stakeholders: ['Chief Marketing Officer', 'Performance Marketing Lead', 'Growth Analyst'] },
  { name: 'Logistics & Operations', industry: 'Logistics', words: /(shipment|delivery|warehouse|freight|carrier|dispatch|route|transit|inventory|stock)/gi, stakeholders: ['Head of Operations', 'Logistics Manager', 'Warehouse Lead'] },
  { name: 'Road Safety & Incident Analysis', industry: 'Public Sector / Transport', words: /(accident|casualt|vehicle|road|junction|light_condition|weather|severity|speed_limit)/gi, stakeholders: ['Transport Authority', 'Road Safety Unit', 'Police / Emergency Services', 'Policy Makers'] },
  { name: 'Election & Voting Analysis', industry: 'Public Sector / Elections', words: /(vote|party|candidate|constituency|election|seat|turnout|alliance)/gi, stakeholders: ['Election Commission', 'Party Strategists', 'Policy Researchers', 'Media Analysts'] },
  { name: 'Personal / Household Spending', industry: 'Personal Finance', words: /(spend|cost|item|purchase|grocer|restaurant|rent|bill|expense)/gi, stakeholders: ['Account Owner', 'Household Budget Planner'] },
  { name: 'Education & Student Performance', industry: 'Education', words: /(student|score|exam|school|course|teacher|attendance|grade|enrol)/gi, stakeholders: ['Head of School', 'Academic Director', 'Education Ministry'] }
];

function classify(table: TableSchema, c: ColumnProfile): Role {
  const n = c.name.toLowerCase();
  const rows = Math.max(1, table.rowCount);
  if (c.semanticType === 'date' || /^(DATE|TIMESTAMP)/i.test(c.type)) return 'date';
  if (BOOL_TYPE_RE.test(c.type) || c.semanticType === 'boolean') return 'flag';
  if (PERIOD_COL_RE.test(c.name) && /(INT|DOUBLE|DECIMAL|FLOAT|NUMERIC|REAL)/i.test(c.type)) return 'period';
  if (GEO_RE.test(n) && /VARCHAR|TEXT/i.test(c.type) && c.distinctCount >= 2) return 'geo';
  if (c.isMeasure) return 'measure';
  if (ID_RE.test(n) && (c.distinctCount > rows * 0.3 || /_id$|_key$|^id$/.test(n))) return 'id';
  if (c.semanticType === 'id') return 'id';
  if (TEXT_RE.test(n) && c.distinctCount > Math.min(50, rows * 0.3)) return 'text';
  if ((c.semanticType === 'categorical' || c.semanticType === 'text') && c.distinctCount >= 2) {
    if (TARGET_RE.test(n) && c.distinctCount <= 8) return 'target';
    if (GEO_RE.test(n)) return 'geo';
    if (c.distinctCount <= 250) return 'dimension';
    return 'text';
  }
  if (c.semanticType === 'numeric' && c.distinctCount <= 12 && TARGET_RE.test(n)) return 'target';
  return 'other';
}

async function profileWorkspace(workspaceId: string): Promise<{ tables: TableInfo[]; rels: TableRelationship[] }> {
  const schemas = (await getAllTableSchemas(workspaceId)).filter(
    (t) => !/(_quarantine$|^s_\d|^__?wt_|^dim_date$)/i.test(t.name) && t.rowCount > 0
  );
  const tables: TableInfo[] = [];
  for (const t of schemas.slice(0, 30)) {
    const qt = quoteIdent(t.name);
    const cols: ColInfo[] = [];
    for (const c of t.columns) {
      if (c.nullPercent === 100) continue;
      const role = classify(t, c);
      const info: ColInfo = {
        table: t.name,
        name: c.name,
        label: pretty(c.name),
        type: c.type,
        role,
        distinct: c.distinctCount,
        nullPct: c.nullPercent,
        min: c.min === undefined || c.min === null ? undefined : String(c.min),
        max: c.max === undefined || c.max === null ? undefined : String(c.max)
      };
      cols.push(info);
    }
    // Top values of the categorical columns (what a client would mention: "our channels are Wholesale, Export...")
    for (const c of cols.filter((x) => (x.role === 'dimension' || x.role === 'geo' || x.role === 'target' || x.role === 'flag') && x.distinct <= 60).slice(0, 14)) {
      try {
        const r = await runRawSql(
          workspaceId,
          `SELECT CAST(${quoteIdent(c.name)} AS VARCHAR) AS v, COUNT(*) AS n FROM ${qt} WHERE ${quoteIdent(c.name)} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 6`
        );
        c.top = r.rows.map((row) => ({ value: String(row.v), count: Number(row.n) }));
      } catch {
        // optional detail
      }
    }
    const dateCol = cols.find((c) => c.role === 'date');
    let dateRange: TableInfo['dateRange'];
    if (dateCol) {
      try {
        const r = await runRawSql(workspaceId, `SELECT CAST(MIN(TRY_CAST(${quoteIdent(dateCol.name)} AS DATE)) AS VARCHAR) AS lo, CAST(MAX(TRY_CAST(${quoteIdent(dateCol.name)} AS DATE)) AS VARCHAR) AS hi FROM ${qt}`);
        if (r.rows[0]?.lo) dateRange = { col: dateCol.name, from: String(r.rows[0].lo), to: String(r.rows[0].hi) };
      } catch {
        // optional detail
      }
    }
    tables.push({ name: t.name, label: pretty(t.name.replace(/^.*?_data_/, '')), rows: t.rowCount, cols, dateRange });
  }
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  return { tables, rels };
}

function detectDomain(tables: TableInfo[]): (typeof DOMAINS)[number] | null {
  const text = tables.map((t) => `${t.name} ${t.cols.map((c) => c.name).join(' ')}`).join(' ').toLowerCase();
  let best: (typeof DOMAINS)[number] | null = null;
  let bestScore = 1;
  for (const d of DOMAINS) {
    const score = (text.match(d.words) || []).length;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

const fmtTop = (c: ColInfo, n = 5) => (c.top && c.top.length ? c.top.slice(0, n).map((t) => t.value.trim()).join(', ') : '');
const ref = (c: ColInfo) => `${c.label} (\`${c.table}.${c.name}\`)`;

interface Draft {
  title: string;
  domain: string;
  industry: string;
  stakeholders: string[];
  factTable: TableInfo;
  mainMeasures: ColInfo[];
  inventory: string[];
  kpis: string[];
  questions: { theme: string; items: string[] }[];
  predictive: string[];
  dashboards: { title: string; lines: string[] }[];
  quality: string[];
  assumptions: string[];
}

/** Per-unit measures (price, rate, score) are averaged; summing them is meaningless. */
const isPerUnit = (name: string) =>
  /(^|_)(dti|ltv|apr|_acc|acc|accounts|tenure|emp_length|age|score|rating)$/i.test(name) ||
  (!/(^_?total_|_total$|^_?sum_)/i.test(name) && /(unit_|price|rate|pct|percent|ratio|score|rating|avg|average|(^|_)age$|per_|margin_pct)/i.test(name));

/** Headline measure ranking: the amount the business is about, before secondary money fields. */
const MEASURE_PRIORITY = [/line_total|revenue|sales(_amount)?$|gmv/i, /loan_amount|funded|principal/i, /(^|_)amount$|(^|_)value$|total_payment|spend/i, /profit|margin/i, /cost|expense/i, /payment|installment/i, /qty|quantity|units|volume/i, /price/i, /income|salary|balance/i];
const measureRank = (name: string) => {
  const i = MEASURE_PRIORITY.findIndex((re) => re.test(name));
  return i < 0 ? MEASURE_PRIORITY.length : i;
};
/** The outcome value worth a rate (Charged Off, Default, Fatal, Yes); otherwise the rarest category. */
const EVENT_RE = /(charged|default|fail|churn|fraud|^yes$|^true$|^1$|bad|lost|fatal|serious|reject|declin|cancel|overdue|late|attrit|left|dead|died|positive)/i;

/** "2014–2018, 5 periods" when a table stores one column per period. */
const periodSpan = (t: TableInfo) => {
  const p = t.cols.filter((c) => c.role === 'period');
  return p.length >= 3 ? `${periodLabel(p[0].name)}–${periodLabel(p[p.length - 1].name)}, ${p.length} periods` : '';
};

/**
 * The main (fact) table: the one with events over time. A table with dates and measures beats a small wide
 * summary sheet that merely has many numeric columns.
 */
function chooseFact(tables: TableInfo[], hinted?: string): TableInfo {
  const score = (t: TableInfo) => {
    const measures = t.cols.filter((c) => c.role === 'measure').length;
    const hasDate = t.cols.some((c) => c.role === 'date');
    return Math.log10(Math.max(10, t.rows)) * 2 + (hasDate ? 3 : 0) + Math.min(measures, 4) + (t.name === hinted ? 0.5 : 0);
  };
  return [...tables].sort((a, b) => score(b) - score(a))[0];
}

/** Links a client would expect (customer_name_index -> customers.customer_index) that share no column name. */
async function inferLinks(workspaceId: string, tables: TableInfo[], rels: TableRelationship[]): Promise<{ from: ColInfo; to: ColInfo; pct: number }[]> {
  const out: { from: ColInfo; to: ColInfo; pct: number }[] = [];
  const stem = (s: string) => s.toLowerCase().replace(/^.*?_data_/, '').replace(/(ies)$/, 'y').replace(/s$/, '');
  for (const t of tables) {
    for (const c of t.cols.filter((x) => (x.role === 'id' || x.role === 'other' || x.role === 'measure') && /(index|_id|_key|_code|_no)$/i.test(x.name))) {
      for (const d of tables) {
        if (d === t || d.rows >= t.rows) continue;
        const ds = stem(d.name);
        if (!ds || !c.name.toLowerCase().includes(ds.split('_').pop() || '~')) continue;
        if (rels.some((r) => (r.fromTable === t.name && r.fromColumn === c.name) || (r.toTable === t.name && r.toColumn === c.name))) continue;
        const key = d.cols.find((k) => (k.role === 'id' || k.role === 'other') && /(^index$|index$|_id$|^id$|_key$|_code$)/i.test(k.name) && k.distinct >= d.rows * 0.95);
        if (!key) continue;
        try {
          const r = await runRawSql(
            workspaceId,
            `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE CAST(f.${quoteIdent(c.name)} AS VARCHAR) IN (SELECT CAST(${quoteIdent(key.name)} AS VARCHAR) FROM ${quoteIdent(d.name)})) AS hit FROM ${quoteIdent(t.name)} f WHERE f.${quoteIdent(c.name)} IS NOT NULL`
          );
          const n = Number(r.rows[0]?.n ?? 0);
          const pct = n ? Math.round((Number(r.rows[0]?.hit ?? 0) / n) * 1000) / 10 : 0;
          if (pct >= 95) out.push({ from: c, to: key, pct });
        } catch {
          // skip
        }
      }
    }
  }
  return out;
}

function buildDraft(workspaceName: string, tables: TableInfo[], rels: TableRelationship[], factName: string | undefined, links: { from: ColInfo; to: ColInfo; pct: number }[] = []): Draft {
  const domainDef = detectDomain(tables);
  const domain = domainDef?.name || 'Operational Performance';
  const fact = chooseFact(tables, factName);
  const others = tables.filter((t) => t !== fact);
  const byRole = (t: TableInfo, r: Role) => t.cols.filter((c) => c.role === r);
  const measures = byRole(fact, 'measure');
  const aggOf = (c: ColInfo) => (isPerUnit(c.name) ? 'Average' : 'Total');
  const kpiName = (c: ColInfo) => (/^total\b/i.test(c.label) && !isPerUnit(c.name) ? c.label : `${aggOf(c)} ${c.label}`);
  const fnOf = (c: ColInfo) => (isPerUnit(c.name) ? 'AVG' : 'SUM');
  // Attributes reachable through links (e.g. Customer Names, Territory) are slicers a client would ask for.
  const linkedAttrs = links
    .filter((l) => l.from.table === fact.name)
    .flatMap((l) =>
      (tables.find((t) => t.name === l.to.table)?.cols || [])
        // Descriptive columns of the linked table (names, cities, territories), never its own key.
        .filter((c) => c.name !== l.to.name && /VARCHAR|TEXT/i.test(c.type) && (c.role === 'dimension' || c.role === 'geo' || c.role === 'text' || (c.role === 'id' && !ID_RE.test(c.name))))
        .slice(0, 2)
        .map((c) => ({ ...c, role: (c.role === 'id' || c.role === 'text' ? 'dimension' : c.role) as Role }))
    );
  const money = measures.filter((c) => /(price|revenue|sales|amount|cost|total|value|profit|spend|income|payment|balance|salary|fee|budget|loan|funded)/i.test(c.name));
  const additiveFirst = (a: ColInfo, b: ColInfo) => Number(isPerUnit(a.name)) - Number(isPerUnit(b.name)) || measureRank(a.name) - measureRank(b.name);
  const mainMeasures = [...[...money].sort(additiveFirst), ...measures.filter((c) => !money.includes(c)).sort(additiveFirst)].slice(0, 6);
  const m1 = mainMeasures.find((c) => !isPerUnit(c.name)) || mainMeasures[0];
  const via = (c: ColInfo) => {
    const l = links.find((x) => x.to.table === c.table && x.from.table === fact.name);
    return l ? ` (via \`${l.from.name}\` → \`${c.table}\`)` : '';
  };
  const dims = [...byRole(fact, 'dimension'), ...linkedAttrs.filter((c) => c.role === 'dimension' && c.distinct <= 60)].sort((a, b) => a.distinct - b.distinct);
  const geos = [...byRole(fact, 'geo'), ...linkedAttrs.filter((c) => c.role === 'geo')];
  const targets = byRole(fact, 'target');
  const flags = byRole(fact, 'flag');
  // Business identifiers only: a row number (row_key / row_id, added by the app or the source) is not an entity
  // a client counts, so it never becomes a "Unique Row Key" KPI.
  const ids = byRole(fact, 'id').filter((c) => !/^(row_?(key|id|no|num|number|index)|index|sk|surrogate_key)$/i.test(c.name));
  const dateCol = byRole(fact, 'date')[0];
  const period = fact.dateRange ? `${fact.dateRange.from} to ${fact.dateRange.to}` : '';
  const title = `${workspaceName.replace(/\b\w/g, (l) => l.toUpperCase())} — ${domain.replace(/\s+Analysis$/i, '')} Analysis`;

  // ---------- Data inventory ----------
  const inventory: string[] = [];
  for (const t of tables) {
    const roleList = (r: Role) => t.cols.filter((c) => c.role === r).map((c) => c.label);
    const parts = [
      `**${t.label}** (\`${t.name}\`): ${t.rows.toLocaleString()} rows, ${t.cols.length} columns${t.dateRange ? `, covering ${t.dateRange.from} to ${t.dateRange.to}` : ''}.`,
      roleList('measure').length ? `Measures: ${roleList('measure').join(', ')}.` : '',
      roleList('dimension').length || roleList('geo').length ? `Attributes: ${[...roleList('dimension'), ...roleList('geo')].join(', ')}.` : '',
      roleList('target').length ? `Outcome fields: ${roleList('target').join(', ')}.` : '',
      roleList('id').length ? `Identifiers: ${roleList('id').join(', ')}.` : '',
      roleList('date').length ? `Dates: ${roleList('date').join(', ')}.` : '',
      periodSpan(t) ? `Wide layout: one column per period (${periodSpan(t)}); unpivot to period/value rows to analyse it as a time series.` : ''
    ].filter(Boolean);
    inventory.push(parts.join(' '));
  }
  for (const r of rels.slice(0, 12)) inventory.push(`Link: \`${r.fromTable}.${r.fromColumn}\` → \`${r.toTable}.${r.toColumn}\` (${r.cardinality}).`);
  for (const l of links.slice(0, 12)) inventory.push(`Link (inferred, ${l.pct}% of values match; confirm in Data Studio): \`${l.from.table}.${l.from.name}\` → \`${l.to.table}.${l.to.name}\`.`);

  // ---------- KPIs ----------
  const kpis: string[] = [];
  kpis.push(`**Total Records** = COUNT(*) of \`${fact.name}\` — the volume of ${pretty(fact.name).toLowerCase()} in scope.`);
  for (const m of mainMeasures) {
    kpis.push(
      isPerUnit(m.name)
        ? `**Average ${m.label}** = AVG(\`${m.name}\`) (a per-unit value: averaged, never summed); also report median, minimum and maximum.`
        : `**${kpiName(m)}** = SUM(\`${m.name}\`); **Average ${m.label} per record** = AVG(\`${m.name}\`); also report median, minimum and maximum.`
    );
  }
  for (const id of ids.slice(0, 3)) kpis.push(`**Unique ${plural(entity(id.label))}** = COUNT(DISTINCT \`${id.name}\`).`);
  const rev = mainMeasures.find((c) => /(revenue|sales|line_total|amount|total)/i.test(c.name));
  const cost = mainMeasures.find((c) => c !== rev && /cost/i.test(c.name));
  const qty = mainMeasures.find((c) => /(qty|quantity|units)/i.test(c.name));
  if (rev && cost) kpis.push(`**Gross Margin** = SUM(\`${rev.name}\`) − SUM(\`${cost.name}\`); **Margin %** = margin ÷ SUM(\`${rev.name}\`).`);
  if (rev && qty) kpis.push(`**Average Selling Price** = SUM(\`${rev.name}\`) ÷ SUM(\`${qty.name}\`).`);
  if (rev && ids[0]) kpis.push(`**Average Value per ${ids[0].label.replace(/ (Id|Key|Number|No)$/i, '')}** = SUM(\`${rev.name}\`) ÷ COUNT(DISTINCT \`${ids[0].name}\`).`);
  for (const t of targets.slice(0, 2)) {
    const event = t.top?.find((x) => EVENT_RE.test(x.value.trim()))?.value;
    if (event) kpis.push(`**${pretty(event.trim())} Rate** = share of records where \`${t.name}\` = '${event}' (also track every ${t.label}: ${fmtTop(t, 6)}).`);
    else kpis.push(`**${t.label} Mix** = count and share of records in each ${t.label} (${fmtTop(t, 6)}), and how the mix changes over time.`);
  }
  if (dateCol && m1) kpis.push(`**Period-over-Period Growth** of ${m1.label}: month-on-month and year-on-year % change by \`${dateCol.name}\`.`);
  for (const t of others.slice(0, 8)) {
    const om = t.cols.filter((c) => c.role === 'measure').slice(0, 2);
    for (const m of om) kpis.push(`**${t.label}: ${aggOf(m)} ${m.label}** = ${fnOf(m)}(\`${t.name}.${m.name}\`).`);
    const span = periodSpan(t);
    const firstDim = t.cols.find((c) => c.role === 'dimension');
    if (span) kpis.push(`**${t.label}: value per period** (${span}) by ${firstDim ? firstDim.label : 'row'}, with period-on-period change % and compound annual growth rate (CAGR) from first to last period.`);
  }

  // ---------- Question bank ----------
  const questions: { theme: string; items: string[] }[] = [];
  const q = (theme: string, items: string[]) => {
    const clean = items.filter(Boolean);
    if (clean.length) questions.push({ theme, items: clean });
  };
  q('Overall performance', [
    `What are the overall totals and averages of ${mainMeasures.map((m) => m.label).join(', ') || 'the key measures'} across all ${fact.rows.toLocaleString()} records${period ? ` (${period})` : ''}?`,
    m1 ? `How is ${m1.label} distributed: what are the median, typical range and extreme values?` : '',
    ids[0] ? `How many unique ${ids.map((i) => i.label).join(' / ')} are there, and how much does each contribute on average?` : ''
  ]);
  if (dateCol && m1) {
    q('Trends, growth & seasonality', [
      `How has ${mainMeasures.slice(0, 3).map((m) => m.label).join(', ')} moved month by month and year by year over ${dateCol.label}?`,
      `Which months, quarters and days of the week are the strongest and weakest, and is there a repeating seasonal pattern?`,
      `What is the month-on-month and year-on-year growth rate, and where were the sharpest spikes and drops?`,
      `Is performance accelerating, flat or declining over the latest periods?`
    ]);
  }
  q(
    'Segment & driver analysis',
    dims.slice(0, 6).map((d) => `Which ${d.label} values${d.top?.length ? ` (e.g. ${fmtTop(d, 4)})` : ''} contribute most and least to ${m1 ? m1.label : 'record volume'}, and how does the average per record differ between them?`).concat(
      dims.length >= 2 ? [`How do ${dims[0].label} and ${dims[1].label} interact: which combinations perform best and worst?`] : []
    )
  );
  if (geos.length) {
    q('Geography', [
      `Which ${geos.map((g) => g.label).join(' / ')} lead and lag on ${m1 ? m1.label : 'volume'}, and how concentrated is performance geographically?`,
      dateCol ? `Are some locations growing while others decline over time?` : ''
    ]);
  }
  for (const t of targets.slice(0, 2)) {
    q(`${t.label} analysis`, [
      `What share of records falls into each ${t.label} category (${fmtTop(t, 6)})?`,
      ...dims.slice(0, 4).map((d) => `How does the ${t.label} mix vary by ${d.label}?`),
      mainMeasures.length ? `How do ${mainMeasures.slice(0, 2).map((m) => m.label).join(' and ')} differ between ${t.label} groups?` : '',
      dateCol ? `How has the ${t.label} rate changed over time?` : ''
    ]);
  }
  if (flags.length) q('Flags & conditions', flags.slice(0, 4).map((f) => `How do records with ${f.label} = true compare with the rest${m1 ? ` on ${m1.label}` : ''}?`));
  if (m1) {
    q('Distribution, outliers & concentration', [
      `How many records fall into each ${m1.label} band (low, medium, high), and what share of the total does each band represent?`,
      `Which individual records are unusually large or small for ${m1.label}, and do they share a common ${dims[0]?.label || 'attribute'}?`,
      dims[0] ? `Does a small share of ${dims[0].label} values (top 20%) account for most of ${m1.label} (Pareto / concentration risk)?` : ''
    ]);
  }
  if (mainMeasures.length >= 2) {
    q('Relationships between measures', [
      `How strongly are ${mainMeasures.slice(0, 4).map((m) => m.label).join(', ')} related to each other (correlation), and which move together?`,
      rev && cost ? `Where is margin being lost: which segments have high ${rev.label} but disproportionately high ${cost.label}?` : ''
    ]);
  }
  for (const t of others.slice(0, 10)) {
    const om = t.cols.filter((c) => c.role === 'measure');
    const od = t.cols.filter((c) => c.role === 'dimension' || c.role === 'geo' || c.role === 'target');
    const span = periodSpan(t);
    const linkTo = links.find((l) => l.to.table === t.name);
    const linked = Boolean(linkTo) || rels.some((r) => r.fromTable === t.name || r.toTable === t.name);
    const items = [
      om.length ? `What are the totals and trend of ${om.slice(0, 4).map((m) => m.label).join(', ')} in ${t.label}?` : '',
      od.length && om.length ? `How is ${om[0].label} split by ${od.slice(0, 2).map((d) => d.label).join(' and ')}?` : '',
      span ? `How did each ${od[0]?.label || 'line'} change across ${span.split(',')[0]}: which grew or shrank fastest (period-on-period % and CAGR)?` : '',
      span && od.length ? `What share of the total does each ${od[0].label} represent in the first and the last period, and how has the mix shifted?` : '',
      linkTo && m1 ? `Which ${t.cols.filter((c) => c.role === 'dimension' || c.role === 'geo' || c.role === 'text').slice(0, 2).map((c) => c.label).join(' / ') || t.label} contribute most to ${m1.label} (join via \`${linkTo.from.name}\`)?` : '',
      !om.length && !span && !linkTo ? `What does ${t.label} define (lookup / mapping / template), and how should it be used with the other tables?` : '',
      linked && !linkTo ? `How does ${t.label} change the picture when joined to ${pretty(fact.name)}?` : ''
    ];
    q(`${t.label}`, items);
  }
  q('Data quality & trust', [
    `Which columns have missing values, duplicates or inconsistent labels, and how could they change the totals?`,
    `Do totals reconcile across related tables (e.g. detail vs summary)?`
  ]);

  // ---------- Predictive analytics ----------
  const predictive: string[] = [];
  if (dateCol && m1) {
    predictive.push(`**Forecast** ${mainMeasures.slice(0, 2).map((m) => m.label).join(' and ')} for the next 6–12 months from the monthly history of \`${dateCol.name}\`, with an uncertainty range, and flag periods expected to fall below the recent average.`);
    if (dims[0]) predictive.push(`**Segment forecasts**: project ${m1.label} for each top ${dims[0].label} to show which are expected to grow or shrink.`);
  }
  for (const t of targets.slice(0, 2)) {
    predictive.push(`**Classification**: predict \`${t.name}\` (${fmtTop(t, 4)}) from ${[...dims.slice(0, 4), ...mainMeasures.slice(0, 3)].map((c) => c.label).join(', ')}; report the strongest drivers and the segments at highest risk.`);
  }
  if (m1 && (dims.length || mainMeasures.length > 1)) {
    predictive.push(`**Driver analysis**: quantify how much ${[...dims.slice(0, 3), ...mainMeasures.slice(1, 3)].map((c) => c.label).join(', ')} explain differences in ${m1.label}.`);
  }
  if (m1) predictive.push(`**Anomaly detection**: flag records and periods where ${m1.label} deviates sharply from the expected pattern.`);
  if (rev && dims[0]) predictive.push(`**Scenario analysis**: estimate the effect on total ${rev.label} of a ±10% change in the best and worst ${dims[0].label} segments.`);

  // ---------- Dashboard pages (Autopilot splits on "DASHBOARD n:") ----------
  const dashboards: { title: string; lines: string[] }[] = [];
  const mList = mainMeasures.slice(0, 4).map((m) => m.label);
  dashboards.push({
    title: 'Executive Overview',
    lines: [
      `KPI cards: Total Records${mainMeasures.length ? `, ${mainMeasures.slice(0, 4).map((m) => kpiName(m)).join(', ')}` : ''}${m1 ? `, Average ${m1.label}` : ''}${ids[0] ? `, Unique ${ids[0].label}` : ''}.`,
      dateCol && m1 ? `Monthly trend of ${m1.label} by ${dateCol.label}.` : '',
      dims[0] && m1 ? `${m1.label} by ${dims[0].label} (ranked bar chart).` : '',
      dims[1] && m1 ? `Share of ${m1.label} by ${dims[1].label} (donut).` : '',
      targets[0] ? `Share of records by ${targets[0].label}.` : '',
      `Slicers: ${[dateCol ? 'Year, Quarter, Month' : '', ...dims.slice(0, 3).map((d) => d.label), ...geos.slice(0, 1).map((g) => g.label)].filter(Boolean).join(', ')}.`
    ].filter(Boolean)
  });
  if (dateCol && m1) {
    dashboards.push({
      title: 'Trends & Seasonality',
      lines: [
        `Monthly ${mList.slice(0, 2).join(' and ')} trend with a 6-month forecast.`,
        `Current year vs previous year comparison by month.`,
        `${m1.label} by quarter and by day of week.`,
        `Month-on-month growth % of ${m1.label}.`
      ]
    });
  }
  if (dims.length && m1) {
    dashboards.push({
      title: 'Segment Deep-Dive',
      lines: [
        ...dims.slice(0, 4).map((d) => `${m1.label} by ${d.label}${d.distinct > 12 ? ' (top 10)' : ''}.`),
        dims.length >= 2 ? `${dims[0].label} × ${dims[1].label} heatmap of ${m1.label}.` : '',
        `Average ${m1.label} per record by ${dims[0].label}.`
      ].filter(Boolean)
    });
  }
  if (geos.length && m1) {
    dashboards.push({ title: 'Geographic Performance', lines: geos.slice(0, 3).map((g) => `${m1.label} by ${g.label} (top 15).`).concat(dims[0] ? [`${geos[0].label} × ${dims[0].label} heatmap of ${m1.label}.`] : []) });
  }
  for (const t of targets.slice(0, 1)) {
    dashboards.push({
      title: `${t.label} Analysis`,
      lines: [
        `Count and share of records by ${t.label}.`,
        ...dims.slice(0, 3).map((d) => `${t.label} mix by ${d.label} (stacked bar).`),
        m1 ? `Average ${m1.label} by ${t.label}.` : '',
        dateCol ? `${t.label} trend over time by month.` : ''
      ].filter(Boolean)
    });
  }
  if (m1) {
    dashboards.push({
      title: 'Distribution & Outliers',
      lines: [
        `Number of records by ${m1.label} band (histogram / price ranges).`,
        `Top 10 records by ${m1.label} (table).`,
        dims[0] ? `Pareto: cumulative share of ${m1.label} by ${dims[0].label}.` : '',
        mainMeasures.length >= 2 ? `${mainMeasures[0].label} vs ${mainMeasures[1].label} scatter plot.` : ''
      ].filter(Boolean)
    });
  }
  for (const t of others.filter((x) => x.cols.some((c) => c.role === 'measure' || c.role === 'period')).slice(0, 4)) {
    const om = t.cols.filter((c) => c.role === 'measure');
    const pc = t.cols.filter((c) => c.role === 'period');
    const od = t.cols.filter((c) => c.role === 'dimension' || c.role === 'geo' || c.role === 'target');
    const td = t.cols.find((c) => c.role === 'date');
    const lines: string[] = [];
    if (pc.length >= 3) {
      const last = pc[pc.length - 1];
      const prev = pc[pc.length - 2];
      const pl = (p: ColInfo) => `${periodLabel(p.name)} (\`${p.name}\`)`;
      lines.push(`KPI cards: ${pl(last)} total, ${pl(prev)} total and change % from ${t.name}.`);
      if (od[0]) lines.push(`${pl(last)} by ${od[0].label} from ${t.name} (ranked bar).`);
      if (od[1]) lines.push(`${pl(last)} by ${od[1].label} from ${t.name}.`);
      lines.push(`Trend across ${periodLabel(pc[0].name)}–${periodLabel(last.name)} (${pc.length} period columns) from ${t.name}${od[0] ? ` by ${od[0].label}` : ''} (unpivot periods to rows).`);
      lines.push(`Table of ${od.slice(0, 2).map((d) => d.label).join(', ') || 'items'} with every period value and growth % from ${t.name}.`);
    } else {
      lines.push(`KPI cards: ${om.slice(0, 3).map((m) => `${aggOf(m)} ${m.label}`).join(', ')} from ${t.name}.`);
      if (od[0]) lines.push(`${om[0].label} by ${od[0].label} from ${t.name}.`);
      if (od[1]) lines.push(`${om[0].label} by ${od[1].label} from ${t.name}.`);
      if (td) lines.push(`Monthly trend of ${om[0].label} by ${td.label} from ${t.name}.`);
    }
    dashboards.push({ title: `${t.label}`, lines });
  }
  const linkedDims = linkedAttrs.filter((c) => c.role === 'dimension' || c.role === 'geo' || c.role === 'text');
  if (linkedDims.length && m1) {
    dashboards.push({
      title: 'Customer, Product & Location Insights',
      lines: linkedDims.slice(0, 5).map((c) => `${m1.label} by ${c.label} from ${c.table}${via(c)} (top 10).`)
    });
  }
  dashboards.push({
    title: 'Detail Records',
    lines: [`Detail table of ${fact.name} with ${[dateCol, ...dims.slice(0, 3), ...mainMeasures.slice(0, 3)].filter(Boolean).map((c) => (c as ColInfo).label).join(', ')}, sortable and filterable.`]
  });

  // ---------- Data quality notes & assumptions ----------
  const quality: string[] = [];
  for (const t of tables) {
    const gappy = t.cols.filter((c) => c.nullPct >= 5).map((c) => `${c.label} (${c.nullPct}% empty)`);
    if (gappy.length) quality.push(`${t.label}: ${gappy.slice(0, 6).join(', ')}.`);
    // Spending exported as negatives (outflows) sums to a negative total: flip the sign before analysis.
    for (const c of t.cols.filter((x) => x.role === 'measure')) {
      const lo = Number(c.min);
      const hi = Number(c.max);
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo < 0 && (hi <= 0 || Math.abs(lo) > Math.abs(hi) * 3)) {
        quality.push(`${t.label}: ${c.label} is recorded mostly as negative values (range ${lo} to ${hi}). Treat it as outflows: flip the sign so spending is positive and refunds/credits are negative, before totals or averages.`);
      }
    }
  }
  const assumptions = [
    `All figures are calculated from the data provided${period ? ` (${period})` : ''}; nothing is estimated unless a section explicitly asks for a forecast.`,
    'Amounts are taken as recorded; confirm currency, tax treatment and whether negative values represent refunds or credits.',
    'Blank values are treated as unknown, not zero.',
    rels.length || links.length ? 'Tables are combined only through the links listed in Data Provided; confirm the inferred ones before relying on joined figures.' : tables.length > 1 ? 'The tables have no detected links; confirm how they relate before combining them.' : ''
  ].filter(Boolean);

  return {
    title,
    domain,
    industry: domainDef?.industry || 'General',
    stakeholders: domainDef?.stakeholders || ['Executive Leadership', 'Operations Managers', 'Finance'],
    factTable: fact,
    mainMeasures,
    inventory,
    kpis,
    questions,
    predictive,
    dashboards,
    quality,
    assumptions
  };
}

interface AINarrative {
  title?: string;
  industry?: string;
  background?: string;
  problem?: string;
  objectives?: string[];
  stakeholders?: string[];
  hypotheses?: string[];
  extraQuestions?: { theme?: string; question?: string }[];
  risks?: string[];
  successCriteria?: string[];
}

function compactProfile(tables: TableInfo[], rels: TableRelationship[]): string {
  const lines: string[] = [];
  for (const t of tables.slice(0, 15)) {
    lines.push(`TABLE ${t.name} — ${t.rows} rows${t.dateRange ? `, dates ${t.dateRange.from}..${t.dateRange.to}` : ''}`);
    for (const c of t.cols.slice(0, 40)) {
      const extra = c.top?.length ? ` values: ${c.top.map((x) => x.value).slice(0, 6).join(' | ')}` : c.min !== undefined ? ` range: ${c.min} .. ${c.max}` : '';
      lines.push(`  - ${c.name} [${c.type}, ${c.role}, ${c.distinct} distinct${c.nullPct ? `, ${c.nullPct}% null` : ''}]${extra}`);
    }
  }
  for (const r of rels.slice(0, 15)) lines.push(`LINK ${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn}`);
  return lines.join('\n').slice(0, 14000);
}

async function aiNarrative(draft: Draft, tables: TableInfo[], rels: TableRelationship[], workspaceName: string): Promise<AINarrative | null> {
  const cfg = store.data.aiSettings;
  if (!isLLMActive(cfg)) return null;
  const system =
    'You are a senior analytics consultant writing the brief a client would hand to a data team. ' +
    'You only see the dataset profile, not any client conversation. Infer the most plausible business context from the tables, columns and values. ' +
    'Never invent figures or results: do not state totals, percentages or trends; pose them as questions or objectives. ' +
    'Refer to data only by the column names in the profile. Reply with JSON only.';
  const user = `Project name: ${workspaceName}
Likely domain (from column names): ${draft.domain} / ${draft.industry}

DATASET PROFILE
${compactProfile(tables, rels)}

Write JSON with these keys:
{
 "title": "short project title",
 "industry": "industry / sector",
 "background": "2 paragraphs: who the client plausibly is, what the data records, why they collected it",
 "problem": "1-2 paragraphs: the business problem this data can answer, written as the client would",
 "objectives": ["6-10 specific, measurable analysis objectives"],
 "stakeholders": ["4-6 roles and what each needs from the analysis"],
 "hypotheses": ["5-8 testable hypotheses using real columns"],
 "extraQuestions": [{"theme": "theme", "question": "deeper question using real columns"}],
 "risks": ["4-6 risks, caveats or data limitations to watch"],
 "successCriteria": ["4-6 criteria for a successful analysis"]
}
Give 10-16 extraQuestions that go beyond simple totals (drivers, comparisons, cohorts, efficiency, risk).`;
  try {
    const raw = await callOpenAICompatible(cfg, [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ], true);
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    const parsed = JSON.parse(raw.slice(start, end + 1)) as AINarrative;
    const arr = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim().length > 8).map((x: string) => x.trim()).slice(0, max) : []);
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const out: AINarrative = {
      title: str(parsed.title, 120),
      industry: str(parsed.industry, 80),
      background: str(parsed.background, 2500),
      problem: str(parsed.problem, 2000),
      objectives: arr(parsed.objectives, 12),
      stakeholders: arr(parsed.stakeholders, 8),
      hypotheses: arr(parsed.hypotheses, 10),
      risks: arr(parsed.risks, 8),
      successCriteria: arr(parsed.successCriteria, 8),
      extraQuestions: Array.isArray(parsed.extraQuestions)
        ? parsed.extraQuestions
            .filter((x) => x && typeof x.question === 'string' && x.question.trim().length > 10)
            .slice(0, 18)
            .map((x) => ({ theme: typeof x.theme === 'string' && x.theme.trim() ? x.theme.trim().slice(0, 60) : 'Deeper questions', question: String(x.question).trim().slice(0, 400) }))
        : []
    };
    // Must carry a real narrative; a reply with figures it cannot know is rejected.
    if (!out.background || !out.problem || (out.objectives?.length || 0) < 3) return null;
    if (/\b\d{1,3}(,\d{3})+(\.\d+)?\b|\b\d+(\.\d+)?\s?%/.test(`${out.background} ${out.problem}`)) {
      out.background = out.background!.replace(/\b\d{1,3}(,\d{3})+(\.\d+)?\b|\b\d+(\.\d+)?\s?%/g, '[to be measured]');
      out.problem = out.problem!.replace(/\b\d{1,3}(,\d{3})+(\.\d+)?\b|\b\d+(\.\d+)?\s?%/g, '[to be measured]');
    }
    return out;
  } catch (err) {
    console.warn(`Problem statement AI narrative skipped: ${err instanceof Error ? err.message.slice(0, 160) : err}`);
    return null;
  }
}

function render(draft: Draft, ai: AINarrative | null, tables: TableInfo[]): { text: string; questionCount: number } {
  const fact = draft.factTable;
  const totalRows = tables.reduce((s, t) => s + t.rows, 0);
  const period = fact.dateRange ? `${fact.dateRange.from} to ${fact.dateRange.to}` : '';
  const out: string[] = [];
  const title = ai?.title || draft.title;
  out.push(`# ${title}`);
  out.push(`*Problem statement generated from the data provided (${tables.length} table${tables.length === 1 ? '' : 's'}, ${totalRows.toLocaleString()} rows${period ? `, ${period}` : ''}). Review and edit before running the analysis.*`);

  out.push('', '## 1. Background');
  out.push(
    ai?.background ||
      `The client has provided ${tables.length === 1 ? 'a dataset' : `${tables.length} related tables`} describing ${draft.domain.toLowerCase()} (${draft.industry}). The main table, ${fact.label}, holds ${fact.rows.toLocaleString()} records${period ? ` from ${period}` : ''}. No written brief was supplied, so this statement sets out what the data can answer and what the client is expected to need from it.`
  );

  out.push('', '## 2. Business Problem');
  const m = draft.mainMeasures.slice(0, 3).map((c) => c.label);
  const d = fact.cols.filter((c) => c.role === 'dimension' || c.role === 'geo').slice(0, 3).map((c) => c.label);
  out.push(
    ai?.problem ||
      `The client records ${m.length ? m.join(', ') : 'activity'} at ${fact.label.toLowerCase()} level but has only a high-level, static view of it. They cannot yet see where ${m[0] || 'performance'} comes from${d.length ? ` across ${d.join(', ')}` : ''}, how it changes over time, which segments under-perform, or what to expect next. They need a decision-grade, interactive analysis that explains current performance, its drivers and risks, and forecasts the coming periods.`
  );

  out.push('', '## 3. Objectives');
  const objectives = ai?.objectives?.length
    ? ai.objectives
    : [
        `Measure overall performance with clearly defined KPIs.`,
        fact.dateRange ? `Explain trends, growth and seasonality over ${period}.` : '',
        d.length ? `Identify the best and worst performing ${d.join(', ')}.` : '',
        `Find the drivers behind differences in ${m[0] || 'the key measure'}.`,
        `Detect outliers, concentration risks and data quality issues.`,
        fact.dateRange ? `Forecast the key measures for the next 6–12 months.` : '',
        `Deliver interactive dashboards and prioritised, actionable recommendations.`
      ].filter(Boolean);
  objectives.forEach((o, i) => out.push(`${i + 1}. ${o}`));

  out.push('', '## 4. Stakeholders');
  for (const s of ai?.stakeholders?.length ? ai.stakeholders : draft.stakeholders) out.push(`- ${s}`);

  out.push('', '## 5. Data Provided');
  for (const line of draft.inventory) out.push(`- ${line}`);

  out.push('', '## 6. Key Performance Indicators');
  for (const k of draft.kpis) out.push(`- ${k}`);

  out.push('', '## 7. Analysis Questions');
  let questionCount = 0;
  const themes = [...draft.questions];
  if (ai?.extraQuestions?.length) {
    const grouped = new Map<string, string[]>();
    for (const x of ai.extraQuestions) grouped.set(x.theme!, [...(grouped.get(x.theme!) || []), x.question!]);
    for (const [theme, items] of grouped) themes.push({ theme: `${theme} (deeper)`, items });
  }
  for (const t of themes) {
    out.push('', `### ${t.theme}`);
    for (const item of t.items) {
      out.push(`- ${item}`);
      questionCount++;
    }
  }

  if (ai?.hypotheses?.length) {
    out.push('', '## 8. Hypotheses to Test');
    for (const h of ai.hypotheses) out.push(`- ${h}`);
  }

  out.push('', `## ${ai?.hypotheses?.length ? 9 : 8}. Predictive Analytics`);
  for (const p of draft.predictive.length ? draft.predictive : ['No date or outcome column was found, so predictive work is limited to driver and anomaly analysis.']) out.push(`- ${p}`);

  let n = ai?.hypotheses?.length ? 10 : 9;
  out.push('', `## ${n++}. Data Notes & Assumptions`);
  for (const a of draft.assumptions) out.push(`- ${a}`);
  for (const q of draft.quality) out.push(`- Data quality: ${q}`);
  for (const r of ai?.risks || []) out.push(`- Risk: ${r}`);

  out.push('', `## ${n++}. Success Criteria & Deliverables`);
  for (const s of ai?.successCriteria?.length
    ? ai.successCriteria
    : ['Every KPI reconciles to the source data.', 'Each question above is answered by a visual or table.', 'Filters update every visual consistently.', 'Findings end in prioritised, specific recommendations.'])
    out.push(`- ${s}`);
  out.push('- Deliverables: interactive dashboards (pages below), executive summary with recommendations, and exportable HTML / PDF / Excel reports.');

  out.push('', `## ${n}. Dashboard Requirements`);
  draft.dashboards.forEach((db, i) => {
    out.push('', `DASHBOARD ${i + 1}: ${db.title}`);
    for (const l of db.lines) out.push(`- ${l}`);
  });
  return { text: out.join('\n'), questionCount };
}

export async function generateDatasetProblemStatement(workspaceId: string): Promise<GeneratedProblemStatement> {
  const ws = store.data.workspaces.find((w) => w.id === workspaceId);
  const { tables, rels } = await profileWorkspace(workspaceId);
  if (!tables.length) throw new Error('This workspace has no data yet. Upload a dataset in Data Hub first.');
  const schemas = await getAllTableSchemas(workspaceId);
  const fact = pickFactTable(schemas.filter((t) => tables.some((x) => x.name === t.name)));
  // Several sheets with the same columns (one per month/region) are one dataset: Autopilot stacks them into
  // "<base>_combined" (same naming as the append enrichment), so the statement describes that table.
  const groups = new Map<string, TableInfo[]>();
  for (const t of tables) {
    const key = t.cols.filter((c) => !/^(column_?\d+|total)$/i.test(c.name)).map((c) => c.name.toLowerCase()).sort().join('|');
    if (key.split('|').length >= 3) groups.set(key, [...(groups.get(key) || []), t]);
  }
  const stackedNotes: string[] = [];
  for (const members of groups.values()) {
    if (members.length < 3) continue;
    const base = members[0].name.replace(/_?(19|20)\d{2}|_?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec).*/i, '');
    const name = `${base}_combined`;
    const biggest = [...members].sort((a, b) => b.rows - a.rows)[0];
    const ranges = members.map((m) => m.dateRange).filter(Boolean) as NonNullable<TableInfo['dateRange']>[];
    const merged: TableInfo = {
      name,
      label: pretty(name.replace(/^.*?_data_/, '')),
      rows: members.reduce((s, m) => s + m.rows, 0),
      // Only the columns every sheet has; side notes typed beside one sheet are not part of the dataset.
      cols: biggest.cols
        .filter((c) => members.every((m) => m.cols.some((x) => x.name === c.name)))
        .map((c) => {
          // Combine the per-sheet stats: row-weighted empty %, overall min / max.
          const parts = members.map((m) => ({ rows: m.rows, col: m.cols.find((x) => x.name === c.name)! }));
          const totalRows = parts.reduce((s, p) => s + p.rows, 0) || 1;
          const nums = (k: 'min' | 'max') => parts.map((p) => Number(p.col[k])).filter((v) => Number.isFinite(v));
          const mins = nums('min');
          const maxs = nums('max');
          return {
            ...c,
            table: name,
            nullPct: Math.round((parts.reduce((s, p) => s + p.col.nullPct * p.rows, 0) / totalRows) * 10) / 10,
            min: mins.length ? String(Math.min(...mins)) : c.min,
            max: maxs.length ? String(Math.max(...maxs)) : c.max
          };
        }),
      dateRange: ranges.length ? { col: ranges[0].col, from: ranges.map((r) => r.from).sort()[0], to: ranges.map((r) => r.to).sort().slice(-1)[0] } : undefined
    };
    stackedNotes.push(`${members.length} tables share the same columns (${members.slice(0, 4).map((m) => `\`${m.name}\``).join(', ')}${members.length > 4 ? ', …' : ''}): they are one dataset split by sheet. Stack them into \`${name}\` (${merged.rows.toLocaleString()} rows) before analysis; Autopilot does this automatically.`);
    tables.splice(0, tables.length, ...tables.filter((t) => !members.includes(t)), merged);
  }
  const links = await inferLinks(workspaceId, tables, rels);
  const draft = buildDraft(ws?.name || 'Analytics Project', tables, rels, fact?.name, links);
  const ai = await aiNarrative(draft, tables, rels, ws?.name || 'Analytics Project');
  draft.inventory.unshift(...stackedNotes);
  const { text, questionCount } = render(draft, ai, tables);
  return {
    statement: text,
    title: ai?.title || draft.title,
    domain: draft.domain,
    dashboards: draft.dashboards.length,
    questions: questionCount,
    tables: tables.length,
    usedAI: Boolean(ai),
    provider: ai ? providerLabel(store.data.aiSettings) : 'Built-in data profiler',
    note: ai || !isLLMActive(store.data.aiSettings) ? undefined : 'The AI provider did not return a usable narrative, so the built-in profiler wrote the background and objectives.'
  };
}
