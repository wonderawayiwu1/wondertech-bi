/**
 * Requirements compiler: turns a client brief into exact, verified visuals the way a senior analyst builds them.
 *
 * Covers what generic AI planning got wrong on time-based briefs (e.g. the UK road-accident brief):
 * - Time intelligence: the latest year in the data is the Current Year (CY), the year before is the Previous Year (PY).
 *   KPIs are CY values with a PY column (the KPI card shows the YoY % change, live under slicers); the monthly
 *   trend puts CY and PY on the same Jan-Dec axis; breakdowns are CY when the brief asks for the current year.
 * - Measures from the brief's words: "casualties" -> SUM(number_of_casualties); the table's entity ("accidents")
 *   -> COUNT(*) (or COUNT(DISTINCT id)).
 * - Dimensions from the brief's words: "type of vehicle" -> vehicle_type, "road surface" -> road_surface_conditions,
 *   "area" -> urban_or_rural_area, "day/night" -> light_conditions grouped into Day / Dark …
 * - Category grouping like an analyst (15 vehicle types -> Agricultural/Bike/Bus/Car/Other/Van) via the same
 *   domain groupers as the Group Values tool.
 * Runs only when the data spans 2+ years AND the brief asks for a year comparison, so other briefs are unaffected.
 * Every item is still executed and verified by the normal Autopilot pipeline.
 */
import type { AgentPlanItem, ChartType, TableSchema } from '@wondertech/shared';
import { quoteIdent, runRawSql, escapeSqlLiteral, isMeasureColumn } from './duckdb.js';
import { columnValueCounts, domainSuggestions } from './valueGrouping.js';
import { newId } from './store.js';
import { resolveRegions } from './geoRegions.js';

type DraftItem = Omit<AgentPlanItem, 'verified'>;

export interface CompiledPlan {
  items: DraftItem[];
  notes: string[];
  /** Columns / measures the compiled items cover (used to drop duplicate AI items). */
  coveredDimensions: string[];
  coveredMeasures: string[];
  /** Measures that got a CY KPI card (AI KPI cards on these are duplicates). */
  kpiMeasures?: string[];
  currentYear?: number;
  previousYear?: number;
}

const GENERIC_WORDS = new Set(['type', 'types', 'condition', 'conditions', 'area', 'name', 'code', 'id', 'status', 'date', 'of', 'or', 'and', 'the', 'number', 'no', 'total', 'count', 'value', 'level', 'category', 'detail', 'details']);
const TITLE = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const singular = (w: string) => w.replace(/ies$/, 'y').replace(/(ses|xes)$/, (m) => m.slice(0, -2)).replace(/s$/, '');

/**
 * The brief wants totals over the whole dataset ("all-time totals", "across the full dataset", "no year should be
 * pre-selected"): KPIs and charts must not be narrowed to one year, even if it also mentions an optional YoY view.
 */
export function briefWantsAllTimeTotals(brief: string): boolean {
  return /all[- ]time|across (the )?(full|entire|whole|complete) (data ?set|dataset|data)|(full|entire|whole|complete) data ?set|across all years|aggregated across all years|not (be )?filtered to (any )?(a )?single year|no year (should be |is |must be )?(pre-?)?selected|(with|without) no year filter|grand totals?/i.test(brief);
}

/**
 * The brief asks for a current-year vs previous-year view as its main lens: "current year vs previous year",
 * "CY / PY", "2016 vs 2015". A year range ("2014–2017") is the data's span, not a comparison, and an all-time
 * brief keeps all-time figures (an optional YoY indicator is left to the per-page planner).
 */
export function briefAsksForYearComparison(brief: string): boolean {
  if (briefWantsAllTimeTotals(brief)) return false;
  return /current year|previous year|prior year|last year|this year|\bcy\b|\bpy\b|year[- ]over[- ]year|\byoy\b|year on year|\b(19|20)\d{2}\b\s*(vs\.?|versus|compared (with|to)|against|and)\s*\b(19|20)\d{2}\b/i.test(brief);
}

/** Phrases that point at a column, e.g. vehicle_type -> "vehicle type", "type of vehicle", "vehicle". */
function columnAliases(col: string): string[] {
  const w = words(col);
  const out = new Set<string>([w.join(' ')]);
  if (w.length >= 2) {
    out.add(w.slice(0, 2).join(' '));
    out.add(w.slice(-2).join(' '));
    if (w[w.length - 1] === 'type') out.add(`type of ${w.slice(0, -1).join(' ')}`);
  }
  for (const x of w) if (!GENERIC_WORDS.has(x) && x.length > 3) out.add(x);
  if (/urban|rural/.test(col)) ['area', 'urban', 'rural', 'urban/rural'].forEach((a) => out.add(a));
  if (/light/.test(col)) ['day/night', 'day/ night', 'day or night', 'day and night', 'night', 'lighting'].forEach((a) => out.add(a));
  if (/severity/.test(col)) out.add('severity');
  if (/local_authority|district|borough|county|city|location/.test(col)) out.add('location');
  return [...out];
}

function mentions(brief: string, phrase: string): boolean {
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  return new RegExp(`(^|[^a-z])${esc}([^a-z]|$)`, 'i').test(brief);
}

const SEVERITY_ORDER = ['fatal', 'fatality', 'critical', 'severe', 'serious', 'major', 'moderate', 'minor', 'slight', 'low'];

export async function compileRequirementPlan(workspaceId: string, brief: string, schemas: TableSchema[], pageName: string): Promise<CompiledPlan> {
  const empty: CompiledPlan = { items: [], notes: [], coveredDimensions: [], coveredMeasures: [] };
  if (!briefAsksForYearComparison(brief)) return empty;

  // Fact table: the largest table with a real date column.
  const candidates = schemas
    .map((t) => ({ t, date: t.columns.find((c) => /DATE|TIMESTAMP/i.test(c.type) && !/_month$|_year$/.test(c.name)) }))
    .filter((x) => x.date)
    .sort((a, b) => b.t.rowCount - a.t.rowCount);
  if (candidates.length === 0) return empty;
  const { t: fact, date } = candidates[0];
  const T = quoteIdent(fact.name);
  const D = quoteIdent(date!.name);
  const yr = `year(${D})`;

  const years = (await runRawSql(workspaceId, `SELECT ${yr} AS y, COUNT(*) AS n FROM ${T} WHERE ${D} IS NOT NULL GROUP BY 1 ORDER BY 1`, { maxRows: 200 })).rows.map((r) => ({ y: Number(r.y), n: Number(r.n) }));
  if (years.length < 2) return empty;
  const named = [...brief.matchAll(/\b((?:19|20)\d{2})\b/g)].map((m) => Number(m[1])).filter((y) => years.some((x) => x.y === y));
  const cy = named.length > 0 ? Math.max(...named) : years[years.length - 1].y;
  const py = years.some((x) => x.y === cy - 1) ? cy - 1 : undefined;
  if (py === undefined) return empty;

  // Measures named in the brief: numeric columns whose meaningful word appears ("casualties" -> number_of_casualties).
  // Real measures only: a row number or key (row_key, row_id, order_no) is never summed, even when the brief names it.
  const numeric = fact.columns.filter((c) => /INT|DOUBLE|DECIMAL|FLOAT|NUMERIC|REAL/i.test(c.type) && c.isMeasure !== false && isMeasureColumn(c.name, c.type));
  const lowerBrief = brief.toLowerCase();
  const firstMention = (c: { name: string }) => {
    const core = words(c.name).filter((w) => !['number', 'of', 'no', 'num', 'total', 'count', 'qty'].includes(w));
    const hits = core.flatMap((w) => [w, singular(w)]).map((w) => lowerBrief.search(new RegExp(`\\b${w}`))).filter((i) => i >= 0);
    return hits.length ? Math.min(...hits) : Infinity;
  };
  // In the order the brief names them ("Total Sales, Total Profit…"), so the headline measure is the brief's first.
  const measureCols = numeric.filter((c) => firstMention(c) < Infinity).sort((a, b) => firstMention(a) - firstMention(b));
  const primary = measureCols[0];
  if (!primary) return empty;
  const mWord = TITLE(words(primary.name).filter((w) => !['number', 'of', 'no', 'num', 'total'].includes(w)).join(' ') || primary.name);
  const M = `SUM(${quoteIdent(primary.name)})`;
  const mKey = words(primary.name).filter((w) => !['number', 'of', 'no', 'num', 'total'].includes(w)).join('_') || primary.name;

  // Entity count ("accidents"): a unique id column if there is one, otherwise rows.
  // The entity is the last meaningful word of the table name: "road_accident_data" -> "accident", not "data".
  const GENERIC_TABLE_WORDS = new Set(['data', 'dataset', 'table', 'tbl', 'sheet', 'sheet1', 'raw', 'clean', 'cleaned', 'final', 'export', 'file', 'csv', 'xlsx', 'main', 'master', 'fact', 'records', 'record', 'info', 'details', 'v1', 'v2', 'new', 'copy', 'analysis', 'report']);
  const tableWords = words(fact.name).filter((w) => !GENERIC_TABLE_WORDS.has(w) && !/^\d+$/.test(w));
  const entityWord = singular(tableWords.slice(-1)[0] || 'record');
  // A business entity id (order_id: one order spans several lines) names what is counted: "Orders", not "Superstores".
  // A row number (row_key / row_id) is not an entity; it only counts rows.
  const ROW_NUMBER_RE = /^(row_?(key|id|no|num|number|index)|index|sk|surrogate_key)$/i;
  const entityIdCol = fact.columns.find((c) => /^(order|invoice|transaction|booking|ticket|claim|loan|accident|encounter|shipment|sale)s?_?(id|no|number|ref)$/i.test(c.name) && c.distinctCount >= 2);
  const idCol = entityIdCol || fact.columns.find((c) => /(^|_)(id|index|ref|key|no)$/i.test(c.name) && !ROW_NUMBER_RE.test(c.name) && c.distinctCount === fact.rowCount);
  const countExpr = idCol ? `COUNT(DISTINCT ${quoteIdent(idCol.name)})` : 'COUNT(*)';
  const entityWordFinal = entityIdCol ? singular(words(entityIdCol.name)[0]) : entityWord;
  const entityTitle = TITLE(`${entityWordFinal}s`);

  const items: DraftItem[] = [];
  const notes: string[] = [];
  const filterCy = `${yr} = ${cy}`;
  const kpi = (title: string, question: string, sql: string, yField: string): DraftItem => ({
    id: newId('plan'),
    title,
    businessQuestion: question,
    sql,
    chartType: 'kpi',
    chartConfig: { chartType: 'kpi', title, yFields: [yField], palette: 'powerbi', numberFormat: 'number', kpiComparisonText: `vs ${py}` },
    pageName,
    approved: true
  });
  const chart = (title: string, question: string, sql: string, type: ChartType, xField: string, yFields: string[]): DraftItem => ({
    id: newId('plan'),
    title,
    businessQuestion: question,
    sql,
    chartType: type,
    chartConfig: { chartType: type, title, xField, yFields, palette: 'powerbi', numberFormat: 'number', showLabels: true },
    pageName,
    approved: true
  });

  // 1. Primary KPIs: CY value + PY (the card computes the YoY change).
  items.push(
    kpi(
      `Total CY ${mWord}`,
      `Total ${mWord.toLowerCase()} in ${cy} (current year) compared with ${py}.`,
      `SELECT ${M} FILTER (WHERE ${yr} = ${cy}) AS total_cy_${mKey}, ${M} FILTER (WHERE ${yr} = ${py}) AS total_py_${mKey} FROM ${T}`,
      `total_cy_${mKey}`
    ),
    kpi(
      `Total CY ${entityTitle}`,
      `Number of ${entityWordFinal}s in ${cy} compared with ${py}.`,
      `SELECT ${countExpr} FILTER (WHERE ${yr} = ${cy}) AS total_cy_${entityWordFinal}s, ${countExpr} FILTER (WHERE ${yr} = ${py}) AS total_py_${entityWordFinal}s FROM ${T}`,
      `total_cy_${entityWordFinal}s`
    )
  );
  // More headline KPIs: every other measure the brief names (up to 5), each CY with PY; rates, prices, discounts
  // and durations are averaged, amounts summed. Customers are counted when there is a customer id.
  const extraMeasures = measureCols.slice(1, 6);
  for (const c of extraMeasures) {
    const avg = /(rate|pct|percent|ratio|discount|price|days|duration|score|rating|age|margin)/i.test(c.name);
    const word = TITLE(words(c.name).filter((w) => !['number', 'of', 'no', 'num', 'total'].includes(w)).join(' ') || c.name);
    const key = words(c.name).join('_') || c.name;
    const agg = `${avg ? 'AVG' : 'SUM'}(${quoteIdent(c.name)})`;
    items.push(
      kpi(
        `${avg ? 'Average' : 'Total'} CY ${word}`,
        `${avg ? 'Average' : 'Total'} ${word.toLowerCase()} in ${cy} compared with ${py}.`,
        `SELECT ${agg} FILTER (WHERE ${yr} = ${cy}) AS ${avg ? 'avg' : 'total'}_cy_${key}, ${agg} FILTER (WHERE ${yr} = ${py}) AS ${avg ? 'avg' : 'total'}_py_${key} FROM ${T}`,
        `${avg ? 'avg' : 'total'}_cy_${key}`
      )
    );
  }
  const customerCol = fact.columns.find((c) => /^(customer|client|patient|member|user|borrower)s?_?(id|key|no|number)$/i.test(c.name));
  if (customerCol) {
    items.push(
      kpi(
        `CY ${TITLE(singular(words(customerCol.name)[0]))}s`,
        `Distinct ${words(customerCol.name)[0]}s in ${cy} compared with ${py}.`,
        `SELECT COUNT(DISTINCT ${quoteIdent(customerCol.name)}) FILTER (WHERE ${yr} = ${cy}) AS cy_customers, COUNT(DISTINCT ${quoteIdent(customerCol.name)}) FILTER (WHERE ${yr} = ${py}) AS py_customers FROM ${T}`,
        'cy_customers'
      )
    );
  }

  // Dimensions named in the brief.
  const cats = fact.columns.filter((c) => /VARCHAR|TEXT|STRING/i.test(c.type) && c.name !== idCol?.name && c.distinctCount >= 2 && c.distinctCount <= 500);
  const mentionedAll = cats
    .map((c) => ({ c, alias: columnAliases(c.name).find((a) => mentions(brief, a)) }))
    .filter((x): x is { c: (typeof cats)[number]; alias: string } => Boolean(x.alias));
  // Derived columns duplicate their source: date parts (accident_date_month) are covered by the trend, and a
  // user-made "<x>_group" column (vehicle_group, road_surface_conditions_group) duplicates the original column,
  // which the compiler groups itself. Keep a derived column only when its source is not mentioned.
  const firstWord = (n: string) => words(n)[0] || n;
  const mentioned = mentionedAll.filter(({ c }) => {
    if (c.name.startsWith(`${date!.name}_`)) return false;
    if (/_group(ed)?$/.test(c.name)) return !mentionedAll.some((o) => o.c.name !== c.name && !/_group(ed)?$/.test(o.c.name) && firstWord(o.c.name) === firstWord(c.name));
    return true;
  });

  const coveredDimensions: string[] = [];
  const severity = mentioned.find((x) => /severity|grade|class/i.test(x.c.name));

  // 2. Severity KPIs: one CY card per severity level (with PY) + share of total.
  if (severity && severity.c.distinctCount <= 6) {
    const S = quoteIdent(severity.c.name);
    const levels = (await columnValueCounts(workspaceId, fact.name, severity.c.name, 10)).map((v) => v.value);
    levels.sort((a, b) => {
      const ia = SEVERITY_ORDER.findIndex((s) => a.toLowerCase().includes(s));
      const ib = SEVERITY_ORDER.findIndex((s) => b.toLowerCase().includes(s));
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    for (const lv of levels) {
      const key = words(lv).join('_') || 'level';
      items.push(
        kpi(
          `CY ${lv} ${mWord}`,
          `${mWord} in ${lv.toLowerCase()} ${entityWord}s in ${cy} compared with ${py}.`,
          `SELECT ${M} FILTER (WHERE ${yr} = ${cy} AND ${S} = ${escapeSqlLiteral(lv)}) AS cy_${key}_${mKey}, ${M} FILTER (WHERE ${yr} = ${py} AND ${S} = ${escapeSqlLiteral(lv)}) AS py_${key}_${mKey} FROM ${T}`,
          `cy_${key}_${mKey}`
        )
      );
    }
    items.push(
      chart(
        `CY ${mWord} by ${TITLE(severity.c.name)} (% of Total)`,
        `Share of ${cy} ${mWord.toLowerCase()} by ${TITLE(severity.c.name).toLowerCase()}.`,
        `SELECT ${S} AS ${quoteIdent(severity.c.name)}, ${M} AS ${quoteIdent(`cy_${mKey}`)}, ROUND(100.0 * ${M} / SUM(${M}) OVER (), 2) AS pct_of_total FROM ${T} WHERE ${filterCy} GROUP BY 1 ORDER BY 2 DESC, 1`,
        'donut',
        severity.c.name,
        [`cy_${mKey}`]
      )
    );
    coveredDimensions.push(severity.c.name);
  }

  // 3. Monthly CY vs PY trend on one Jan-Dec axis.
  if (/trend|monthly|month/i.test(brief)) {
    items.push(
      chart(
        `CY vs PY ${mWord} Monthly Trend`,
        `Monthly ${mWord.toLowerCase()} in ${cy} compared with ${py}.`,
        `SELECT month(${D}) AS month_no, strftime(${D}, '%b') AS month, ${M} FILTER (WHERE ${yr} = ${cy}) AS ${quoteIdent(`${mKey}_${cy}`)}, ${M} FILTER (WHERE ${yr} = ${py}) AS ${quoteIdent(`${mKey}_${py}`)} FROM ${T} WHERE ${yr} IN (${cy}, ${py}) GROUP BY 1, 2 ORDER BY 1`,
        'area',
        'month',
        [`${mKey}_${cy}`, `${mKey}_${py}`]
      )
    );
  }

  // 4. CY breakdowns by every other dimension the brief names (grouped into analyst categories when recognised).
  for (const { c } of mentioned) {
    if (coveredDimensions.includes(c.name)) continue;
    const values = await columnValueCounts(workspaceId, fact.name, c.name, 200);
    const wantsDayNight = /light/.test(c.name) && /day\s*\/?\s*(or|and)?\s*night/i.test(brief);
    const grouping = domainSuggestions(c.name, values).find((g) => (g.id === 'light_conditions_day_dark' ? wantsDayNight || values.length > 4 : values.length > 8));
    const C = quoteIdent(c.name);
    let dimExpr = C;
    let dimName = c.name;
    if (grouping) {
      const whens = Object.entries(grouping.groups)
        .map(([label, vals]) => `WHEN ${C} IN (${vals.map((v) => escapeSqlLiteral(v)).join(', ')}) THEN ${escapeSqlLiteral(label)}`)
        .join(' ');
      const other = typeof grouping.otherwise === 'object' ? escapeSqlLiteral(grouping.otherwise.label) : C;
      dimExpr = `CASE ${whens} ELSE ${other} END`;
      dimName = grouping.newColumn;
      notes.push(`Grouped "${c.name}" into ${Object.keys(grouping.groups).length} categories (${Object.keys(grouping.groups).join(', ')}) for "${TITLE(c.name)}".`);
    }
    const nGroups = grouping ? Object.keys(grouping.groups).length : values.length;
    const isLocation = /local_authority|district|borough|county|city|location/.test(c.name);
    const type: ChartType = nGroups <= 3 ? 'donut' : 'bar';
    const top = isLocation && nGroups > 15 ? ' LIMIT 10' : '';
    items.push(
      chart(
        `CY ${mWord} by ${TITLE(dimName.replace(/_group$/, ''))}${isLocation && nGroups > 15 ? ' (Top 10)' : ''}`,
        `${mWord} in ${cy} by ${TITLE(dimName).toLowerCase()}.`,
        `SELECT ${dimExpr} AS ${quoteIdent(dimName)}, ${M} AS ${quoteIdent(`cy_${mKey}`)} FROM ${T} WHERE ${filterCy} GROUP BY 1 ORDER BY 2 DESC, 1${top}`,
        type,
        dimName,
        [`cy_${mKey}`]
      )
    );
    coveredDimensions.push(c.name);

    // Location -> a filled map (Power BI geocodes names with Bing; here names resolve offline to a map pack's regions,
    // e.g. UK districts -> counties / unitary authorities), so the map also works in offline exports.
    if (isLocation) {
      const allValues = await columnValueCounts(workspaceId, fact.name, c.name, 5000);
      const resolved = resolveRegions(allValues.map((v) => ({ value: v.value, weight: v.count })));
      if (resolved) {
        const byRegion = new Map<string, string[]>();
        for (const [v, r] of Object.entries(resolved.renames)) byRegion.set(r, [...(byRegion.get(r) || []), v]);
        const whens = [...byRegion.entries()]
          .map(([r, vs]) => `WHEN ${C} IN (${vs.map((v) => escapeSqlLiteral(v)).join(', ')}) THEN ${escapeSqlLiteral(r)}`)
          .join(' ');
        const regionExpr = whens ? `CASE ${whens} ELSE ${C} END` : C;
        const title = `CY ${mWord} by Location (Map)`;
        const mapItem = chart(
          title,
          `Where ${mWord.toLowerCase()} happened in ${cy}, by ${resolved.pack.label || 'region'}.`,
          `SELECT ${regionExpr} AS region, ${M} AS ${quoteIdent(`cy_${mKey}`)} FROM ${T} WHERE ${filterCy} GROUP BY 1 ORDER BY 2 DESC, 1`,
          'map',
          'region',
          [`cy_${mKey}`]
        );
        mapItem.chartConfig = { ...mapItem.chartConfig, geoMap: resolved.pack.id, mapStyle: 'filled' };
        items.push(mapItem);
        notes.push(`Mapped "${c.name}" onto the ${resolved.pack.label || resolved.pack.id} map (${Math.round(resolved.coverage * 100)}% of rows placed).`);
      }
    }
  }

  // 5. "Relation between <area> and day/night": the area split by Day / Dark in one stacked bar.
  const areaCol = mentioned.find(({ c }) => /urban|rural|area/.test(c.name))?.c;
  const lightCol = mentioned.find(({ c }) => /light/.test(c.name))?.c;
  if (areaCol && lightCol && /relation|between|versus|\bvs\b|against|compare/i.test(brief)) {
    const lightValues = await columnValueCounts(workspaceId, fact.name, lightCol.name, 50);
    const dayDark = domainSuggestions(lightCol.name, lightValues).find((g) => g.id === 'light_conditions_day_dark');
    if (dayDark) {
      const L = quoteIdent(lightCol.name);
      const A = quoteIdent(areaCol.name);
      const cols = Object.entries(dayDark.groups).map(([label, vals]) => {
        const key = `${words(label).join('_') || 'group'}_${mKey}`;
        return { key, sql: `${M} FILTER (WHERE ${L} IN (${vals.map((v) => escapeSqlLiteral(v)).join(', ')})) AS ${quoteIdent(key)}` };
      });
      items.push(
        chart(
          `CY ${mWord}: ${TITLE(areaCol.name)} by Day / Night`,
          `How ${cy} ${mWord.toLowerCase()} in each ${TITLE(areaCol.name).toLowerCase()} split between day and dark.`,
          `SELECT ${A} AS ${quoteIdent(areaCol.name)}, ${cols.map((x) => x.sql).join(', ')} FROM ${T} WHERE ${filterCy} GROUP BY 1 ORDER BY 1`,
          'bar_stacked',
          areaCol.name,
          cols.map((x) => x.key)
        )
      );
    }
  }

  notes.unshift(`Time intelligence: current year = ${cy}, previous year = ${py} (from "${date!.name}"); KPIs show CY values with the change vs ${py}.`);
  return { items, notes, coveredDimensions, coveredMeasures: [primary.name], kpiMeasures: [primary.name, ...extraMeasures.map((c) => c.name)], currentYear: cy, previousYear: py };
}

/** Drops AI-planned items that duplicate compiled ones (same measure KPI, or a breakdown by a covered column). */
export function withoutDuplicates(aiItems: DraftItem[], compiled: CompiledPlan): DraftItem[] {
  if (compiled.items.length === 0) return aiItems;
  // A duplicate is the SAME measure shown the same way: "Profit by Region" is not a duplicate of "CY Sales by
  // Region", and a brief's page of Profitability visuals must survive even when a CY breakdown uses the column.
  const usesMeasure = (sql: string, list: string[]) => list.some((m) => new RegExp(`\\b${m.toLowerCase().replace(/[^a-z0-9_]/g, '')}\\b`).test(sql));
  const kpiMeasures = compiled.kpiMeasures?.length ? compiled.kpiMeasures : compiled.coveredMeasures;
  // Compiled items sit on one page; a visual the brief asks for on ANOTHER page ("Segment Deep-Dive: Sales by
  // Segment") is that page's content, not a duplicate.
  const compiledPage = compiled.items[0]?.pageName;
  return aiItems.filter((it) => {
    if (compiledPage && it.pageName && it.pageName !== compiledPage) return true;
    const sql = it.sql.toLowerCase();
    const onCovered = usesMeasure(sql, compiled.coveredMeasures);
    const groupsByCovered = onCovered && compiled.coveredDimensions.some((d) => /group\s+by/.test(sql) && sql.includes(d.toLowerCase()));
    // A KPI card on a measure that already has a CY card (same number twice, one all-years and one CY).
    const kpiOnMeasure = it.chartType === 'kpi' && usesMeasure(sql, kpiMeasures) && !/count\s*\(/.test(sql);
    const trendOnMeasure = /trend|monthly/i.test(it.title) && /cy|current year|vs\s*py|previous year/i.test(it.title) && onCovered;
    return !groupsByCovered && !kpiOnMeasure && !trendOnMeasure;
  });
}
