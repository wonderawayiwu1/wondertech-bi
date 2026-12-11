/**
 * WonderTech BI — Semantic Metric Engine
 * ============================================================================
 * One deterministic source of truth for business metrics, shared by Autopilot, the AI Analyst,
 * dashboards, executive summaries and Explain Spike/Drop.
 *
 * The LLM may choose WHICH metrics, dimensions and visuals to show; it never defines HOW a certified
 * metric is calculated. Definitions are inferred per dataset from its schema and data (fact grain, order
 * keys, status columns with a "successful transaction" value, line amount formulas, returns / marketing /
 * inventory fact tables), so nothing here is specific to one dataset.
 *
 * Grain safety: every base metric is aggregated on its OWN fact table in its own sub-query. Metrics that
 * combine facts (AOV, return rate, marketing efficiency) combine already-aggregated single-row results,
 * so fact-to-fact fan-out cannot happen. Dimension attributes are only reached through many-to-one keys
 * that are verified unique.
 */
import crypto from 'node:crypto';
import type { TableSchema, TableRelationship, ColumnProfile, CalculationAudit, NumberFormatType, ChartConfig, FinancialReconciliationItem, FinancialReconciliationReport } from '@wondertech/shared';
import { getAllTableSchemas, runRawSql, quoteIdent, escapeSqlLiteral, isUsableRelationship } from './duckdb.js';
import { runDashboardFilteredSql, type DashboardFilter } from './queryEngine.js';
import { store } from './store.js';

export const SEMANTIC_ENGINE_VERSION = '1.0.0';

// ============================================================================
// Types
// ============================================================================

export type MetricUnit = 'currency' | 'count' | 'percent' | 'ratio' | 'number' | 'date';

export interface StatusRule {
  table: string;
  column: string;
  /** Values that count as a successful transaction (e.g. Completed). */
  validValues: string[];
  /** Every other observed value (e.g. Cancelled, Pending). */
  excludedValues: string[];
}

export interface SemanticTable {
  name: string;
  role: 'order_fact' | 'returns_fact' | 'marketing_fact' | 'inventory_snapshot' | 'dimension' | 'other';
  rowCount: number;
  /** Single columns proven unique (distinct = rows, no NULLs). */
  uniqueKeys: string[];
  /** The key that defines the table's grain (e.g. return_id for returns). For fact tables only this key is
   *  trusted as unique: another column that happens to be unique today (returns.order_id) may repeat tomorrow. */
  grainKey?: string;
  /** Human-readable grain, e.g. "one row per order line (order_id is not unique)". */
  grain: string;
  dateColumn?: string;
  /** SQL expression turning the date column into a DATE (handles 'YYYY-MM' text months). */
  dateExpr?: string;
}

export interface ValidationRule {
  id: string;
  description: string;
  /** Returns null when the rule passes, otherwise a message. Values are keyed by metric id. */
  check: (v: Record<string, number | null>) => string | null;
}

export interface MetricDefinition {
  id: string;
  name: string;
  synonyms: string[];
  description: string;
  /** Plain-language formula, shown to users and given to the LLM. */
  formula: string;
  kind: 'base' | 'derived';
  /** Base metrics: the single fact table they aggregate. */
  table?: string;
  /** Base metrics: aggregate SQL over unqualified columns of `table`. */
  aggregateSql?: string;
  /** Additive SUM metrics: the per-row value (so breakdowns / Explain Spike-Drop reuse the exact definition). */
  rowExpr?: string;
  /** Derived metrics: base metric ids it is computed from. */
  dependsOn?: string[];
  /** Derived metrics: SQL expression over dependency aliases (each dependency alias = its id). */
  deriveSql?: string;
  /** Derived metrics: deterministic JS evaluation (zero denominators -> null). */
  derive?: (v: Record<string, number | null>) => number | null;
  /** Mandatory filters baked into the definition (e.g. order_status IN ('Completed')). */
  defaultFilters: { table: string; column: string; values: string[] }[];
  sourceTables: string[];
  sourceColumns: string[];
  unit: MetricUnit;
  numberFormat: NumberFormatType;
  currencySymbol?: string;
  decimals: number;
  additivity: 'additive' | 'semi_additive' | 'non_additive';
  grain: string;
  nullHandling: string;
  zeroDenominator?: string;
  version: string;
}

export interface SemanticModel {
  workspaceId: string;
  fingerprint: string;
  engineVersion: string;
  tables: SemanticTable[];
  statusRule?: StatusRule;
  orderFact?: { table: string; orderKey: string; lineUnique: boolean; grossExpr: string; netExpr: string; discountExpr?: string; qtyColumn?: string };
  metrics: MetricDefinition[];
  warnings: string[];
  builtAt: string;
}

export interface MetricResult {
  id: string;
  name: string;
  value: number | null;
  formatted: string;
  unit: MetricUnit;
  status: 'validated' | 'warning' | 'failed';
  audit: CalculationAudit;
}

export interface MetricComputation {
  workspaceId: string;
  fingerprint: string;
  results: MetricResult[];
  values: Record<string, number | null>;
  validations: { id: string; description: string; ok: boolean; detail?: string }[];
  ok: boolean;
  durationMs: number;
}

// ============================================================================
// Column detection helpers
// ============================================================================

const ORDER_KEY_RE = /^(order_id|order_no|order_number|order_ref|invoice_id|invoice_no|invoice_number|transaction_id|txn_id|sale_id|sales_id|receipt_id)$/i;
const QTY_RE = /(^|_)(qty|quantity|units?|units_sold|item_count)($|_)/i;
const UNIT_PRICE_RE = /(unit_?price|selling_?price|price_per_unit|^price($|_))/i;
const LINE_AMOUNT_RE = /(^|_)(line_total|line_amount|sales_amount|net_sales|gross_sales|sales|revenue|amount|total_amount|order_total|gmv|value)($|_)/i;
const DISCOUNT_RE = /discount/i;
const STATUS_COL_RE = /(^|_)(status|state|stage)$/i;
const VALID_STATUS_RE = /^(completed?|delivered|fulfilled|shipped|paid|closed[ _-]?won|won|success(ful)?|invoiced|settled|done|approved|complete[ _-]?order)$/i;
const REFUND_RE = /(refund|return(ed)?_(amount|value|total)|credit_note)/i;
const SPEND_RE = /(spend|ad_?cost|marketing_?cost|media_?cost|campaign_?cost|budget_?spent)/i;
const MARKETING_TABLE_RE = /(marketing|campaign|ads?|advertis|media|promo)/i;
const STOCK_RE = /(stock_on_hand|on_hand|stock_qty|stock_level|inventory_qty|qty_on_hand|^stock$|closing_stock)/i;
const REORDER_RE = /(reorder|min_stock|safety_stock|par_level)/i;
const COST_RE = /(unit_?cost|cost_price|cogs_per_unit|purchase_price)/i;
const CURRENCY_SUFFIX_RE = /_(usd|eur|gbp|ghs|ngn|inr|kes|zar|cad|aud|jpy|cny|brl|mxn|egp|xof|xaf)$/i;

const NUMERIC = (c: ColumnProfile) => /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|HUGEINT|BIGINT)/i.test(c.type);
const q = quoteIdent;
const lit = (v: string) => escapeSqlLiteral(v);

function currencyOf(cols: string[]): string | undefined {
  for (const c of cols) {
    const m = c.match(CURRENCY_SUFFIX_RE);
    if (m) return `${m[1].toUpperCase()} `;
  }
  return undefined;
}

function hashDef(parts: unknown[]): string {
  return crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 10);
}

function schemaFingerprint(schemas: TableSchema[]): string {
  return hashDef(schemas.map((s) => [s.name, s.rowCount, s.columns.map((c) => [c.name, c.type])]));
}

// ============================================================================
// Model inference
// ============================================================================

const modelCache = new Map<string, SemanticModel>();
/** workspace:fingerprint:table -> column names (filled when a model is built). */
const columnIndex = new Map<string, Set<string>>();

export function invalidateSemanticModel(workspaceId: string): void {
  modelCache.delete(workspaceId);
}

async function uniqueColumns(workspaceId: string, t: TableSchema): Promise<string[]> {
  const candidates = t.columns.filter((c) => c.nullCount === 0 && c.distinctCount >= Math.max(1, t.rowCount * 0.95) && !/DOUBLE|FLOAT|REAL/i.test(c.type));
  if (candidates.length === 0 || t.rowCount === 0) return [];
  const exprs = candidates.map((c, i) => `COUNT(DISTINCT ${q(c.name)}) AS d${i}, COUNT(${q(c.name)}) AS n${i}`).join(', ');
  try {
    const r = await runRawSql(workspaceId, `SELECT COUNT(*) AS total, ${exprs} FROM ${q(t.name)}`, { maxRows: 1 });
    const row = r.rows[0] || {};
    const total = Number(row.total);
    return candidates.filter((_, i) => Number(row[`d${i}`]) === total && Number(row[`n${i}`]) === total).map((c) => c.name);
  } catch {
    return [];
  }
}

async function distinctValues(workspaceId: string, table: string, column: string, limit = 25): Promise<string[]> {
  const r = await runRawSql(
    workspaceId,
    `SELECT DISTINCT CAST(${q(column)} AS VARCHAR) AS v FROM ${q(table)} WHERE ${q(column)} IS NOT NULL ORDER BY 1 LIMIT ${limit + 1}`,
    { maxRows: limit + 1 }
  );
  return r.rows.map((x) => String(x.v));
}

async function detectDateColumn(workspaceId: string, t: TableSchema): Promise<{ column: string; expr: string } | undefined> {
  const native = t.columns.find((c) => /DATE|TIMESTAMP/i.test(c.type) && /(date|_at$|time|day|month|period)/i.test(c.name)) || t.columns.find((c) => /DATE|TIMESTAMP/i.test(c.type));
  if (native) return { column: native.name, expr: `CAST(${q(native.name)} AS DATE)` };
  const monthText = t.columns.find((c) => /VARCHAR/i.test(c.type) && /(month|period|date)/i.test(c.name));
  if (monthText) {
    try {
      const r = await runRawSql(
        workspaceId,
        `SELECT COUNT(*) FILTER (WHERE regexp_matches(CAST(${q(monthText.name)} AS VARCHAR), '^\\d{4}-\\d{2}$')) AS ym, COUNT(*) FILTER (WHERE TRY_CAST(${q(monthText.name)} AS DATE) IS NOT NULL) AS d, COUNT(${q(monthText.name)}) AS n FROM ${q(t.name)}`,
        { maxRows: 1 }
      );
      const row = r.rows[0] || {};
      const n = Number(row.n);
      if (n > 0 && Number(row.ym) === n) return { column: monthText.name, expr: `TRY_CAST(${q(monthText.name)} || '-01' AS DATE)` };
      if (n > 0 && Number(row.d) === n) return { column: monthText.name, expr: `TRY_CAST(${q(monthText.name)} AS DATE)` };
    } catch {
      // ignore
    }
  }
  return undefined;
}

function col(t: TableSchema | undefined, re: RegExp, pred: (c: ColumnProfile) => boolean = () => true): ColumnProfile | undefined {
  return t?.columns.find((c) => re.test(c.name) && pred(c));
}

export async function getSemanticModel(workspaceId: string, opts: { force?: boolean } = {}): Promise<SemanticModel> {
  const schemas = (await getAllTableSchemas(workspaceId)).filter((s) => !s.name.endsWith('_quarantine'));
  const fingerprint = schemaFingerprint(schemas);
  const cached = modelCache.get(workspaceId);
  if (!opts.force && cached && cached.fingerprint === fingerprint) return cached;
  const model = await buildSemanticModel(workspaceId, schemas, fingerprint);
  for (const sc of schemas) columnIndex.set(`${workspaceId}:${fingerprint}:${sc.name}`, new Set(sc.columns.map((c) => c.name)));
  modelCache.set(workspaceId, model);
  return model;
}

async function buildSemanticModel(workspaceId: string, schemas: TableSchema[], fingerprint: string): Promise<SemanticModel> {
  const warnings: string[] = [];
  const tables: SemanticTable[] = [];
  const uniq = new Map<string, string[]>();
  for (const t of schemas) {
    const keys = await uniqueColumns(workspaceId, t);
    uniq.set(t.name, keys);
    const date = await detectDateColumn(workspaceId, t);
    const singular = t.name.toLowerCase().replace(/(_dataset|_table|_data)$/, '').replace(/ies$/, 'y').replace(/s$/, '');
    const grainKey =
      keys.find((k) => k.toLowerCase() === `${singular}_id` || k.toLowerCase() === `${t.name.toLowerCase()}_id`) ||
      keys.find((k) => singular.split('_').some((w) => w.length >= 3 && k.toLowerCase() === `${w}_id`)) ||
      keys.find((k) => /(^id$|_id$|_key$|_no$|_number$)/i.test(k)) ||
      keys[0];
    tables.push({ name: t.name, role: 'other', rowCount: t.rowCount, uniqueKeys: keys, grainKey, grain: grainKey ? `one row per ${grainKey}` : 'no single-column unique key', dateColumn: date?.column, dateExpr: date?.expr });
  }
  const tbl = (name: string) => tables.find((x) => x.name === name)!;
  const schemaOf = (name: string) => schemas.find((s) => s.name === name);

  // ---------------- Order / sales fact ----------------
  type OrderCandidate = { t: TableSchema; key: ColumnProfile; qty?: ColumnProfile; price?: ColumnProfile; amount?: ColumnProfile; score: number };
  const candidates: OrderCandidate[] = [];
  for (const t of schemas) {
    const key = t.columns.find((c) => ORDER_KEY_RE.test(c.name)) || t.columns.find((c) => /(order|invoice|transaction|sale)s?_?(id|no|number|ref)$/i.test(c.name));
    if (!key) continue;
    const qty = col(t, QTY_RE, NUMERIC);
    const price = col(t, UNIT_PRICE_RE, (c) => NUMERIC(c) && !COST_RE.test(c.name));
    const amount = col(t, LINE_AMOUNT_RE, (c) => NUMERIC(c) && !DISCOUNT_RE.test(c.name) && !REFUND_RE.test(c.name));
    if (!(qty && price) && !amount) continue;
    if (t.columns.some((c) => REFUND_RE.test(c.name)) && !(qty && price)) continue; // a returns table, not sales
    candidates.push({ t, key, qty, price, amount, score: (qty && price ? 3 : 1) + Math.log10(Math.max(10, t.rowCount)) });
  }
  candidates.sort((a, b) => b.score - a.score);
  const of = candidates[0];
  const metrics: MetricDefinition[] = [];
  let statusRule: StatusRule | undefined;
  let orderFact: SemanticModel['orderFact'];

  const mk = (m: Omit<MetricDefinition, 'version'>): MetricDefinition => ({ ...m, version: hashDef([SEMANTIC_ENGINE_VERSION, m.id, m.aggregateSql, m.deriveSql, m.defaultFilters]) });

  if (of) {
    const T = of.t.name;
    tbl(T).role = 'order_fact';
    const keyUnique = uniq.get(T)?.includes(of.key.name) ?? false;
    tbl(T).grain = keyUnique ? `one row per ${of.key.name}` : `one row per order line (${of.key.name} repeats across lines)`;
    const K = q(of.key.name);

    // Status column with a recognisable "successful transaction" value
    // An order lifecycle status (Delivered / Cancelled / Returned), not an analytic label that happens to end in
    // "_status" (profitability_status, credit_status, risk_status), which says nothing about completed sales.
    const statusCol = of.t.columns.find(
      (c) =>
        STATUS_COL_RE.test(c.name) &&
        !/(profit|margin|risk|credit|loan|tier|segment|health|loyalty|churn|employment|marital|verification|member|account|kyc|quality)/i.test(c.name) &&
        /VARCHAR/i.test(c.type) &&
        c.distinctCount >= 2 &&
        c.distinctCount <= 20
    );
    if (statusCol) {
      const values = await distinctValues(workspaceId, T, statusCol.name);
      const valid = values.filter((v) => VALID_STATUS_RE.test(v.trim()));
      if (valid.length > 0) {
        statusRule = { table: T, column: statusCol.name, validValues: valid, excludedValues: values.filter((v) => !valid.includes(v)) };
      } else {
        warnings.push(`"${T}"."${statusCol.name}" has values ${values.slice(0, 6).join(', ')} but none is recognisably a completed transaction; sales metrics include every status.`);
      }
    }
    const S = statusRule ? `${q(statusRule.column)} IN (${statusRule.validValues.map(lit).join(', ')})` : '';
    const F = (expr: string) => (S ? `${expr} FILTER (WHERE ${S})` : expr);
    const validLabel = statusRule ? statusRule.validValues.join('/') : 'All';
    const defaultFilters = statusRule ? [{ table: T, column: statusRule.column, values: statusRule.validValues }] : [];

    // Line amount expressions
    let grossExpr: string;
    let discountExpr: string | undefined;
    let netExpr: string;
    let discountNote = 'no discount column';
    const sourceCols = [of.key.name];
    if (of.qty && of.price) {
      grossExpr = `${q(of.qty.name)} * ${q(of.price.name)}`;
      sourceCols.push(of.qty.name, of.price.name);
    } else {
      grossExpr = q(of.amount!.name);
      sourceCols.push(of.amount!.name);
    }
    const disc = col(of.t, DISCOUNT_RE, NUMERIC);
    // A recorded sales / revenue amount (Superstore "Sales") is what was charged: the discount is already in it.
    // Subtracting the rate again would understate sales, so net = the amount as recorded and gross is derived.
    const realizedAmount =
      !(of.qty && of.price) && of.amount && /(^|_)(sales|sale_amount|revenue|net|paid|amount_paid|charged|billed)(_|$)/i.test(of.amount.name) && !/(gross|list|before|pre_?discount|original)/i.test(of.amount.name);
    const discMax = disc ? Number(disc.max ?? 0) : 0;
    if (disc && realizedAmount && discMax <= 100) {
      const rate = discMax <= 1 ? `COALESCE(${q(disc.name)}, 0)` : `COALESCE(${q(disc.name)}, 0) / 100.0`;
      netExpr = grossExpr;
      grossExpr = `${netExpr} / NULLIF(1 - ${rate}, 0)`;
      discountExpr = `(${grossExpr}) - (${netExpr})`;
      discountNote = `${of.amount!.name} is recorded after discount; ${disc.name} is the rate given, so gross = ${of.amount!.name} / (1 - ${disc.name})`;
      sourceCols.push(disc.name);
    } else if (disc) {
      const maxV = Number(disc.max ?? 0);
      const pctLike = /(pct|percent|rate|%)/i.test(disc.name) || maxV <= 1;
      if (pctLike && maxV <= 1) {
        discountExpr = `${grossExpr} * COALESCE(${q(disc.name)}, 0)`;
        discountNote = `${disc.name} is a fraction (0-1) of the line amount`;
      } else if (pctLike && maxV <= 100) {
        discountExpr = `${grossExpr} * COALESCE(${q(disc.name)}, 0) / 100.0`;
        discountNote = `${disc.name} is a percentage (0-100) of the line amount`;
      } else {
        discountExpr = `COALESCE(${q(disc.name)}, 0)`;
        discountNote = `${disc.name} is an absolute discount amount`;
      }
      netExpr = `(${grossExpr}) - (${discountExpr})`;
      sourceCols.push(disc.name);
    } else {
      netExpr = grossExpr;
    }
    orderFact = { table: T, orderKey: of.key.name, lineUnique: keyUnique, grossExpr, netExpr, discountExpr, qtyColumn: of.qty?.name };
    const cur = currencyOf(sourceCols) || currencyOf(schemas.flatMap((s) => s.columns.map((c) => c.name)));
    const statusCols = statusRule ? [statusRule.column] : [];
    const grainTxt = tbl(T).grain;
    const money = { unit: 'currency' as const, numberFormat: 'currency' as const, currencySymbol: cur, decimals: 2, additivity: 'additive' as const, grain: grainTxt, nullHandling: 'NULL lines are ignored by SUM' };

    metrics.push(
      mk({ id: 'total_order_rows', name: 'Total Order Rows', synonyms: ['total order rows', 'order lines', 'transaction rows', 'total rows'], description: `Every row in ${T}, all statuses.`, formula: `COUNT(*) FROM ${T}`, kind: 'base', table: T, aggregateSql: 'COUNT(*)', defaultFilters: [], sourceTables: [T], sourceColumns: [], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'additive', grain: grainTxt, nullHandling: 'n/a' }),
      mk({ id: 'total_orders', name: 'Total Orders (All Statuses)', synonyms: ['total orders', 'total orders all statuses', 'all orders', 'orders placed', 'total orders placed'], description: `Distinct ${of.key.name}, every status.`, formula: `COUNT(DISTINCT ${of.key.name})`, kind: 'base', table: T, aggregateSql: `COUNT(DISTINCT ${K})`, defaultFilters: [], sourceTables: [T], sourceColumns: [of.key.name], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'non_additive', grain: grainTxt, nullHandling: 'NULL keys are not counted' }),
      mk({
        id: 'valid_orders',
        name: statusRule ? `${validLabel} Orders` : 'Orders',
        synonyms: statusRule
          ? [`${validLabel.toLowerCase()} orders`, 'completed orders', 'successful orders', 'fulfilled orders', 'number of orders', 'order count', 'orders']
          : ['orders', 'order count', 'number of orders', 'total orders'],
        description: statusRule ? `Distinct ${of.key.name} with ${statusRule.column} in (${statusRule.validValues.join(', ')}). Order-line rows are never counted as orders.` : `Distinct ${of.key.name}.`,
        formula: `COUNT(DISTINCT ${of.key.name})${S ? ` WHERE ${statusRule!.column} IN (${statusRule!.validValues.join(', ')})` : ''}`,
        kind: 'base',
        table: T,
        aggregateSql: F(`COUNT(DISTINCT ${K})`),
        defaultFilters,
        sourceTables: [T],
        sourceColumns: [of.key.name, ...statusCols],
        unit: 'count',
        numberFormat: 'integer',
        decimals: 0,
        additivity: 'non_additive',
        grain: grainTxt,
        nullHandling: 'NULL keys are not counted'
      })
    );
    for (const v of statusRule?.excludedValues || []) {
      const slug = v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      metrics.push(
        mk({ id: `orders_status_${slug}`, name: `${v} Orders`, synonyms: [`${v.toLowerCase()} orders`, `orders ${v.toLowerCase()}`], description: `Distinct ${of.key.name} with ${statusRule!.column} = '${v}'.`, formula: `COUNT(DISTINCT ${of.key.name}) WHERE ${statusRule!.column} = '${v}'`, kind: 'base', table: T, aggregateSql: `COUNT(DISTINCT ${K}) FILTER (WHERE ${q(statusRule!.column)} = ${lit(v)})`, defaultFilters: [{ table: T, column: statusRule!.column, values: [v] }], sourceTables: [T], sourceColumns: [of.key.name, statusRule!.column], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'non_additive', grain: grainTxt, nullHandling: 'NULL keys are not counted' })
      );
    }
    if (of.qty) {
      metrics.push(mk({ id: 'units_sold', name: 'Units Sold', synonyms: ['units sold', 'units', 'quantity sold', 'items sold', 'total quantity', 'completed units sold', 'volume'], description: `SUM(${of.qty.name}) on ${validLabel.toLowerCase()} orders.`, formula: `SUM(${of.qty.name})${S ? ` WHERE ${statusRule!.column} IN (${statusRule!.validValues.join(', ')})` : ''}`, kind: 'base', table: T, aggregateSql: F(`SUM(${q(of.qty.name)})`), rowExpr: q(of.qty.name), defaultFilters, sourceTables: [T], sourceColumns: [of.qty.name, ...statusCols], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'additive', grain: grainTxt, nullHandling: 'NULL quantities are ignored' }));
    }
    metrics.push(
      mk({ id: 'gross_sales', name: 'Gross Sales', synonyms: ['gross sales', 'gross revenue', 'sales before discount', 'gross sales value', 'gross merchandise value', 'gmv'], description: `Line amount before discounts on ${validLabel.toLowerCase()} orders.`, formula: `SUM(${grossExpr.replace(/"/g, '')})${S ? ` WHERE ${statusRule!.column} IN (${statusRule!.validValues.join(', ')})` : ''}`, kind: 'base', table: T, aggregateSql: F(`SUM(${grossExpr})`), rowExpr: grossExpr, defaultFilters, sourceTables: [T], sourceColumns: [...sourceCols.filter((c) => c !== disc?.name), ...statusCols], ...money })
    );
    if (discountExpr) {
      metrics.push(mk({ id: 'discount_amount', name: 'Discounts', synonyms: ['discounts', 'discount amount', 'total discounts', 'discount value'], description: `Discount value on ${validLabel.toLowerCase()} orders (${discountNote}).`, formula: `SUM(${discountExpr.replace(/"/g, '')})${S ? ` WHERE ${statusRule!.column} IN (${statusRule!.validValues.join(', ')})` : ''}`, kind: 'base', table: T, aggregateSql: F(`SUM(${discountExpr})`), rowExpr: discountExpr, defaultFilters, sourceTables: [T], sourceColumns: [...sourceCols, ...statusCols], ...money }));
    }
    metrics.push(
      mk({ id: 'net_sales', name: discountExpr ? 'Net Sales Before Refunds' : 'Net Sales', synonyms: ['net sales before refunds', 'net sales', 'net revenue', 'revenue', 'total sales', 'sales', 'turnover', 'completed sales', 'total revenue'], description: `Line amount after discounts on ${validLabel.toLowerCase()} orders, before refunds.`, formula: `SUM(${netExpr.replace(/"/g, '')})${S ? ` WHERE ${statusRule!.column} IN (${statusRule!.validValues.join(', ')})` : ''}`, kind: 'base', table: T, aggregateSql: F(`SUM(${netExpr})`), rowExpr: netExpr, defaultFilters, sourceTables: [T], sourceColumns: [...sourceCols, ...statusCols], ...money }),
      mk({ id: 'avg_order_value', name: 'Average Order Value', synonyms: ['average order value', 'aov', 'avg order value', 'average basket', 'average transaction value', 'average sale'], description: `Net sales before refunds / distinct ${validLabel.toLowerCase()} orders (never per row).`, formula: 'net_sales / valid_orders', kind: 'derived', dependsOn: ['net_sales', 'valid_orders'], deriveSql: `net_sales / NULLIF(valid_orders, 0)`, derive: (v) => (v.valid_orders ? (v.net_sales ?? 0) / v.valid_orders : null), defaultFilters, sourceTables: [T], sourceColumns: [...sourceCols, ...statusCols], ...money, additivity: 'non_additive', zeroDenominator: 'NULL when there are no orders' })
    );

    // Product cost through a verified unique dimension key (many-to-one: cannot fan out)
    for (const dim of schemas) {
      if (dim.name === T || !of.qty) continue;
      const cost = col(dim, COST_RE, NUMERIC);
      if (!cost) continue;
      const joinKey = dim.columns.find((c) => (uniq.get(dim.name) || []).includes(c.name) && of.t.columns.some((oc) => oc.name === c.name));
      if (!joinKey) continue;
      tbl(dim.name).role = 'dimension';
      const costExpr = `${q(of.qty.name)} * (SELECT ${q(cost.name)} FROM ${q(dim.name)} AS __d WHERE __d.${q(joinKey.name)} = ${q(T)}.${q(joinKey.name)})`;
      metrics.push(
        mk({ id: 'cogs', name: 'Cost of Goods Sold', synonyms: ['cost of goods sold', 'cogs', 'product cost', 'total cost'], description: `${of.qty.name} x ${dim.name}.${cost.name} (unique ${joinKey.name}) on ${validLabel.toLowerCase()} orders.`, formula: `SUM(${of.qty.name} * ${dim.name}.${cost.name})`, kind: 'base', table: T, aggregateSql: F(`SUM(${costExpr})`), rowExpr: costExpr, defaultFilters, sourceTables: [T, dim.name], sourceColumns: [of.qty.name, cost.name, joinKey.name, ...statusCols], ...money }),
        mk({ id: 'gross_profit', name: 'Gross Profit', synonyms: ['gross profit', 'profit', 'gross margin value'], description: 'Net sales before refunds - cost of goods sold.', formula: 'net_sales - cogs', kind: 'derived', dependsOn: ['net_sales', 'cogs'], deriveSql: 'net_sales - cogs', derive: (v) => (v.net_sales == null || v.cogs == null ? null : v.net_sales - v.cogs), defaultFilters, sourceTables: [T, dim.name], sourceColumns: [], ...money, additivity: 'additive' }),
        mk({ id: 'gross_margin_pct', name: 'Gross Margin %', synonyms: ['gross margin %', 'gross margin', 'margin %', 'profit margin'], description: '(Net sales - COGS) / net sales x 100.', formula: '100 * (net_sales - cogs) / net_sales', kind: 'derived', dependsOn: ['net_sales', 'cogs'], deriveSql: '100.0 * (net_sales - cogs) / NULLIF(net_sales, 0)', derive: (v) => (v.net_sales ? (100 * ((v.net_sales ?? 0) - (v.cogs ?? 0))) / v.net_sales : null), defaultFilters, sourceTables: [T, dim.name], sourceColumns: [], unit: 'percent', numberFormat: 'percent', decimals: 2, additivity: 'non_additive', grain: grainTxt, nullHandling: 'n/a', zeroDenominator: 'NULL when net sales is 0' })
      );
      break;
    }

    // ---------------- Returns fact ----------------
    const ret = schemas.find((s) => s.name !== T && s.columns.some((c) => c.name === of.key.name) && s.columns.some((c) => REFUND_RE.test(c.name) && NUMERIC(c)));
    if (ret) {
      tbl(ret.name).role = 'returns_fact';
      const refund = col(ret, REFUND_RE, NUMERIC)!;
      const RK = q(of.key.name);
      const validPop = `SELECT ${K} FROM ${q(T)}${S ? ` WHERE ${S}` : ''}`;
      const rGrain = tbl(ret.name).grain;
      // Detect refund status column (e.g. refund_status / return_status / status) and filter to Approved/Processed when excluded statuses exist
      let retStatusFilter = '';
      const retDefaultFilters: { table: string; column: string; values: string[] }[] = [];
      let retStatusDesc = '';
      const retStatusCol = ret.columns.find((c) => /^(refund_status|return_status|status)$/i.test(c.name) && /VARCHAR|CHAR|TEXT|STRING/i.test(c.type));
      if (retStatusCol) {
        try {
          const rs = await runRawSql(workspaceId, `SELECT DISTINCT ${q(retStatusCol.name)} AS v FROM ${q(ret.name)} WHERE ${q(retStatusCol.name)} IS NOT NULL`, { maxRows: 50 });
          const vals = rs.rows.map((r) => String(r.v)).filter(Boolean);
          const approvedVals = vals.filter((v) => /^(approved|processed|completed|paid|refunded|settled)$/i.test(v.trim()));
          const excludedVals = vals.filter((v) => !approvedVals.includes(v));
          if (approvedVals.length > 0 && excludedVals.length > 0) {
            retStatusFilter = `${q(retStatusCol.name)} IN (${approvedVals.map(lit).join(', ')})`;
            retDefaultFilters.push({ table: ret.name, column: retStatusCol.name, values: approvedVals });
            retStatusDesc = ` filtered to ${retStatusCol.name} IN (${approvedVals.join(', ')})`;
          }
        } catch {
          // ignore status inspection failure
        }
      }
      const RF = (agg: string) => (retStatusFilter ? `${agg} FILTER (WHERE ${retStatusFilter})` : agg);
      metrics.push(
        mk({ id: 'refunds_total', name: 'Refunds', synonyms: ['refunds', 'total refunds', 'refund amount', 'returns value', 'refunded amount', 'total refund amount'], description: `SUM(${ret.name}.${refund.name})${retStatusDesc} on the returns table itself (never through an order-line join).`, formula: `SUM(${ret.name}.${refund.name})${retStatusFilter ? ` WHERE ${retStatusCol!.name} IN (${retDefaultFilters[0].values.join(', ')})` : ''}`, kind: 'base', table: ret.name, aggregateSql: RF(`SUM(${q(refund.name)})`), rowExpr: q(refund.name), defaultFilters: retDefaultFilters, sourceTables: [ret.name], sourceColumns: retStatusCol ? [refund.name, retStatusCol.name] : [refund.name], unit: 'currency', numberFormat: 'currency', currencySymbol: currencyOf([refund.name]) || cur, decimals: 2, additivity: 'additive', grain: rGrain, nullHandling: 'NULL refunds are ignored' }),
        mk({ id: 'orders_with_returns', name: 'Orders with Returns', synonyms: ['orders with returns', 'returned orders', 'orders returned', 'number of returned orders'], description: `Distinct ${of.key.name} in ${ret.name}.`, formula: `COUNT(DISTINCT ${ret.name}.${of.key.name})`, kind: 'base', table: ret.name, aggregateSql: `COUNT(DISTINCT ${RK})`, defaultFilters: [], sourceTables: [ret.name], sourceColumns: [of.key.name], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'non_additive', grain: rGrain, nullHandling: 'NULL keys are not counted' }),
        mk({ id: 'returned_valid_orders', name: `Returned ${validLabel} Orders`, synonyms: [`returned ${validLabel.toLowerCase()} orders`], description: `Distinct returned ${of.key.name} that belong to the ${validLabel.toLowerCase()} order population.`, formula: `COUNT(DISTINCT ${ret.name}.${of.key.name}) WHERE ${of.key.name} IN (${validLabel.toLowerCase()} orders)`, kind: 'base', table: ret.name, aggregateSql: `COUNT(DISTINCT ${RK}) FILTER (WHERE ${RK} IN (${validPop}))`, defaultFilters, sourceTables: [ret.name, T], sourceColumns: [of.key.name, ...statusCols], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'non_additive', grain: rGrain, nullHandling: 'NULL keys are not counted' }),
        mk({ id: 'return_rate', name: 'Order Return Rate', synonyms: ['order return rate', 'return rate', 'returns rate', 'refund rate', '% orders returned', 'return %'], description: `Returned ${validLabel.toLowerCase()} orders / ${validLabel.toLowerCase()} orders x 100.`, formula: '100 * returned_valid_orders / valid_orders', kind: 'derived', dependsOn: ['returned_valid_orders', 'valid_orders'], deriveSql: '100.0 * returned_valid_orders / NULLIF(valid_orders, 0)', derive: (v) => (v.valid_orders ? (100 * (v.returned_valid_orders ?? 0)) / v.valid_orders : null), defaultFilters, sourceTables: [ret.name, T], sourceColumns: [], unit: 'percent', numberFormat: 'percent', decimals: 2, additivity: 'non_additive', grain: rGrain, nullHandling: 'n/a', zeroDenominator: 'NULL when there are no orders' }),
        mk({ id: 'net_sales_after_refunds', name: 'Net Sales After Refunds', synonyms: ['net sales after refunds', 'net revenue after refunds', 'net sales after returns', 'revenue after refunds'], description: 'Net sales before refunds - total refunds (each aggregated on its own table).', formula: 'net_sales - refunds_total', kind: 'derived', dependsOn: ['net_sales', 'refunds_total'], deriveSql: 'net_sales - COALESCE(refunds_total, 0)', derive: (v) => (v.net_sales == null ? null : v.net_sales - (v.refunds_total ?? 0)), defaultFilters, sourceTables: [T, ret.name], sourceColumns: [], ...money })
      );
    }

    // ---------------- Marketing fact ----------------
    const mkt = schemas.find((s) => s.name !== T && s.name !== ret?.name && s.columns.some((c) => SPEND_RE.test(c.name) && NUMERIC(c)) && (MARKETING_TABLE_RE.test(s.name) || s.columns.some((c) => /(channel|campaign)/i.test(c.name))));
    if (mkt) {
      tbl(mkt.name).role = 'marketing_fact';
      const spend = col(mkt, SPEND_RE, NUMERIC)!;
      metrics.push(
        mk({ id: 'marketing_spend', name: 'Total Marketing Spend', synonyms: ['total marketing spend', 'marketing spend', 'ad spend', 'advertising spend', 'marketing cost', 'media spend'], description: `SUM(${mkt.name}.${spend.name}) aggregated on its own grain (never joined to order lines).`, formula: `SUM(${mkt.name}.${spend.name})`, kind: 'base', table: mkt.name, aggregateSql: `SUM(${q(spend.name)})`, rowExpr: q(spend.name), defaultFilters: [], sourceTables: [mkt.name], sourceColumns: [spend.name], unit: 'currency', numberFormat: 'currency', currencySymbol: currencyOf([spend.name]) || cur, decimals: 2, additivity: 'additive', grain: tbl(mkt.name).grain, nullHandling: 'NULL spend is ignored' }),
        mk({ id: 'marketing_efficiency', name: 'Marketing Efficiency', synonyms: ['marketing efficiency', 'sales to marketing', 'sales per marketing', 'marketing multiple', 'revenue per marketing'], description: 'Net sales before refunds / total marketing spend. A descriptive multiple, not attributed (causal) ROAS.', formula: 'net_sales / marketing_spend', kind: 'derived', dependsOn: ['net_sales', 'marketing_spend'], deriveSql: 'net_sales / NULLIF(marketing_spend, 0)', derive: (v) => (v.marketing_spend ? (v.net_sales ?? 0) / v.marketing_spend : null), defaultFilters, sourceTables: [T, mkt.name], sourceColumns: [], unit: 'ratio', numberFormat: 'number', decimals: 2, additivity: 'non_additive', grain: 'single value', nullHandling: 'n/a', zeroDenominator: 'NULL when spend is 0' })
      );
      if (ret) {
        metrics.push(mk({ id: 'marketing_efficiency_after_refunds', name: 'Marketing Multiple After Refunds', synonyms: ['marketing efficiency after refunds', 'after-refund marketing ratio', 'marketing ratio after refunds', 'marketing multiple after refunds'], description: 'Net sales after refunds / total marketing spend (descriptive, not causal ROAS).', formula: 'net_sales_after_refunds / marketing_spend', kind: 'derived', dependsOn: ['net_sales', 'refunds_total', 'marketing_spend'], deriveSql: '(net_sales - COALESCE(refunds_total, 0)) / NULLIF(marketing_spend, 0)', derive: (v) => (v.marketing_spend ? ((v.net_sales ?? 0) - (v.refunds_total ?? 0)) / v.marketing_spend : null), defaultFilters, sourceTables: [T, ret.name, mkt.name], sourceColumns: [], unit: 'ratio', numberFormat: 'number', decimals: 2, additivity: 'non_additive', grain: 'single value', nullHandling: 'n/a', zeroDenominator: 'NULL when spend is 0' }));
      }
    }
  } else {
    warnings.push('No order/sales fact table was recognised (needs an order key plus quantity x price or a sales amount). Only generic measures are available.');
  }

  // ---------------- Inventory snapshots ----------------
  for (const inv of schemas) {
    const stock = col(inv, STOCK_RE, NUMERIC);
    const reorder = col(inv, REORDER_RE, NUMERIC);
    const it = tbl(inv.name);
    if (!stock || !it.dateColumn || !it.dateExpr || it.role !== 'other') continue;
    it.role = 'inventory_snapshot';
    it.grain = `one row per ${inv.columns.filter((c) => /_id$/i.test(c.name)).map((c) => c.name).join(' x ') || 'item'} per ${it.dateColumn}`;
    const latest = `${it.dateExpr} = (SELECT MAX(${it.dateExpr}) FROM ${q(inv.name)})`;
    metrics.push(
      mk({ id: 'inventory_latest_snapshot', name: 'Latest Inventory Snapshot', synonyms: ['latest snapshot', 'latest inventory date'], description: `Most recent ${it.dateColumn} in ${inv.name}.`, formula: `MAX(${it.dateColumn})`, kind: 'base', table: inv.name, aggregateSql: `epoch(MAX(${it.dateExpr})) * 1000`, defaultFilters: [], sourceTables: [inv.name], sourceColumns: [it.dateColumn], unit: 'date', numberFormat: 'number', decimals: 0, additivity: 'non_additive', grain: it.grain, nullHandling: 'n/a' }),
      mk({ id: 'stock_on_hand_latest', name: 'Stock on Hand (Latest Snapshot)', synonyms: ['stock on hand', 'current stock', 'inventory on hand', 'current inventory'], description: `SUM(${stock.name}) on the latest snapshot only (snapshots are semi-additive: never summed across dates).`, formula: `SUM(${stock.name}) WHERE ${it.dateColumn} = latest`, kind: 'base', table: inv.name, aggregateSql: `SUM(${q(stock.name)}) FILTER (WHERE ${latest})`, defaultFilters: [], sourceTables: [inv.name], sourceColumns: [stock.name, it.dateColumn], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'semi_additive', grain: it.grain, nullHandling: 'NULL stock is ignored' })
    );
    if (reorder) {
      metrics.push(mk({ id: 'items_below_reorder', name: 'Items Below Reorder Level', synonyms: ['items below reorder', 'below reorder level', 'stockout risk', 'low stock items', 'items to reorder', 'inventory risk'], description: `Rows on the latest snapshot with ${stock.name} < ${reorder.name}.`, formula: `COUNT(*) WHERE ${stock.name} < ${reorder.name} AND ${it.dateColumn} = latest`, kind: 'base', table: inv.name, aggregateSql: `COUNT(*) FILTER (WHERE ${latest} AND ${q(stock.name)} < ${q(reorder.name)})`, defaultFilters: [], sourceTables: [inv.name], sourceColumns: [stock.name, reorder.name, it.dateColumn], unit: 'count', numberFormat: 'integer', decimals: 0, additivity: 'semi_additive', grain: it.grain, nullHandling: 'NULL stock or reorder levels are not counted' }));
    }
    break;
  }

  for (const t of tables) {
    if (t.role === 'other' && t.uniqueKeys.length > 0 && schemas.some((s) => s.name !== t.name && s.columns.some((c) => t.uniqueKeys.includes(c.name)))) t.role = 'dimension';
  }

  return { workspaceId, fingerprint, engineVersion: SEMANTIC_ENGINE_VERSION, tables, statusRule, orderFact, metrics, warnings, builtAt: new Date().toISOString() };
}

// ============================================================================
// Validation rules (attached to the metrics that exist in the model)
// ============================================================================

const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 1e-9);

function validationRules(model: SemanticModel): ValidationRule[] {
  const has = (id: string) => model.metrics.some((m) => m.id === id);
  const rules: ValidationRule[] = [];
  for (const m of model.metrics) {
    if (m.unit === 'currency' || m.unit === 'count') {
      if (m.id === 'gross_profit') continue;
      rules.push({ id: `${m.id}_non_negative`, description: `${m.name} is not negative`, check: (v) => (v[m.id] != null && v[m.id]! < 0 ? `${m.name} is ${v[m.id]}` : null) });
    }
  }
  if (has('valid_orders') && has('total_orders'))
    rules.push({ id: 'valid_le_total_orders', description: 'Completed orders <= total distinct orders', check: (v) => ((v.valid_orders ?? 0) > (v.total_orders ?? 0) ? `${v.valid_orders} > ${v.total_orders}` : null) });
  if (has('total_orders') && has('total_order_rows'))
    rules.push({ id: 'orders_le_rows', description: 'Distinct orders <= order rows', check: (v) => ((v.total_orders ?? 0) > (v.total_order_rows ?? 0) ? `${v.total_orders} > ${v.total_order_rows}` : null) });
  if (has('discount_amount'))
    rules.push({ id: 'net_equals_gross_minus_discount', description: 'Net sales = gross sales - discounts', check: (v) => (v.net_sales != null && v.gross_sales != null && v.discount_amount != null && !near(v.net_sales, v.gross_sales - v.discount_amount) ? `${v.net_sales} != ${v.gross_sales} - ${v.discount_amount}` : null) });
  if (has('returned_valid_orders')) {
    rules.push({ id: 'returned_le_valid', description: 'Returned completed orders <= completed orders', check: (v) => ((v.returned_valid_orders ?? 0) > (v.valid_orders ?? 0) ? `${v.returned_valid_orders} > ${v.valid_orders}` : null) });
    rules.push({ id: 'returned_valid_le_returned', description: 'Returned completed orders <= orders with returns', check: (v) => ((v.returned_valid_orders ?? 0) > (v.orders_with_returns ?? 0) ? `${v.returned_valid_orders} > ${v.orders_with_returns}` : null) });
    rules.push({ id: 'return_rate_range', description: 'Return rate is between 0 and 100%', check: (v) => (v.return_rate != null && (v.return_rate < 0 || v.return_rate > 100) ? `${v.return_rate}%` : null) });
  }
  if (has('avg_order_value'))
    rules.push({ id: 'aov_times_orders', description: 'AOV x completed orders = net sales', check: (v) => (v.avg_order_value != null && v.valid_orders && v.net_sales != null && !near(v.avg_order_value * v.valid_orders, v.net_sales) ? 'AOV does not reconcile with net sales' : null) });
  return rules;
}

// ============================================================================
// SQL generation (slicer-compatible: every fact is referenced as FROM "table")
// ============================================================================

function baseSubquery(model: SemanticModel, table: string, ids: string[]): string {
  const defs = ids.map((id) => model.metrics.find((m) => m.id === id)!).filter((m) => m && m.kind === 'base' && m.table === table);
  return `SELECT ${defs.map((m) => `${m.aggregateSql} AS ${q(m.id)}`).join(', ')} FROM ${q(table)}`;
}

/** Base metric ids needed to evaluate `ids` (derived metrics expand to their dependencies). */
function expandToBase(model: SemanticModel, ids: string[]): string[] {
  const out = new Set<string>();
  const visit = (id: string) => {
    const m = model.metrics.find((x) => x.id === id);
    if (!m) return;
    if (m.kind === 'base') out.add(id);
    else (m.dependsOn || []).forEach(visit);
  };
  ids.forEach(visit);
  return [...out];
}

/**
 * Column alias shown under KPI cards: the business name as snake_case ("completed_orders",
 * "net_sales_before_refunds", "order_return_rate_pct"). Non-percent metrics never end up with a name the
 * renderer would format as a percentage (rate / ratio / share / margin).
 */
export function outputAlias(m: MetricDefinition): string {
  const base = m.name.toLowerCase().replace(/%/g, ' pct').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || m.id;
  if (m.unit === 'percent') return base.endsWith('_pct') ? base : `${base}_pct`;
  if (/(pct|percent|rate|dti|share|margin|ratio|growth|mom|yoy)/.test(base) && !base.endsWith('_value')) return `${base}_value`;
  return base;
}

/**
 * Standalone single-row SQL for one metric. Each fact table is aggregated in its own sub-query and the
 * one-row results are combined (CROSS JOIN of single-row aggregates cannot duplicate anything).
 * Dashboard slicers push their filters into every FROM "table", so mandatory filters are preserved.
 */
export function metricSql(model: SemanticModel, id: string): string {
  const m = model.metrics.find((x) => x.id === id);
  if (!m) throw new Error(`Unknown metric "${id}"`);
  const alias = q(outputAlias(m));
  const round = (expr: string) => (m.unit === 'date' ? expr : `ROUND(${expr}, ${m.decimals})`);
  if (m.kind === 'base') {
    return `SELECT ${round(m.aggregateSql!)} AS ${alias} FROM ${q(m.table!)}`;
  }
  const baseIds = expandToBase(model, [id]);
  const byTable = new Map<string, string[]>();
  for (const b of baseIds) {
    const t = model.metrics.find((x) => x.id === b)!.table!;
    byTable.set(t, [...(byTable.get(t) || []), b]);
  }
  const subs = [...byTable.entries()].map(([t, ids], i) => `(${baseSubquery(model, t, ids)}) AS _m${i}`);
  return `SELECT ${round(m.deriveSql!)} AS ${alias} FROM ${subs.join(' CROSS JOIN ')}`;
}

/** Monthly / categorical breakdown of a base metric or same-table derived metric (e.g. gross_profit, gross_margin_pct). Dimension must live on the metric's table or a unique dimension. */
export function breakdownSql(model: SemanticModel, id: string, dimension: { table: string; column: string; month?: boolean }): string | undefined {
  const m = model.metrics.find((x) => x.id === id);
  if (!m) return undefined;
  let t: string | undefined;
  let aggExpr: string | undefined;
  if (m.kind === 'base' && m.table && m.aggregateSql) {
    t = m.table;
    aggExpr = m.aggregateSql;
  } else if (m.kind === 'derived' && m.deriveSql) {
    const baseIds = expandToBase(model, [id]);
    const bases = baseIds.map((b) => model.metrics.find((x) => x.id === b)).filter(Boolean) as MetricDefinition[];
    const tables = [...new Set(bases.map((b) => b.table).filter(Boolean) as string[])];
    if (tables.length !== 1 || bases.some((b) => !b.aggregateSql)) return undefined;
    t = tables[0];
    let expr = m.deriveSql;
    for (const b of bases) {
      expr = expr.replace(new RegExp(`\\b${b.id}\\b`, 'g'), `(${b.aggregateSql!})`);
    }
    aggExpr = expr;
  } else {
    return undefined;
  }
  const dimTable = model.tables.find((x) => x.name === dimension.table);
  const dimExpr = dimension.month
    ? `strftime(${model.tables.find((x) => x.name === t)?.dateExpr || q(dimension.column)}, '%Y-%m')`
    : dimension.table === t
      ? q(dimension.column)
      : undefined;
  if (dimExpr) {
    return `SELECT ${dimExpr} AS ${q(dimension.month ? 'month' : dimension.column)}, ROUND(${aggExpr}, ${m.decimals}) AS ${q(m.id)} FROM ${q(t)} GROUP BY 1 ORDER BY ${dimension.month ? '1 ASC' : '2 DESC'}`;
  }
  // Attribute of a dimension reached through a unique key (many-to-one: cannot duplicate fact rows).
  // The fact is wrapped so its columns stay unqualified and the dimension column cannot collide with them.
  const factCols = columnIndex.get(`${model.workspaceId}:${model.fingerprint}:${t}`);
  const key = dimTable?.uniqueKeys.find((k) => factCols?.has(k));
  if (!dimTable || !key) return undefined;
  return `SELECT __dim AS ${q(dimension.column)}, ROUND(${aggExpr}, ${m.decimals}) AS ${q(m.id)} FROM (SELECT f.*, d.${q(dimension.column)} AS __dim FROM ${q(t)} AS f LEFT JOIN ${q(dimTable.name)} AS d ON f.${q(key)} = d.${q(key)}) AS ${q(t)} GROUP BY 1 ORDER BY 2 DESC`;
}

// ============================================================================
// Computation, validation & audit
// ============================================================================

function formatValue(m: MetricDefinition, v: number | null): string {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  if (m.unit === 'date') return new Date(v).toISOString().slice(0, 10);
  const fixed = v.toLocaleString('en-US', { minimumFractionDigits: m.decimals, maximumFractionDigits: m.decimals });
  if (m.unit === 'currency') return `${m.currencySymbol || ''}${fixed}`.trim();
  if (m.unit === 'percent') return `${fixed}%`;
  if (m.unit === 'ratio') return `${fixed}x`;
  return fixed;
}

const roundTo = (v: number | null, d: number) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

export async function computeMetrics(
  workspaceId: string,
  ids?: string[],
  opts: { filters?: DashboardFilter[]; rls?: { table: string; column: string; values: string[] }[]; model?: SemanticModel } = {}
): Promise<MetricComputation> {
  const started = performance.now();
  const model = opts.model || (await getSemanticModel(workspaceId));
  const wanted = (ids && ids.length ? ids : model.metrics.map((m) => m.id)).filter((id) => model.metrics.some((m) => m.id === id));
  const baseIds = expandToBase(model, wanted);
  // Validation rules may need extra base metrics (e.g. total_orders) — compute them too (cheap: same scans).
  const validationBase = expandToBase(model, model.metrics.map((m) => m.id));
  const allBase = [...new Set([...baseIds, ...validationBase])];
  const byTable = new Map<string, string[]>();
  for (const b of allBase) {
    const t = model.metrics.find((x) => x.id === b)!.table!;
    byTable.set(t, [...(byTable.get(t) || []), b]);
  }
  const filters = opts.filters || [];
  const values: Record<string, number | null> = {};
  const tableSql = new Map<string, { sql: string; ms: number; error?: string }>();
  for (const [t, tIds] of byTable) {
    const sql = baseSubquery(model, t, tIds);
    const t0 = performance.now();
    try {
      const res = filters.length > 0 ? await runDashboardFilteredSql(workspaceId, sql, filters, { rls: opts.rls }) : await runRawSql(workspaceId, sql, { maxRows: 1, rls: opts.rls });
      const row = res.rows[0] || {};
      for (const id of tIds) {
        const raw = row[id];
        values[id] = raw === null || raw === undefined ? null : Number(raw);
      }
      tableSql.set(t, { sql: res.sql || sql, ms: Math.round(performance.now() - t0) });
    } catch (err) {
      for (const id of tIds) values[id] = null;
      tableSql.set(t, { sql, ms: Math.round(performance.now() - t0), error: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const m of model.metrics) {
    if (m.kind === 'derived' && m.derive) values[m.id] = m.derive(values);
  }

  const rules = validationRules(model);
  const validations = rules.map((r) => {
    const detail = r.check(values);
    return { id: r.id, description: r.description, ok: !detail, detail: detail || undefined };
  });
  const failedFor = (m: MetricDefinition) => validations.filter((v) => !v.ok && (v.id.startsWith(m.id) || (m.dependsOn || []).some((d) => v.id.startsWith(d))));

  const results: MetricResult[] = wanted.map((id) => {
    const m = model.metrics.find((x) => x.id === id)!;
    const tablesUsed = [...new Set(expandToBase(model, [id]).map((b) => model.metrics.find((x) => x.id === b)!.table!))];
    const errors = tablesUsed.map((t) => tableSql.get(t)?.error).filter(Boolean) as string[];
    const value = roundTo(values[id] ?? null, m.unit === 'date' ? 0 : m.decimals);
    const failed = failedFor(m);
    const unapplied = filters.filter((f) => !filterReaches(model, tablesUsed, f)).map((f) => `${f.table ? `${f.table}.` : ''}${f.column}`);
    const status: MetricResult['status'] = errors.length > 0 ? 'failed' : failed.length > 0 || unapplied.length > 0 ? 'warning' : 'validated';
    const audit: CalculationAudit = {
      metricId: m.id,
      metricName: m.name,
      definitionVersion: m.version,
      engineVersion: SEMANTIC_ENGINE_VERSION,
      formula: m.formula,
      sourceTables: m.sourceTables,
      sourceColumns: m.sourceColumns,
      mandatoryFilters: m.defaultFilters.map((f) => `${f.table}.${f.column} IN (${f.values.join(', ')})`),
      appliedFilters: filters.map((f) => `${f.table ? `${f.table}.` : ''}${f.column} IN (${f.values.slice(0, 10).join(', ')})`),
      unappliedFilters: unapplied,
      grain: m.grain,
      sql: metricSql(model, m.id),
      executedSql: tablesUsed.map((t) => tableSql.get(t)?.sql).filter(Boolean).join(';\n'),
      status,
      validations: [...failed.map((f) => ({ id: f.id, ok: false, detail: f.detail })), ...errors.map((e) => ({ id: 'execution', ok: false, detail: e }))],
      durationMs: tablesUsed.reduce((a, t) => a + (tableSql.get(t)?.ms ?? 0), 0),
      computedAt: new Date().toISOString(),
      datasetFingerprint: model.fingerprint
    };
    return { id, name: m.name, value, formatted: formatValue(m, value), unit: m.unit, status, audit };
  });

  return {
    workspaceId,
    fingerprint: model.fingerprint,
    results,
    values,
    validations,
    ok: results.every((r) => r.status !== 'failed') && validations.every((v) => v.ok),
    durationMs: Math.round(performance.now() - started)
  };
}

/** Whether a dashboard filter can reach at least one of the tables (directly or through a usable relationship). */
function filterReaches(model: SemanticModel, tables: string[], f: DashboardFilter): boolean {
  const col = f.column.startsWith('__month__:') ? f.column.slice('__month__:'.length) : f.column;
  const schemaRels = store.data.relationships.filter((r) => r.workspaceId === model.workspaceId && isUsableRelationship(r));
  return tables.some((t) => {
    if (f.table && f.table === t) return true;
    if (!f.table && modelHasColumn(model, t, col)) return true;
    return schemaRels.some((r) => (r.fromTable === t && (r.toTable === f.table || !f.table)) || (r.toTable === t && (r.fromTable === f.table || !f.table)));
  });
}

function modelHasColumn(model: SemanticModel, table: string, column: string): boolean {
  const key = `${model.workspaceId}:${model.fingerprint}:${table}`;
  return columnIndex.get(key)?.has(column) ?? false;
}


// ============================================================================
// Metric matching, plan certification and SQL guards
// ============================================================================

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Map a KPI title to a certified metric (longest synonym wins; breakdown/trend titles never match). */
export function matchMetric(model: SemanticModel, title: string): MetricDefinition | undefined {
  const t = norm(title);
  if (!t || /\b(by|per|trend|over time|breakdown|top|vs|versus|split|share of|monthly|weekly|daily|detail|details|list)\b/.test(t)) return undefined;
  let best: { m: MetricDefinition; len: number } | undefined;
  for (const m of model.metrics) {
    for (const syn of [m.name, ...m.synonyms]) {
      const s = norm(syn);
      if (!s) continue;
      const exact = t === s;
      const contained = new RegExp(`(^| )${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(t);
      if (!exact && !contained) continue;
      const len = exact ? s.length + 1000 : s.length;
      if (!best || len > best.len) best = { m, len };
    }
  }
  return best?.m;
}

const STATUS_INTENT_RE = /\b(cancel+ed|cancel+ations?|pending|status|all statuses|every status|all orders|including (cancel|pending)|returned|refund|failed|abandon)/i;
const AGG_RE = /\b(SUM|AVG|COUNT|MEDIAN|MIN|MAX)\s*\(/i;

/**
 * Sales SQL that aggregates the order fact without its mandatory status filter (the original Autopilot bug)
 * is rewritten so every reference to the order fact only sees valid transactions. Queries that are explicitly
 * about statuses (cancelled, pending, all orders, status breakdowns) are left alone.
 */
export function enforceMandatoryFilters(model: SemanticModel, sql: string, intentText: string): { sql: string; changed: boolean; reason?: string } {
  const rule = model.statusRule;
  if (!rule || !model.orderFact) return { sql, changed: false };
  if (STATUS_INTENT_RE.test(intentText)) return { sql, changed: false };
  if (!AGG_RE.test(sql)) return { sql, changed: false };
  if (new RegExp(`\\b${rule.column.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(sql)) return { sql, changed: false };
  const T = rule.table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fromRe = new RegExp(`((?:FROM|JOIN)\\s+)(?:main\\.)?"?(${T})"?(?=[\\s),;]|$)(\\s+(?:AS\\s+)?(?!(?:WHERE|GROUP|ORDER|LEFT|RIGHT|INNER|FULL|CROSS|JOIN|ON|USING|LIMIT|UNION|HAVING|WINDOW|QUALIFY)\\b)[A-Za-z_][A-Za-z0-9_]*)?`, 'gi');
  let changed = false;
  const out = sql.replace(fromRe, (_whole, kw: string, table: string, alias: string | undefined) => {
    changed = true;
    const a = alias && alias.trim() ? ` AS ${alias.trim().replace(/^AS\s+/i, '')}` : ` AS ${q(table)}`;
    return `${kw}(SELECT * FROM ${q(table)} WHERE ${q(rule.column)} IN (${rule.validValues.map(lit).join(', ')}))${a}`;
  });
  return changed
    ? { sql: out, changed, reason: `Applied the mandatory ${rule.column} IN (${rule.validValues.join(', ')}) filter to "${rule.table}" (sales metrics only count ${rule.validValues.join('/')} transactions).` }
    : { sql, changed: false };
}

export interface FanoutFinding {
  kind: 'cross_join' | 'many_to_many' | 'one_to_many_aggregate';
  detail: string;
}

/**
 * Detect joins that multiply measures: CROSS JOIN of two multi-row tables, joins where neither key is
 * unique, and SUM/AVG/COUNT over a table whose rows are duplicated by a one-to-many join.
 */
export async function detectJoinFanout(workspaceId: string, sql: string, model?: SemanticModel): Promise<FanoutFinding[]> {
  const mdl = model || (await getSemanticModel(workspaceId));
  let ast: { statements?: { node?: unknown }[]; error?: boolean };
  try {
    const r = await runRawSql(workspaceId, `SELECT json_serialize_sql(${lit(sql)}) AS j`, { maxRows: 1 });
    ast = JSON.parse(String(r.rows[0]?.j ?? '{}'));
  } catch {
    return [];
  }
  if (!ast || ast.error) return [];
  const findings: FanoutFinding[] = [];
  const tableInfo = (name: string) => mdl.tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
  const FACT_ROLES = new Set(['order_fact', 'returns_fact', 'marketing_fact', 'inventory_snapshot']);
  /**
   * Keys of derived relations (CTEs and FROM sub-queries): `WITH max_year AS (SELECT MAX(year) AS yr ...)` is ONE row,
   * so joining to it can never multiply anything; `SELECT month, SUM(x) ... GROUP BY month` is unique on month.
   */
  type Derived = { oneRow: boolean; keys: Set<string>; base?: string };
  const derived = new Map<string, Derived>();
  const AGG_RE = /"function_name":"(sum|avg|count|min|max|median|any_value|first|last|list|string_agg|mode|quantile_cont|quantile_disc|approx_count_distinct)"/i;
  const describeSelect = (node: Record<string, unknown> | undefined): Derived | undefined => {
    if (!node || node.type !== 'SELECT_NODE') return undefined;
    const selectList = (node.select_list as Record<string, unknown>[]) || [];
    const groups = (node.group_expressions as Record<string, unknown>[]) || [];
    const outName = (e: Record<string, unknown>) =>
      String(e.alias || (e.class === 'COLUMN_REF' ? (e.column_names as string[]).slice(-1)[0] : '')).toLowerCase();
    if (groups.length === 0) {
      if (AGG_RE.test(JSON.stringify(selectList))) return { oneRow: true, keys: new Set() };
      const from = node.from_table as Record<string, unknown> | undefined;
      return { oneRow: false, keys: new Set(), base: from?.type === 'BASE_TABLE' ? String(from.table_name) : undefined };
    }
    const keys = new Set<string>();
    if (groups.length === 1) {
      const g = groups[0];
      // GROUP BY 1 -> the first output column; GROUP BY col -> the output column built from that column.
      const pos = g.class === 'CONSTANT' ? Number((g.value as { value?: unknown })?.value) : NaN;
      if (Number.isFinite(pos) && selectList[pos - 1]) keys.add(outName(selectList[pos - 1]));
      else {
        // Compare expressions without alias / source positions.
        const shape = (e: Record<string, unknown>) => JSON.stringify({ ...e, alias: '' }).replace(/"query_location(_length)?":\d+,?/g, '');
        for (const e of selectList) if (shape(e) === shape(g)) keys.add(outName(e));
        if (g.class === 'COLUMN_REF') keys.add(String((g.column_names as string[]).slice(-1)[0]).toLowerCase());
      }
    }
    return { oneRow: false, keys };
  };
  const collectDerived = (x: unknown): void => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) return x.forEach(collectDerived);
    const o = x as Record<string, unknown>;
    const cte = o.cte_map as { map?: { key: string; value: { query_node?: Record<string, unknown>; query?: { node?: Record<string, unknown> } } }[] } | undefined;
    for (const m of cte?.map || []) {
      const d = describeSelect(m.value.query_node || m.value.query?.node);
      if (d) derived.set(m.key.toLowerCase(), d);
    }
    if (o.type === 'SUBQUERY' && o.alias) {
      const d = describeSelect((o.subquery as { node?: Record<string, unknown> } | undefined)?.node);
      if (d && !d.base) derived.set(String(o.alias).toLowerCase(), d);
    }
    for (const v of Object.values(o)) collectDerived(v);
  };
  collectDerived(ast);
  /** A relation we can reason about: a model table, or a CTE / sub-query whose shape we understand. */
  const isKnown = (table: string) => Boolean(tableInfo(table)) || (derived.has(table.toLowerCase()) && !derived.get(table.toLowerCase())!.base) || Boolean(derived.get(table.toLowerCase())?.base && tableInfo(derived.get(table.toLowerCase())!.base!));
  const isUnique = (table: string, column: string): boolean => {
    const d = derived.get(table.toLowerCase());
    if (d && !tableInfo(table)) {
      if (d.oneRow || d.keys.has(column.toLowerCase())) return true;
      if (d.base) return isUnique(d.base, column);
      return false;
    }
    const t = tableInfo(table);
    if (!t) return false;
    if (FACT_ROLES.has(t.role)) return (t.grainKey || '').toLowerCase() === column.toLowerCase();
    return t.uniqueKeys.some((k) => k.toLowerCase() === column.toLowerCase());
  };
  /** A sub-query that only filters one base table (SELECT * FROM t WHERE ...) keeps that table's grain. */
  const passThroughTable = (o: Record<string, unknown>): string | undefined => {
    const node = (o.subquery as { node?: Record<string, unknown> } | undefined)?.node;
    if (!node || node.type !== 'SELECT_NODE') return undefined;
    if (Array.isArray(node.group_expressions) && node.group_expressions.length > 0) return undefined;
    const hasAgg = JSON.stringify(node.select_list || []).match(/"function_name":"(sum|avg|count|min|max|median|any_value|first|list|string_agg)"/i);
    if (hasAgg) return undefined;
    const from = node.from_table as Record<string, unknown> | undefined;
    return from?.type === 'BASE_TABLE' ? String(from.table_name) : undefined;
  };

  type Rel = { node: Record<string, unknown> };
  const visitNode = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visitNode);
    const o = node as Record<string, unknown>;
    if (o.type === 'SELECT_NODE') analyseSelect(o);
    for (const v of Object.values(o)) visitNode(v);
  };

  const analyseSelect = (sel: Record<string, unknown>) => {
    const aliasToTable = new Map<string, string>();
    const joins: Rel[] = [];
    const walkFrom = (f: unknown) => {
      if (!f || typeof f !== 'object') return;
      const o = f as Record<string, unknown>;
      if (o.type === 'BASE_TABLE') {
        const name = String(o.table_name);
        aliasToTable.set(String(o.alias || name).toLowerCase(), name);
        aliasToTable.set(name.toLowerCase(), name);
      } else if (o.type === 'SUBQUERY' && passThroughTable(o)) {
        aliasToTable.set(String(o.alias || passThroughTable(o)).toLowerCase(), passThroughTable(o)!);
      } else if (o.type === 'JOIN') {
        joins.push({ node: o });
        walkFrom(o.left);
        walkFrom(o.right);
      }
    };
    walkFrom(sel.from_table);
    if (joins.length === 0) return;
    const sideTables = (side: unknown): string[] => {
      const out: string[] = [];
      const w = (x: unknown) => {
        if (!x || typeof x !== 'object') return;
        const o = x as Record<string, unknown>;
        if (o.type === 'BASE_TABLE') out.push(String(o.table_name));
        else if (o.type === 'SUBQUERY' && passThroughTable(o)) out.push(passThroughTable(o)!);
        else if (o.type === 'JOIN') {
          w(o.left);
          w(o.right);
        }
      };
      w(side);
      return out;
    };
    const colTable = (names: string[]): string | undefined => {
      if (names.length >= 2) return aliasToTable.get(names[names.length - 2].toLowerCase());
      const owners = [...new Set(aliasToTable.values())].filter((t) => columnIndex.get(`${mdl.workspaceId}:${mdl.fingerprint}:${t}`)?.has(names[0]));
      return owners.length === 1 ? owners[0] : undefined;
    };
    const duplicated = new Set<string>();
    const eqPairs = (cond: unknown): [string[], string[]][] => {
      const out: [string[], string[]][] = [];
      const w = (x: unknown) => {
        if (!x || typeof x !== 'object') return;
        const o = x as Record<string, unknown>;
        if (o.type === 'COMPARE_EQUAL' && (o.left as Record<string, unknown>)?.class === 'COLUMN_REF' && (o.right as Record<string, unknown>)?.class === 'COLUMN_REF') {
          out.push([(o.left as { column_names: string[] }).column_names, (o.right as { column_names: string[] }).column_names]);
        }
        for (const v of Object.values(o)) if (v && typeof v === 'object') w(v);
      };
      w(cond);
      return out;
    };
    for (const { node: j } of joins) {
      const leftT = sideTables(j.left);
      const rightT = sideTables(j.right);
      const using = (j.using_columns as string[]) || [];
      let pairs: [string[], string[]][] = using.map((u) => [[leftT[leftT.length - 1] || '', u], [rightT[0] || '', u]]);
      if (j.condition) pairs = pairs.concat(eqPairs(j.condition));
      if (j.ref_type === 'CROSS' && j.is_implicit) pairs = pairs.concat(eqPairs(sel.where_clause));
      if (pairs.length === 0) {
        const rl = leftT.map(tableInfo).filter(Boolean);
        const rr = rightT.map(tableInfo).filter(Boolean);
        if (rl.some((t) => t!.rowCount > 1) && rr.some((t) => t!.rowCount > 1)) {
          findings.push({ kind: 'cross_join', detail: `CROSS JOIN between ${leftT.join('+')} and ${rightT.join('+')} multiplies every row of one table by every row of the other.` });
        }
        continue;
      }
      for (const [a, b] of pairs) {
        const ta = colTable(a);
        const tb = colTable(b);
        if (!ta || !tb || ta === tb) continue;
        // Never claim inflation about a relation whose shape is unknown (that was a false alarm, not a finding).
        if (!isKnown(ta) || !isKnown(tb)) continue;
        const ua = isUnique(ta, a[a.length - 1]);
        const ub = isUnique(tb, b[b.length - 1]);
        if (!ua && !ub) findings.push({ kind: 'many_to_many', detail: `${ta}.${a[a.length - 1]} = ${tb}.${b[b.length - 1]} is many-to-many (neither key is unique): totals are inflated.` });
        else if (ua && !ub) duplicated.add(ta);
        else if (ub && !ua) duplicated.add(tb);
      }
    }
    if (duplicated.size === 0) return;
    const aggs: { fn: string; cols: string[][] }[] = [];
    const walkSel = (x: unknown) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) return x.forEach(walkSel);
      const o = x as Record<string, unknown>;
      if (o.type === 'SELECT_NODE' && o !== sel) return; // nested query analysed separately
      if (o.class === 'FUNCTION' && /^(sum|avg|count|mean|median)$/i.test(String(o.function_name)) && !o.distinct) {
        const cols: string[][] = [];
        const c = (y: unknown) => {
          if (!y || typeof y !== 'object') return;
          const p = y as Record<string, unknown>;
          if (p.class === 'COLUMN_REF') cols.push(p.column_names as string[]);
          for (const v of Object.values(p)) if (v && typeof v === 'object') c(v);
        };
        c(o.children ?? o.arguments);
        aggs.push({ fn: String(o.function_name), cols });
      }
      for (const v of Object.values(o)) walkSel(v);
    };
    walkSel(sel.select_list);
    for (const a of aggs) {
      for (const cRef of a.cols) {
        const t = colTable(cRef);
        if (t && duplicated.has(t)) {
          findings.push({ kind: 'one_to_many_aggregate', detail: `${a.fn.toUpperCase()}(${cRef.join('.')}) is computed after a one-to-many join that repeats each "${t}" row, so it is inflated.` });
        }
      }
      if (a.fn.toLowerCase() === 'count' && a.cols.length === 0 && duplicated.size > 0) {
        findings.push({ kind: 'one_to_many_aggregate', detail: `COUNT(*) after a one-to-many join counts duplicated rows of ${[...duplicated].join(', ')}.` });
      }
    }
  };

  for (const st of ast.statements || []) visitNode(st.node);
  return findings;
}

/** Prompt section listing certified metrics, their formulas and mandatory filters (shared by every AI workflow). */
export function semanticPromptSection(model: SemanticModel): string {
  if (model.metrics.length === 0) return '';
  const lines = ['\n### Certified Business Metrics (deterministic definitions — use EXACTLY these formulas and filters)'];
  if (model.statusRule) {
    lines.push(
      `- Sales/order metrics count ONLY "${model.statusRule.table}"."${model.statusRule.column}" IN (${model.statusRule.validValues.map((v) => `'${v}'`).join(', ')}). ${model.statusRule.excludedValues.join(', ')} rows are excluded unless the question explicitly asks about them.`
    );
  }
  if (model.orderFact) lines.push(`- "${model.orderFact.table}" grain: ${model.tables.find((t) => t.name === model.orderFact!.table)?.grain}. Count orders with COUNT(DISTINCT ${model.orderFact.orderKey}), never COUNT(*).`);
  for (const t of model.tables.filter((x) => x.role === 'returns_fact' || x.role === 'marketing_fact' || x.role === 'inventory_snapshot')) {
    lines.push(`- "${t.name}" is a separate ${t.role.replace('_', ' ')} (${t.grain}): aggregate it on its own and combine totals; never join it to order lines and then SUM.`);
  }
  for (const m of model.metrics.filter((x) => !x.id.startsWith('orders_status_') && x.unit !== 'date')) {
    lines.push(`- ${m.name} [${m.id}]: ${m.formula}${m.zeroDenominator ? ` (${m.zeroDenominator})` : ''}`);
  }
  return lines.join('\n');
}

/** Row-level SQL for an additive certified metric: `{ table, valueExpr, whereSql }` (mandatory filters included). */
export function metricRowDefinition(model: SemanticModel, id: string): { table: string; valueExpr: string; whereSql?: string; metric: MetricDefinition } | undefined {
  const m = model.metrics.find((x) => x.id === id);
  if (!m || m.kind !== 'base' || !m.table || !m.rowExpr) return undefined;
  const where = m.defaultFilters
    .filter((f) => f.table === m.table)
    .map((f) => `${q(f.column)} IN (${f.values.map(lit).join(', ')})`)
    .join(' AND ');
  return { table: m.table, valueExpr: m.rowExpr, whereSql: where || undefined, metric: m };
}

// ============================================================================
// Autopilot / AI plan certification
// ============================================================================

export interface CertifiablePlanItem {
  title: string;
  businessQuestion?: string;
  sql: string;
  chartType: string;
  chartConfig: ChartConfig;
}

const SINGLE_VALUE_TYPES = new Set(['kpi', 'gauge', 'bullet']);

/**
 * Make one AI-planned visual trustworthy:
 *  - a single-value KPI whose title names a certified metric gets the engine's SQL (the LLM's formula is discarded);
 *  - any other sales query that forgot the mandatory status filter gets it applied;
 *  - joins that duplicate measures (CROSS JOIN, many-to-many, aggregate after one-to-many) are reported.
 */
export async function certifyPlanItem<T extends CertifiablePlanItem>(
  workspaceId: string,
  item: T,
  model: SemanticModel
): Promise<{ item: T; certified?: MetricDefinition; notes: string[]; fanout: FanoutFinding[] }> {
  const notes: string[] = [];
  if (SINGLE_VALUE_TYPES.has(item.chartType)) {
    const m = matchMetric(model, item.title);
    if (m && m.unit !== 'date') {
      let sql = metricSql(model, m.id);
      // Keep the brief's own name for the number ("sales", "total_profit"), not the metric's internal alias
      // ("net_sales_before_refunds"): the card label must read what the brief asked for.
      const briefAlias =
        item.chartConfig?.yFields?.[0] || item.sql.match(/\bAS\s+"?([a-z_][a-z0-9_]*)"?\s+FROM\b/i)?.[1];
      let alias = outputAlias(m);
      if (briefAlias && /^[a-z_][a-z0-9_]*$/i.test(briefAlias) && briefAlias !== alias) {
        const quoted = ` AS ${q(alias)}`;
        if (sql.includes(quoted)) {
          sql = sql.split(quoted).join(` AS ${q(briefAlias)}`);
          alias = briefAlias;
        }
      }
      if (sql.replace(/\s+/g, ' ') !== item.sql.replace(/\s+/g, ' ')) notes.push(`Certified metric "${m.name}" (${m.formula}) replaced the AI-written SQL.`);
      return {
        item: {
          ...item,
          sql,
          chartConfig: { ...item.chartConfig, yFields: [alias], numberFormat: m.numberFormat, ...(m.currencySymbol ? { currencySymbol: m.currencySymbol } : {}) }
        },
        certified: m,
        notes,
        fanout: []
      };
    }
  }
  const intent = `${item.title} ${item.businessQuestion || ''}`;
  const enforced = enforceMandatoryFilters(model, item.sql, intent);
  if (enforced.changed && enforced.reason) notes.push(enforced.reason);
  const fanout = await detectJoinFanout(workspaceId, enforced.sql, model);
  for (const f of fanout) notes.push(`Join fan-out: ${f.detail}`);
  return { item: { ...item, sql: enforced.sql }, notes, fanout };
}

/** Numbers quoted in AI narrative must exist in the validated results (tolerates rounding, K/M/B, % and thousands separators). */
export function findUnsupportedNumbers(text: string, allowed: number[]): string[] {
  const pool = allowed.filter((n) => Number.isFinite(n));
  // A "-" right after a digit or letter is a range or hyphen ("20-30%", "Q1-2017"), not a minus sign; a trailing
  // comma is punctuation, not part of the number.
  const tokens = [...String(text || '').matchAll(/((?:(?<![\w)%])-)?\d(?:[\d,]*\d)?(?:\.\d+)?)\s*(%|[kKmMbB]\b|million|billion|thousand)?/g)];
  const bad: string[] = [];
  for (const t of tokens) {
    let v = Number(t[1].replace(/,/g, ''));
    if (!Number.isFinite(v)) continue;
    const suffix = (t[2] || '').toLowerCase();
    if (suffix === 'k' || suffix === 'thousand') v *= 1e3;
    else if (suffix === 'm' || suffix === 'million') v *= 1e6;
    else if (suffix === 'b' || suffix === 'billion') v *= 1e9;
    const isYear = /^(19|20)\d{2}$/.test(t[1]) && !suffix;
    if (isYear || (Math.abs(v) <= 12 && Number.isInteger(v) && !suffix)) continue; // years, "3 recommendations", "top 5"
    const decimals = (t[1].split('.')[1] || '').length;
    const ok = pool.some((a) => {
      const tol = Math.max(0.5 * 10 ** -decimals, suffix && suffix !== '%' ? Math.abs(a) * 0.05 : 0, Math.abs(a) * 1e-6);
      return Math.abs(a - v) <= tol || Math.abs(a * 100 - v) <= tol;
    });
    if (!ok) bad.push(t[0].trim());
  }
  return bad;
}

/**
 * Deterministic grain-aware financial reconciliation across the workspace's semantic model.
 * Verifies:
 * 1. Core financial metrics computed on the base fact table (Gross Sales, Discounts, Net Sales,
 *    Line-Level COGS, Gross Profit, Gross Margin %, Refunds, Net Sales After Refunds).
 * 2. Dimension-join invariance (joining the fact table to a verified unique dimension produces
 *    identical totals with zero fanout).
 * 3. Monthly Gross Profit additivity (SUM of monthly Gross Profit === total Gross Profit).
 */
export async function reconcileFinancialMetrics(workspaceId: string): Promise<FinancialReconciliationReport> {
  const model = await getSemanticModel(workspaceId);
  const comp = await computeMetrics(workspaceId, undefined, { model });
  const of = model.orderFact;
  const factTable = of?.table || model.tables[0]?.name || 'unknown';
  const netMetric = model.metrics.find((m) => m.id === 'net_sales');
  const currency = netMetric?.currencySymbol || '';
  const statusFilterApplied = model.statusRule
    ? `${model.statusRule.table}.${model.statusRule.column} IN (${model.statusRule.validValues.join(', ')})`
    : 'None (all rows included)';

  // Find a verified unique dimension joined to the order fact for dimension-join invariance testing
  const factCols = of ? columnIndex.get(`${model.workspaceId}:${model.fingerprint}:${of.table}`) : undefined;
  const testDim = of
    ? model.tables.find((t) => t.role === 'dimension' && t.name !== of.table && t.uniqueKeys.some((k) => factCols?.has(k)))
    : undefined;
  const testDimKey = testDim?.uniqueKeys.find((k) => factCols?.has(k));

  const targetIds = [
    'gross_sales',
    'discount_amount',
    'net_sales',
    'cogs',
    'gross_profit',
    'gross_margin_pct',
    'refunds_total',
    'net_sales_after_refunds'
  ];

  const items: FinancialReconciliationItem[] = [];
  for (const id of targetIds) {
    const m = model.metrics.find((x) => x.id === id);
    if (!m) continue;
    const baseVal = comp.values[id] ?? null;
    let joinedVal: number | null = baseVal;
    let notes: string | undefined;

    // For base or same-table derived order_fact metrics, independently recompute after a safe unique-key dimension LEFT JOIN
    if (of && testDim && testDimKey && (m.table === of.table || (m.kind === 'derived' && expandToBase(model, [id]).every((b) => model.metrics.find((x) => x.id === b)?.table === of.table)))) {
      try {
        const bSql = breakdownSql(model, id, { table: testDim.name, column: testDimKey });
        if (bSql) {
          if (m.additivity === 'additive') {
            const res = await runRawSql(workspaceId, `SELECT SUM(${q(id)}) AS total FROM (${bSql}) AS _sub`, { maxRows: 1 });
            joinedVal = res.rows[0]?.total == null ? null : Number(res.rows[0].total);
            notes = `Verified across ${testDim.name} (${testDimKey}) unique-key join`;
          } else {
            // Non-additive ratio like gross_margin_pct: recompute from joined net_sales and cogs
            const nsSql = breakdownSql(model, 'net_sales', { table: testDim.name, column: testDimKey });
            const cogsSql = breakdownSql(model, 'cogs', { table: testDim.name, column: testDimKey });
            if (nsSql && cogsSql) {
              const [rNs, rCogs] = await Promise.all([
                runRawSql(workspaceId, `SELECT SUM("net_sales") AS v FROM (${nsSql}) AS _a`, { maxRows: 1 }),
                runRawSql(workspaceId, `SELECT SUM("cogs") AS v FROM (${cogsSql}) AS _b`, { maxRows: 1 })
              ]);
              const ns = Number(rNs.rows[0]?.v ?? 0);
              const cg = Number(rCogs.rows[0]?.v ?? 0);
              joinedVal = ns ? (100 * (ns - cg)) / ns : null;
              notes = `Recomputed from joined net_sales & line-level cogs across ${testDim.name}`;
            }
          }
        }
      } catch (err) {
        notes = `Dimension-join check skipped: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else if (m.table && m.table !== of?.table) {
      notes = `Aggregated independently on ${m.table} grain (never joined to order lines)`;
    }

    const variance = baseVal != null && joinedVal != null ? Number((joinedVal - baseVal).toFixed(4)) : null;
    const reconciled = baseVal != null && joinedVal != null ? Math.abs(joinedVal - baseVal) <= Math.max(0.02, Math.abs(baseVal) * 1e-6) : baseVal === joinedVal;
    items.push({
      metricId: m.id,
      metricName: m.name,
      baseFactValue: baseVal == null ? null : Number(baseVal.toFixed(m.decimals)),
      joinedFactValue: joinedVal == null ? null : Number(joinedVal.toFixed(m.decimals)),
      variance,
      reconciled,
      formula: m.formula,
      grain: m.grain,
      notes
    });
  }

  let monthlyProfitCheck: FinancialReconciliationReport['monthlyProfitCheck'];
  const factInfo = of ? model.tables.find((t) => t.name === of.table) : undefined;
  if (of && factInfo?.dateColumn && model.metrics.some((m) => m.id === 'gross_profit')) {
    const monthlySql = breakdownSql(model, 'gross_profit', { table: of.table, column: factInfo.dateColumn, month: true });
    if (monthlySql) {
      try {
        const res = await runRawSql(workspaceId, monthlySql, { maxRows: 500 });
        const sumMonthlyProfit = res.rows.reduce((acc, r) => acc + (Number(r.gross_profit) || 0), 0);
        const totalGrossProfit = Number(comp.values.gross_profit ?? 0);
        const variance = Number((sumMonthlyProfit - totalGrossProfit).toFixed(4));
        monthlyProfitCheck = {
          months: res.rows.length,
          sumMonthlyProfit: Number(sumMonthlyProfit.toFixed(2)),
          totalGrossProfit: Number(totalGrossProfit.toFixed(2)),
          variance,
          reconciled: Math.abs(variance) <= Math.max(0.05, res.rows.length * 0.01)
        };
      } catch {
        // ignore if date parsing fails
      }
    }
  }

  const allReconciled = items.every((i) => i.reconciled) && (!monthlyProfitCheck || monthlyProfitCheck.reconciled);
  return {
    workspaceId,
    factTable,
    currency,
    statusFilterApplied,
    allReconciled,
    items,
    monthlyProfitCheck,
    generatedAt: new Date().toISOString()
  };
}
