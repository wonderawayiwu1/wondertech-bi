import type {
  CalculatedMeasure,
  DryRunPreviewResult,
  EnrichmentCategory,
  EnrichmentSuggestion,
  TableRelationship,
  TableSchema,
  WorkspaceEnrichmentReport
} from '@wondertech/shared';
import {
  escapeSqlLiteral,
  executeStatement,
  getAllTableSchemas,
  invalidateSchema,
  pickFactTable,
  quoteIdent,
  runRawSql,
  sanitizeTableName,
  validateRelationship
} from './duckdb.js';
import { previewPrepTransform, type WonderPrepOp } from './dataPrepEngine.js';
import { applyDataPrepTransform, recordCustomHistorySnapshot } from './queryEngine.js';
import { newId, store } from './store.js';

// ============================================================================
// WonderPrep Smart Enrichment & Power BI Modeling Engine
// Automatically detects Date Tables, Calculated Columns, Canonical Measures,
// Star-Schema / CLV / Bridge Tables, and Structural Reshaping (Unpivot/Subtotals)
// ============================================================================

const NUMERIC_TYPE_RE = /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|HUGEINT|BIGINT)/i;
const DATE_TYPE_RE = /(DATE|TIME)/i;
const MONTH_COL_RE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)(uary|ruary|ch|il|e|y|ust|tember|ober|ember)?(_\d{2,4})?$/i;
const YEAR_COL_RE = /^(fy_?)?(19\d{2}|20\d{2})$/i;
const QUARTER_COL_RE = /^q[1-4](_\d{2,4})?$/i;

function hasCol(t: TableSchema, name: string): boolean {
  const low = name.toLowerCase();
  return t.columns.some((c) => c.name.toLowerCase() === low);
}

function findCol(t: TableSchema, re: RegExp, typeRe?: RegExp) {
  return t.columns.find((c) => re.test(c.name) && (!typeRe || typeRe.test(c.type)));
}

function hasMeasureName(workspaceId: string, name: string): boolean {
  const low = name.toLowerCase();
  return store.data.measures.some((m) => m.workspaceId === workspaceId && m.name.toLowerCase() === low);
}

/**
 * Inspect the entire workspace and propose accurate, dataset-specific Power BI
 * transformations, calculated columns, date tables, canonical measures, derived
 * tables, and structural reshaping.
 */
export async function analyzeWorkspaceEnrichments(workspaceId: string): Promise<WorkspaceEnrichmentReport> {
  const started = performance.now();
  const schemas = await getAllTableSchemas(workspaceId);
  const suggestions: EnrichmentSuggestion[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (key: string, s: EnrichmentSuggestion) => {
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    suggestions.push(s);
  };

  if (schemas.length === 0) {
    return {
      workspaceId,
      totalSuggestions: 0,
      byCategory: { date_intelligence: 0, calculated_column: 0, measure_kpi: 0, derived_table: 0, reshaping: 0 },
      suggestions: [],
      scannedTables: 0,
      durationMs: Math.round(performance.now() - started)
    };
  }

  const fact = pickFactTable(schemas) || schemas[0];

  // --------------------------------------------------------------------------
  // 1. DATE & CALENDAR INTELLIGENCE
  // --------------------------------------------------------------------------
  const hasDateDim = schemas.some((t) => /^(dim_date|calendar|date_dim|dates|dim_calendar)$/i.test(t.name));
  const tablesWithDates = schemas.filter((t) => t.columns.some((c) => DATE_TYPE_RE.test(c.type)));

  if (!hasDateDim && tablesWithDates.length > 0) {
    const primaryDateCol =
      fact.columns.find((c) => DATE_TYPE_RE.test(c.type)) ||
      tablesWithDates[0].columns.find((c) => DATE_TYPE_RE.test(c.type));
    const linkTable = fact.columns.some((c) => DATE_TYPE_RE.test(c.type)) ? fact.name : tablesWithDates[0].name;

    if (primaryDateCol) {
      pushUnique('dim_date', {
        id: newId('enr'),
        category: 'date_intelligence',
        kind: 'create_dim_date',
        tableName: linkTable,
        targetName: 'dim_date',
        title: 'Generate Master Calendar Dimension Table (dim_date)',
        rationale: `Detected date column "${linkTable}.${primaryDateCol.name}" with no dedicated Calendar table. A gap-free dim_date table unlocks accurate MoM/YoY trends, Fiscal Quarters, Weekend vs Weekday analysis, and Star-Schema filtering.`,
        formulaPreview: `GENERATE_SERIES(MIN(${primaryDateCol.name}), MAX(${primaryDateCol.name}), INTERVAL 1 DAY) → year, quarter, year_month, day_name, is_weekend, fiscal_year`,
        impactBadge: 'Star Schema · Auto-Linked',
        autoRecommended: true,
        op: {
          type: 'create_dim_date',
          sourceTable: linkTable,
          dateColumn: primaryDateCol.name,
          outputTable: 'dim_date'
        }
      });
    }
  }

  for (const t of schemas) {
    if (t.rowCount === 0) continue;
    const qt = quoteIdent(t.name);
    const dateCols = t.columns.filter((c) => DATE_TYPE_RE.test(c.type));

    // Paired date duration / lead time (e.g., order_date -> ship_date / delivered_date)
    const startDate = dateCols.find((c) => /order_date|start_date|created_at|created_date|purchase_date|open_date|signup_date/i.test(c.name));
    const endDate = dateCols.find(
      (c) => c.name !== startDate?.name && /ship_date|deliver|end_date|closed_at|close_date|resolved|completed_at/i.test(c.name)
    );
    if (startDate && endDate && !hasCol(t, 'lead_time_days') && !hasCol(t, 'delivery_days') && !hasCol(t, 'duration_days')) {
      const colName = /ship|deliver/i.test(endDate.name) ? 'delivery_days' : 'duration_days';
      const expr = `DATEDIFF('day', CAST(${quoteIdent(startDate.name)} AS DATE), CAST(${quoteIdent(endDate.name)} AS DATE))`;
      pushUnique(`dur:${t.name}:${colName}`, {
        id: newId('enr'),
        category: 'date_intelligence',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: colName,
        title: `Add "${colName}" lead-time column on ${t.name}`,
        rationale: `Detected paired timeline dates "${startDate.name}" and "${endDate.name}". Computing elapsed days lets you track fulfillment speed, bottlenecks, and SLA performance.`,
        formulaPreview: `${colName} = ${expr}`,
        impactBadge: '+1 Date Metric Col',
        autoRecommended: true,
        op: { type: 'calculated_column', table: t.name, newColumn: colName, expression: expr }
      });
    }

    // SLA / On-Time Flag (delivered_date vs estimated_delivery_date / due_date)
    const actualDate = dateCols.find((c) => /delivered|actual|completed/i.test(c.name));
    const targetDate = dateCols.find((c) => c.name !== actualDate?.name && /estimated|expected|due|promised|target/i.test(c.name));
    if (actualDate && targetDate && !hasCol(t, 'sla_status')) {
      const expr = `CASE WHEN CAST(${quoteIdent(actualDate.name)} AS DATE) <= CAST(${quoteIdent(targetDate.name)} AS DATE) THEN 'On Time' ELSE 'Late' END`;
      pushUnique(`sla:${t.name}`, {
        id: newId('enr'),
        category: 'date_intelligence',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: 'sla_status',
        title: `Add "sla_status" (On Time vs Late) on ${t.name}`,
        rationale: `Detected actual date "${actualDate.name}" and target date "${targetDate.name}". Flags on-time vs delayed fulfillment automatically.`,
        formulaPreview: `sla_status = ${expr}`,
        impactBadge: '+1 SLA Flag Col',
        autoRecommended: true,
        op: { type: 'calculated_column', table: t.name, newColumn: 'sla_status', expression: expr }
      });
    }

    // Year-Month column if table has a date column but no year_month column
    if (dateCols.length > 0 && !t.columns.some((c) => /year_month|month_year|ym$/i.test(c.name))) {
      const dc = dateCols[0];
      pushUnique(`ym:${t.name}:${dc.name}`, {
        id: newId('enr'),
        category: 'date_intelligence',
        kind: 'extract_date_part',
        tableName: t.name,
        targetName: `${dc.name}_month`,
        title: `Extract "${dc.name}_month" (YYYY-MM) on ${t.name}`,
        rationale: `Pre-computing YYYY-MM period strings makes monthly trend charts, cohort pivots, and period slicers instant.`,
        formulaPreview: `${dc.name}_month = strftime(${dc.name}, '%Y-%m')`,
        impactBadge: '+1 Period Col',
        autoRecommended: false,
        op: { type: 'extract_date_part', table: t.name, column: dc.name, part: 'month' }
      });
    }

    // ------------------------------------------------------------------------
    // 2. CALCULATED COLUMNS (Row-Level Business Enrichment)
    // ------------------------------------------------------------------------
    const priceCol = findCol(t, /^(unit_)?price$/i, NUMERIC_TYPE_RE);
    const qtyCol = findCol(t, /^(qty|quantity|units|units_sold|order_qty)$/i, NUMERIC_TYPE_RE);
    const revCol = findCol(t, /(revenue|sales|total_amount|total_revenue|gross_sales|gmv)/i, NUMERIC_TYPE_RE);
    const costCol = findCol(t, /(^cost$|total_cost|cogs|unit_cost|product_cost)/i, NUMERIC_TYPE_RE);
    const profitCol = findCol(t, /(profit|net_income|gross_margin$)/i, NUMERIC_TYPE_RE);
    const discountCol = findCol(t, /(^discount$|discount_rate|discount_pct)/i, NUMERIC_TYPE_RE);

    // Gross Revenue = price * qty
    if (priceCol && qtyCol && !revCol && !hasCol(t, 'gross_revenue')) {
      const expr = `ROUND(TRY_CAST(${quoteIdent(priceCol.name)} AS DOUBLE) * TRY_CAST(${quoteIdent(qtyCol.name)} AS DOUBLE), 2)`;
      pushUnique(`rev:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: 'gross_revenue',
        title: `Add "gross_revenue" (${priceCol.name} × ${qtyCol.name}) on ${t.name}`,
        rationale: `Table has "${priceCol.name}" and "${qtyCol.name}" but no total revenue column. Row-level gross revenue enables accurate SUM(gross_revenue) across all charts.`,
        formulaPreview: `gross_revenue = ROUND(${priceCol.name} * ${qtyCol.name}, 2)`,
        impactBadge: '+1 Financial Col',
        autoRecommended: true,
        op: { type: 'calculated_column', table: t.name, newColumn: 'gross_revenue', expression: expr }
      });
    }

    // Profit = revenue - cost
    if (revCol && costCol && !profitCol && !hasCol(t, 'profit')) {
      const expr = `ROUND(TRY_CAST(${quoteIdent(revCol.name)} AS DOUBLE) - TRY_CAST(${quoteIdent(costCol.name)} AS DOUBLE), 2)`;
      pushUnique(`prof:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: 'profit',
        title: `Add "profit" (${revCol.name} − ${costCol.name}) on ${t.name}`,
        rationale: `Table has "${revCol.name}" and "${costCol.name}" without a profit column. Computing row-level profit unlocks margin analysis and loss-maker detection.`,
        formulaPreview: `profit = ROUND(${revCol.name} - ${costCol.name}, 2)`,
        impactBadge: '+1 Financial Col',
        autoRecommended: true,
        op: { type: 'calculated_column', table: t.name, newColumn: 'profit', expression: expr }
      });
    }

    // Net Revenue = revenue * (1 - discount)
    if (revCol && discountCol && !hasCol(t, 'net_revenue')) {
      const isPctScale = Number(discountCol.max ?? 0) > 1;
      const factor = isPctScale ? `(1.0 - TRY_CAST(${quoteIdent(discountCol.name)} AS DOUBLE) / 100.0)` : `(1.0 - TRY_CAST(${quoteIdent(discountCol.name)} AS DOUBLE))`;
      const expr = `ROUND(TRY_CAST(${quoteIdent(revCol.name)} AS DOUBLE) * ${factor}, 2)`;
      pushUnique(`netrev:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: 'net_revenue',
        title: `Add "net_revenue" after "${discountCol.name}" on ${t.name}`,
        rationale: `Computes post-discount realized revenue per row using "${revCol.name}" and "${discountCol.name}".`,
        formulaPreview: `net_revenue = ROUND(${revCol.name} * ${isPctScale ? `(1 - ${discountCol.name}/100)` : `(1 - ${discountCol.name})`}, 2)`,
        impactBadge: '+1 Financial Col',
        autoRecommended: false,
        op: { type: 'calculated_column', table: t.name, newColumn: 'net_revenue', expression: expr }
      });
    }

    // Profitability Status (when profit has negative values)
    if (profitCol && Number(profitCol.min ?? 0) < 0 && !hasCol(t, 'profitability_status')) {
      const pc = quoteIdent(profitCol.name);
      const expr = `CASE WHEN TRY_CAST(${pc} AS DOUBLE) > 0 THEN 'Profitable' WHEN TRY_CAST(${pc} AS DOUBLE) < 0 THEN 'Loss-Making' ELSE 'Break-Even' END`;
      pushUnique(`profstat:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: 'profitability_status',
        title: `Add "profitability_status" flag on ${t.name}`,
        rationale: `"${profitCol.name}" contains negative values (min: ${profitCol.min}). Flagging Profitable vs Loss-Making rows lets executives slice loss drivers immediately.`,
        formulaPreview: `CASE WHEN ${profitCol.name} > 0 THEN 'Profitable' WHEN < 0 THEN 'Loss-Making' ELSE 'Break-Even' END`,
        impactBadge: '+1 Segment Col',
        autoRecommended: true,
        op: { type: 'calculated_column', table: t.name, newColumn: 'profitability_status', expression: expr }
      });
    }

    // Age Group Banding
    const ageCol = findCol(t, /(^age$|customer_age|user_age|employee_age)/i, NUMERIC_TYPE_RE);
    if (ageCol && ageCol.distinctCount >= 6 && !hasCol(t, 'age_group')) {
      const ac = quoteIdent(ageCol.name);
      const expr = `CASE WHEN ${ac} IS NULL THEN 'Unknown' WHEN ${ac} < 18 THEN 'Under 18' WHEN ${ac} <= 25 THEN '18-25' WHEN ${ac} <= 35 THEN '26-35' WHEN ${ac} <= 50 THEN '36-50' WHEN ${ac} <= 65 THEN '51-65' ELSE '65+' END`;
      pushUnique(`agegrp:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: 'age_group',
        title: `Add "age_group" demographic bands on ${t.name}`,
        rationale: `Groups raw numeric "${ageCol.name}" (${ageCol.distinctCount} distinct values) into clean demographic brackets (18-25, 26-35, 36-50, 51-65, 65+).`,
        formulaPreview: `CASE WHEN ${ageCol.name} <= 25 THEN '18-25' ... ELSE '65+' END`,
        impactBadge: '+1 Banding Col',
        autoRecommended: true,
        op: { type: 'calculated_column', table: t.name, newColumn: 'age_group', expression: expr }
      });
    }

    // Price / Value Tier Quartile Banding
    const tierSource = priceCol || revCol;
    if (tierSource && tierSource.distinctCount >= 12 && t.rowCount >= 20 && !hasCol(t, `${tierSource.name}_tier`)) {
      const tc = quoteIdent(tierSource.name);
      const tierCol = `${tierSource.name}_tier`;
      const expr = `CASE NTILE(4) OVER (ORDER BY TRY_CAST(${tc} AS DOUBLE)) WHEN 1 THEN 'Budget (Q1)' WHEN 2 THEN 'Mid-Range (Q2)' WHEN 3 THEN 'Upper-Mid (Q3)' ELSE 'Premium (Q4)' END`;
      pushUnique(`tier:${t.name}:${tierSource.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: tierCol,
        title: `Add "${tierCol}" (Budget → Premium quartiles) on ${t.name}`,
        rationale: `Buckets continuous "${tierSource.name}" into 4 balanced quartile tiers so you can compare volume and margin by price/value tier.`,
        formulaPreview: `NTILE(4) OVER (ORDER BY ${tierSource.name}) → Budget / Mid-Range / Upper-Mid / Premium`,
        impactBadge: '+1 Tier Col',
        autoRecommended: false,
        op: { type: 'calculated_column', table: t.name, newColumn: tierCol, expression: expr }
      });
    }

    // Full Name Merge (first_name + last_name)
    const firstName = findCol(t, /^first_?name$/i);
    const lastName = findCol(t, /^last_?name$/i);
    if (firstName && lastName && !hasCol(t, 'full_name')) {
      pushUnique(`fullname:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'merge_columns',
        tableName: t.name,
        targetName: 'full_name',
        title: `Merge "${firstName.name}" + "${lastName.name}" into "full_name"`,
        rationale: `Combines split name columns into a single clean label for tables, leaderboards, and slicers.`,
        formulaPreview: `CONCAT_WS(' ', ${firstName.name}, ${lastName.name})`,
        impactBadge: '+1 Text Col',
        autoRecommended: true,
        op: { type: 'merge_columns', table: t.name, columns: [firstName.name, lastName.name], separator: ' ', newColumn: 'full_name' }
      });
    }

    // Email Domain -> B2B vs Consumer segment
    const emailCol = findCol(t, /email/i);
    if (emailCol && !hasCol(t, 'email_segment')) {
      const ec = quoteIdent(emailCol.name);
      const expr = `CASE WHEN LOWER(SPLIT_PART(CAST(${ec} AS VARCHAR), '@', 2)) IN ('gmail.com','yahoo.com','outlook.com','hotmail.com','icloud.com','aol.com','protonmail.com') THEN 'Consumer' WHEN ${ec} LIKE '%@%.%' THEN 'Business (B2B)' ELSE 'Unknown' END`;
      pushUnique(`emailseg:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'calculated_column',
        tableName: t.name,
        targetName: 'email_segment',
        title: `Add "email_segment" (B2B vs Consumer) from "${emailCol.name}"`,
        rationale: `Classifies personal email domains vs corporate domains for instant B2B vs B2C segmentation.`,
        formulaPreview: `SPLIT_PART(${emailCol.name}, '@', 2) → 'Consumer' vs 'Business (B2B)'`,
        impactBadge: '+1 Segment Col',
        autoRecommended: false,
        op: { type: 'calculated_column', table: t.name, newColumn: 'email_segment', expression: expr }
      });
    }

    // Surrogate Key if table has no unique single-column key
    const hasUniqueKey = t.columns.some((c) => c.nullCount === 0 && c.distinctCount === t.rowCount);
    if (!hasUniqueKey && t.rowCount >= 15 && !hasCol(t, 'row_index') && !hasCol(t, 'row_key')) {
      pushUnique(`surrogate:${t.name}`, {
        id: newId('enr'),
        category: 'calculated_column',
        kind: 'index_column',
        tableName: t.name,
        targetName: 'row_key',
        title: `Add unique surrogate key "row_key" on ${t.name}`,
        rationale: `No single column in "${t.name}" is 100% unique. Adding a sequential row_key guarantees reliable row-level identification and drill-through.`,
        formulaPreview: `ROW_NUMBER() OVER () AS row_key`,
        impactBadge: '+1 Primary Key',
        autoRecommended: false,
        op: { type: 'index_column', table: t.name, newColumn: 'row_key' }
      });
    }

    // ------------------------------------------------------------------------
    // 5. STRUCTURAL RESHAPING (Unpivot Wide Period Columns & Subtotal Removal)
    // ------------------------------------------------------------------------
    const periodCols = t.columns.filter(
      (c) => NUMERIC_TYPE_RE.test(c.type) && (MONTH_COL_RE.test(c.name) || YEAR_COL_RE.test(c.name) || QUARTER_COL_RE.test(c.name))
    );
    if (periodCols.length >= 3) {
      const idCols = t.columns.filter((c) => !periodCols.some((p) => p.name === c.name)).map((c) => c.name);
      const outName = `${t.name}_unpivoted`;
      pushUnique(`unpivot:${t.name}`, {
        id: newId('enr'),
        category: 'reshaping',
        kind: 'unpivot_table',
        tableName: t.name,
        targetName: outName,
        title: `Unpivot ${periodCols.length} wide period columns (${periodCols.slice(0, 3).map((c) => c.name).join(', ')}…) on ${t.name}`,
        rationale: `Spreadsheet-style wide period columns cannot be plotted as a continuous time-series or sliced by period. Unpivoting creates clean "period" and "value" columns.`,
        formulaPreview: `UNPIVOT ${t.name} ON (${periodCols.map((c) => c.name).join(', ')}) INTO NAME period VALUE metric_value`,
        impactBadge: 'Wide → Long Reshape',
        autoRecommended: true,
        op: {
          type: 'unpivot_table',
          table: t.name,
          idColumns: idCols,
          valueColumns: periodCols.map((c) => c.name),
          nameColumn: 'period',
          valueColumn: 'metric_value',
          outputTable: outName
        }
      });
    }

    // Detect Excel "Grand Total" / "Subtotal" rows that double-count KPIs!
    if (t.rowCount >= 5 && t.rowCount <= 500_000) {
      const catCols = t.columns.filter((c) => /VARCHAR|TEXT|STRING/i.test(c.type) && c.distinctCount >= 2 && c.distinctCount <= 500).slice(0, 4);
      for (const cc of catCols) {
        try {
          const r = await runRawSql(
            workspaceId,
            `SELECT COUNT(*) AS c FROM ${qt} WHERE LOWER(TRIM(CAST(${quoteIdent(cc.name)} AS VARCHAR))) IN ('total', 'grand total', 'subtotal', 'sub-total', 'all total', 'overall total')`
          );
          const subCnt = Number(r.rows[0]?.c ?? 0);
          if (subCnt > 0 && subCnt < t.rowCount * 0.2) {
            pushUnique(`subtotal:${t.name}:${cc.name}`, {
              id: newId('enr'),
              category: 'reshaping',
              kind: 'remove_subtotal_rows',
              tableName: t.name,
              targetName: cc.name,
              title: `Remove ${subCnt} "Grand Total / Subtotal" row(s) in ${t.name}.${cc.name}`,
              rationale: `Imported Excel summary rows ("Total" / "Grand Total") will DOUBLE-COUNT every SUM() KPI and distort charts. Removing & quarantining them protects total accuracy.`,
              formulaPreview: `WHERE LOWER(TRIM(${cc.name})) NOT IN ('total', 'grand total', 'subtotal', 'all total')`,
              impactBadge: 'Prevents 2x KPI Bug',
              autoRecommended: true,
              op: { type: 'remove_subtotal_rows', table: t.name, column: cc.name, quarantine: true }
            });
          }
        } catch {
          // ignore
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // 3. CANONICAL MEASURES & TIME-INTELLIGENCE KPIs (On Primary Fact Table)
  // --------------------------------------------------------------------------
  if (fact && fact.rowCount > 0) {
    const revCol = findCol(fact, /(revenue|sales|total_amount|total_revenue|gross_sales|gmv|amount)/i, NUMERIC_TYPE_RE);
    const profCol = findCol(fact, /(profit|net_income)/i, NUMERIC_TYPE_RE);
    const costCol = findCol(fact, /(^cost$|total_cost|cogs)/i, NUMERIC_TYPE_RE);
    const qtyCol = findCol(fact, /(qty|quantity|units|units_sold)/i, NUMERIC_TYPE_RE);
    const orderIdCol = findCol(fact, /(order_id|transaction_id|invoice_id|sale_id)/i);
    const custIdCol = findCol(fact, /(customer_id|client_id|user_id|buyer_id|account_id)/i);
    const statusCol = findCol(fact, /(status|order_status|state)$/i);

    if (revCol && profCol && !hasMeasureName(workspaceId, 'Gross Margin %')) {
      const expr = `ROUND(100.0 * SUM(TRY_CAST(${quoteIdent(profCol.name)} AS DOUBLE)) / NULLIF(SUM(TRY_CAST(${quoteIdent(revCol.name)} AS DOUBLE)), 0), 2)`;
      pushUnique('m:margin_pct', {
        id: newId('enr'),
        category: 'measure_kpi',
        kind: 'add_measure',
        tableName: fact.name,
        targetName: 'Gross Margin %',
        title: 'Create Canonical Measure: Gross Margin %',
        rationale: `Computes true ratio SUM(${profCol.name}) / SUM(${revCol.name}) dynamically at any filter/slicer level (never distorted by averaging row percentages).`,
        formulaPreview: expr,
        impactBadge: 'Verified KPI Measure',
        autoRecommended: true,
        measureDef: {
          name: 'Gross Margin %',
          tableName: fact.name,
          expression: expr,
          format: 'percent',
          description: `Dynamic ratio of total ${profCol.name} to total ${revCol.name}.`
        }
      });
    } else if (revCol && costCol && !hasMeasureName(workspaceId, 'Gross Margin %')) {
      const expr = `ROUND(100.0 * (SUM(TRY_CAST(${quoteIdent(revCol.name)} AS DOUBLE)) - SUM(TRY_CAST(${quoteIdent(costCol.name)} AS DOUBLE))) / NULLIF(SUM(TRY_CAST(${quoteIdent(revCol.name)} AS DOUBLE)), 0), 2)`;
      pushUnique('m:margin_pct', {
        id: newId('enr'),
        category: 'measure_kpi',
        kind: 'add_measure',
        tableName: fact.name,
        targetName: 'Gross Margin %',
        title: 'Create Canonical Measure: Gross Margin %',
        rationale: `Computes dynamic Gross Margin % directly from SUM(${revCol.name} - ${costCol.name}) / SUM(${revCol.name}).`,
        formulaPreview: expr,
        impactBadge: 'Verified KPI Measure',
        autoRecommended: true,
        measureDef: {
          name: 'Gross Margin %',
          tableName: fact.name,
          expression: expr,
          format: 'percent',
          description: `Dynamic gross margin percentage.`
        }
      });
    }

    if (revCol && orderIdCol && !hasMeasureName(workspaceId, 'Average Order Value (AOV)')) {
      const expr = `ROUND(SUM(TRY_CAST(${quoteIdent(revCol.name)} AS DOUBLE)) / NULLIF(COUNT(DISTINCT ${quoteIdent(orderIdCol.name)}), 0), 2)`;
      pushUnique('m:aov', {
        id: newId('enr'),
        category: 'measure_kpi',
        kind: 'add_measure',
        tableName: fact.name,
        targetName: 'Average Order Value (AOV)',
        title: 'Create Canonical Measure: Average Order Value (AOV)',
        rationale: `Divides total ${revCol.name} by COUNT(DISTINCT ${orderIdCol.name}) so multi-line orders are never miscounted.`,
        formulaPreview: expr,
        impactBadge: 'Verified KPI Measure',
        autoRecommended: true,
        measureDef: {
          name: 'Average Order Value (AOV)',
          tableName: fact.name,
          expression: expr,
          format: 'currency',
          description: `Average revenue per unique ${orderIdCol.name}.`
        }
      });
    }

    if (revCol && custIdCol && !hasMeasureName(workspaceId, 'Revenue per Customer (ARPU)')) {
      const expr = `ROUND(SUM(TRY_CAST(${quoteIdent(revCol.name)} AS DOUBLE)) / NULLIF(COUNT(DISTINCT ${quoteIdent(custIdCol.name)}), 0), 2)`;
      pushUnique('m:arpu', {
        id: newId('enr'),
        category: 'measure_kpi',
        kind: 'add_measure',
        tableName: fact.name,
        targetName: 'Revenue per Customer (ARPU)',
        title: 'Create Canonical Measure: Revenue per Customer (ARPU)',
        rationale: `Tracks average revenue generated per distinct "${custIdCol.name}" across any segment or region.`,
        formulaPreview: expr,
        impactBadge: 'Verified KPI Measure',
        autoRecommended: true,
        measureDef: {
          name: 'Revenue per Customer (ARPU)',
          tableName: fact.name,
          expression: expr,
          format: 'currency',
          description: `Average revenue per unique customer.`
        }
      });
    }

    if (qtyCol && orderIdCol && !hasMeasureName(workspaceId, 'Units per Order')) {
      const expr = `ROUND(SUM(TRY_CAST(${quoteIdent(qtyCol.name)} AS DOUBLE)) / NULLIF(COUNT(DISTINCT ${quoteIdent(orderIdCol.name)}), 0), 2)`;
      pushUnique('m:upo', {
        id: newId('enr'),
        category: 'measure_kpi',
        kind: 'add_measure',
        tableName: fact.name,
        targetName: 'Units per Order',
        title: 'Create Canonical Measure: Units per Order (Basket Size)',
        rationale: `Measures average basket size across unique orders.`,
        formulaPreview: expr,
        impactBadge: 'Verified KPI Measure',
        autoRecommended: false,
        measureDef: {
          name: 'Units per Order',
          tableName: fact.name,
          expression: expr,
          format: 'number',
          description: `Average units sold per unique order.`
        }
      });
    }

    if (statusCol && !hasMeasureName(workspaceId, 'Cancellation / Return Rate %')) {
      try {
        const stRes = await runRawSql(
          workspaceId,
          `SELECT COUNT(*) AS c FROM ${quoteIdent(fact.name)} WHERE regexp_matches(LOWER(CAST(${quoteIdent(statusCol.name)} AS VARCHAR)), '(cancel|return|refund|void|fail)')`
        );
        if (Number(stRes.rows[0]?.c ?? 0) > 0) {
          const expr = `ROUND(100.0 * SUM(CASE WHEN regexp_matches(LOWER(CAST(${quoteIdent(statusCol.name)} AS VARCHAR)), '(cancel|return|refund|void|fail)') THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2)`;
          pushUnique('m:cancel_rate', {
            id: newId('enr'),
            category: 'measure_kpi',
            kind: 'add_measure',
            tableName: fact.name,
            targetName: 'Cancellation / Return Rate %',
            title: 'Create Canonical Measure: Cancellation / Return Rate %',
            rationale: `Detected cancelled/returned statuses in "${statusCol.name}". Tracks churn/fulfillment loss percentage dynamically.`,
            formulaPreview: expr,
            impactBadge: 'Risk KPI Measure',
            autoRecommended: true,
            measureDef: {
              name: 'Cancellation / Return Rate %',
              tableName: fact.name,
              expression: expr,
              format: 'percent',
              description: `Percentage of records with cancelled, returned, or refunded status.`
            }
          });
        }
      } catch {
        // ignore
      }
    }
  }

  // --------------------------------------------------------------------------
  // 4. DERIVED & STAR-SCHEMA TABLES (CLV, Dim Extraction, Bridge, Auto-Append)
  // --------------------------------------------------------------------------
  if (fact && fact.rowCount >= 10) {
    const custIdCol = findCol(fact, /(customer_id|client_id|user_id|buyer_id|account_id)/i);
    const dateCol = fact.columns.find((c) => DATE_TYPE_RE.test(c.type));
    const revCol = findCol(fact, /(revenue|sales|total_amount|total_revenue|amount|price)/i, NUMERIC_TYPE_RE);

    // Customer Lifetime Value (CLV) & Cohort Summary Table
    if (custIdCol && dateCol && revCol && !schemas.some((t) => t.name === 'customer_clv_summary')) {
      pushUnique('tbl:clv', {
        id: newId('enr'),
        category: 'derived_table',
        kind: 'create_clv_table',
        tableName: fact.name,
        targetName: 'customer_clv_summary',
        title: 'Create Customer Lifetime Value & Cohort Table (customer_clv_summary)',
        rationale: `Aggregates "${fact.name}" by "${custIdCol.name}" to compute first_order_date, cohort_month, total_orders, lifetime_value, avg_order_value, and repeat_buyer flag — ready for retention & VIP analysis.`,
        formulaPreview: `GROUP BY ${custIdCol.name} → cohort_month, total_orders, lifetime_value, is_repeat_buyer`,
        impactBadge: 'Derived Analytics Table',
        autoRecommended: false,
        op: {
          type: 'create_clv_table',
          sourceTable: fact.name,
          customerColumn: custIdCol.name,
          dateColumn: dateCol.name,
          revenueColumn: revCol.name,
          outputTable: 'customer_clv_summary'
        }
      });
    }

    // Flat-File -> Star-Schema Dimension Extraction (if workspace has 1 wide table)
    if (schemas.length === 1 && fact.columns.length >= 8 && fact.rowCount >= 20) {
      const prodKey = findCol(fact, /(product_id|sku|item_id)/i);
      const prodAttrs = fact.columns.filter((c) => c.name !== prodKey?.name && /product|category|sub_?category|brand|model/i.test(c.name));
      if (prodKey && prodAttrs.length >= 2 && !schemas.some((t) => t.name === 'dim_products')) {
        pushUnique('tbl:dim_products', {
          id: newId('enr'),
          category: 'derived_table',
          kind: 'extract_dimension_table',
          tableName: fact.name,
          targetName: 'dim_products',
          title: `Extract Star-Schema Dimension Table "dim_products" from ${fact.name}`,
          rationale: `Normalizes repeated product attributes (${prodAttrs.map((c) => c.name).join(', ')}) into a clean unique dimension table linked to "${fact.name}" via "${prodKey.name}".`,
          formulaPreview: `SELECT DISTINCT ${prodKey.name}, ${prodAttrs.map((c) => c.name).join(', ')} → dim_products`,
          impactBadge: 'Star Schema Dim',
          autoRecommended: false,
          op: {
            type: 'extract_dimension_table',
            sourceTable: fact.name,
            keyColumn: prodKey.name,
            attributeColumns: prodAttrs.map((c) => c.name),
            outputTable: 'dim_products'
          }
        });
      }
    }
  }

  // Bridge Table for Many-to-Many Relationships
  const m2mRels = store.data.relationships.filter(
    (r) => r.workspaceId === workspaceId && (r.cardinality === 'many-to-many' || r.valid === false)
  );
  for (const rel of m2mRels.slice(0, 2)) {
    const bridgeName = sanitizeTableName(`bridge_${rel.fromColumn}`);
    if (!schemas.some((t) => t.name === bridgeName)) {
      pushUnique(`bridge:${bridgeName}`, {
        id: newId('enr'),
        category: 'derived_table',
        kind: 'create_bridge_table',
        tableName: rel.fromTable,
        targetName: bridgeName,
        title: `Create Bridge Table "${bridgeName}" to fix Many-to-Many Join (${rel.fromTable} ↔ ${rel.toTable})`,
        rationale: `"${rel.fromTable}.${rel.fromColumn}" and "${rel.toTable}.${rel.toColumn}" form a many-to-many join that inflates totals. A unique bridge table links both cleanly via safe many-to-one joins.`,
        formulaPreview: `SELECT DISTINCT ${rel.fromColumn} FROM ${rel.fromTable} UNION SELECT DISTINCT ${rel.toColumn} FROM ${rel.toTable}`,
        impactBadge: 'Fixes Fan-Out Join',
        autoRecommended: true,
        op: {
          type: 'create_bridge_table',
          tableA: rel.fromTable,
          colA: rel.fromColumn,
          tableB: rel.toTable,
          colB: rel.toColumn,
          outputTable: bridgeName
        }
      });
    }
  }

  // Auto-Append Partitioned Tables (e.g., sales_2023 + sales_2024 with >=80% matching columns)
  if (schemas.length >= 2) {
    const groups: TableSchema[][] = [];
    const used = new Set<string>();
    // Compare the columns that carry data. Excel sheets often pick up blank, auto-named columns
    // ("column6", "total") from stray formatting or a totals cell; those must not keep a sheet out of
    // the stack (one missing month silently drops its rows from every total).
    const dataCols = (t: TableSchema) =>
      new Set(
        t.columns
          .filter((c) => !(c.nullPercent >= 90 && /^(column_?\d+|unnamed.*|field_?\d+|total|_?wt_.*)$/i.test(c.name)))
          .map((c) => c.name.toLowerCase())
      );
    for (let i = 0; i < schemas.length; i++) {
      if (used.has(schemas[i].name)) continue;
      const colsA = dataCols(schemas[i]);
      if (colsA.size < 3) continue;
      const cluster = [schemas[i]];
      for (let j = i + 1; j < schemas.length; j++) {
        if (used.has(schemas[j].name)) continue;
        const colsB = dataCols(schemas[j]);
        const inter = [...colsA].filter((c) => colsB.has(c)).length;
        const union = new Set([...colsA, ...colsB]).size;
        if (union > 0 && inter / union >= 0.8) {
          cluster.push(schemas[j]);
          used.add(schemas[j].name);
        }
      }
      if (cluster.length >= 2) {
        used.add(schemas[i].name);
        groups.push(cluster);
      }
    }
    for (const grp of groups.slice(0, 2)) {
      const outName = sanitizeTableName(`${grp[0].name.replace(/_?(19|20)\d{2}|_?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec).*/i, '')}_combined`);
      if (!schemas.some((t) => t.name === outName)) {
        pushUnique(`append:${outName}`, {
          id: newId('enr'),
          category: 'derived_table',
          kind: 'append_tables',
          tableName: grp[0].name,
          targetName: outName,
          title: `Consolidate ${grp.length} matching tables (${grp.map((g) => g.name).join(' + ')}) into "${outName}"`,
          rationale: `Detected ${grp.length} tables with >=80% identical schemas. Stacking them with UNION ALL BY NAME creates one unified fact table with a "_source_table" tag.`,
          formulaPreview: `${grp.map((g) => g.name).join(' UNION ALL BY NAME ')} → ${outName}`,
          impactBadge: `Append ${grp.length} Tables`,
          autoRecommended: true,
          op: { type: 'append_tables', tables: grp.map((g) => g.name), outputTable: outName }
        });
      }
    }
  }

  const byCategory: Record<EnrichmentCategory, number> = {
    date_intelligence: 0,
    calculated_column: 0,
    measure_kpi: 0,
    derived_table: 0,
    reshaping: 0
  };
  for (const s of suggestions) byCategory[s.category]++;

  // Sort: autoRecommended first, then reshaping -> date_intelligence -> calculated_column -> derived_table -> measure_kpi
  const catOrder: Record<EnrichmentCategory, number> = {
    reshaping: 0,
    date_intelligence: 1,
    calculated_column: 2,
    derived_table: 3,
    measure_kpi: 4
  };
  suggestions.sort((a, b) => Number(b.autoRecommended) - Number(a.autoRecommended) || catOrder[a.category] - catOrder[b.category]);

  return {
    workspaceId,
    totalSuggestions: suggestions.length,
    byCategory,
    suggestions,
    scannedTables: schemas.length,
    durationMs: Math.round(performance.now() - started)
  };
}

// ============================================================================
// Specialized Enrichment SQL Builders (dim_date, CLV, Dim Extract, Bridge, Subtotals)
// ============================================================================

async function buildEnrichmentSql(
  workspaceId: string,
  op: Record<string, unknown>,
  overrideTarget?: string
): Promise<{ sql: string; targetTable?: string; quarantineSql?: string; whatItWillDo: string }> {
  const kind = String(op.type || '');
  const targetRef = (name: string) => overrideTarget || `main.${quoteIdent(name)}`;

  if (kind === 'create_dim_date') {
    const src = String(op.sourceTable);
    const col = String(op.dateColumn);
    const out = sanitizeTableName(String(op.outputTable || 'dim_date'));
    // Span every date in the workspace, not only the source table: with one sheet per period (Sept-Dec 2018,
    // Jan 2019 ...) a calendar built from one sheet stops at its last day, and every later row then drops out
    // of Year/Quarter/Month filters and any chart that joins the calendar.
    const dateSources: string[] = [`SELECT TRY_CAST(${quoteIdent(col)} AS DATE) AS d FROM main.${quoteIdent(src)}`];
    try {
      for (const t of await getAllTableSchemas(workspaceId)) {
        if (t.name === src || t.name === out || /(_quarantine$|^dim_|^s_\d)/i.test(t.name)) continue;
        for (const c of t.columns) {
          if (/^(DATE|TIMESTAMP)/i.test(c.type)) dateSources.push(`SELECT TRY_CAST(${quoteIdent(c.name)} AS DATE) AS d FROM main.${quoteIdent(t.name)}`);
        }
      }
    } catch {
      // fall back to the source table only
    }
    const sql = `CREATE OR REPLACE TABLE ${targetRef(out)} AS
      WITH bounds AS (
        SELECT
          COALESCE(MIN(d), DATE '2020-01-01') AS min_d,
          COALESCE(MAX(d), CURRENT_DATE) AS max_d
        FROM (${dateSources.join(' UNION ALL ')}) _all_dates
        WHERE d IS NOT NULL AND d BETWEEN DATE '1900-01-01' AND DATE '2100-12-31'
      ),
      cal AS (
        SELECT CAST(d AS DATE) AS date_key
        FROM bounds, generate_series(bounds.min_d, bounds.max_d, INTERVAL 1 DAY) AS t(d)
      )
      SELECT
        date_key,
        EXTRACT(YEAR FROM date_key) AS year,
        EXTRACT(QUARTER FROM date_key) AS quarter_num,
        'Q' || CAST(EXTRACT(QUARTER FROM date_key) AS VARCHAR) || ' ' || CAST(EXTRACT(YEAR FROM date_key) AS VARCHAR) AS quarter_label,
        EXTRACT(MONTH FROM date_key) AS month_num,
        strftime(date_key, '%B') AS month_name,
        strftime(date_key, '%b') AS month_short,
        strftime(date_key, '%Y-%m') AS year_month,
        EXTRACT(WEEK FROM date_key) AS week_of_year,
        EXTRACT(ISODOW FROM date_key) AS day_of_week,
        strftime(date_key, '%A') AS day_name,
        CASE WHEN EXTRACT(ISODOW FROM date_key) IN (6, 7) THEN TRUE ELSE FALSE END AS is_weekend,
        CASE WHEN EXTRACT(MONTH FROM date_key) >= 4 THEN EXTRACT(YEAR FROM date_key) + 1 ELSE EXTRACT(YEAR FROM date_key) END AS fiscal_year
      FROM cal
      ORDER BY date_key`;
    return {
      sql,
      targetTable: out,
      whatItWillDo: `Creates a continuous, gap-free Calendar dimension table "${out}" spanning the full date range of "${src}.${col}" (13 calendar attributes) and links "${src}.${col}" → "${out}.date_key" automatically.`
    };
  }

  if (kind === 'create_clv_table') {
    const src = String(op.sourceTable);
    const cust = quoteIdent(String(op.customerColumn));
    const dt = quoteIdent(String(op.dateColumn));
    const rev = quoteIdent(String(op.revenueColumn));
    const out = sanitizeTableName(String(op.outputTable || 'customer_clv_summary'));
    const sql = `CREATE OR REPLACE TABLE ${targetRef(out)} AS
      SELECT
        ${cust} AS customer_id,
        MIN(CAST(${dt} AS DATE)) AS first_order_date,
        MAX(CAST(${dt} AS DATE)) AS last_order_date,
        strftime(MIN(CAST(${dt} AS DATE)), '%Y-%m') AS cohort_month,
        COUNT(*) AS total_orders,
        ROUND(SUM(TRY_CAST(${rev} AS DOUBLE)), 2) AS lifetime_value,
        ROUND(AVG(TRY_CAST(${rev} AS DOUBLE)), 2) AS avg_order_value,
        CASE WHEN COUNT(*) > 1 THEN TRUE ELSE FALSE END AS is_repeat_buyer
      FROM main.${quoteIdent(src)}
      WHERE ${cust} IS NOT NULL
      GROUP BY 1`;
    return {
      sql,
      targetTable: out,
      whatItWillDo: `Creates derived table "${out}" summarizing every unique customer's first/last order date, cohort month, order count, lifetime value (CLV), AOV, and repeat-buyer status.`
    };
  }

  if (kind === 'extract_dimension_table') {
    const src = String(op.sourceTable);
    const key = String(op.keyColumn);
    const attrs = (op.attributeColumns as string[]) || [];
    const out = sanitizeTableName(String(op.outputTable || `dim_${key.replace(/_id$/i, '')}`));
    const attrExprs = attrs.map((a) => `ANY_VALUE(${quoteIdent(a)}) AS ${quoteIdent(a)}`).join(', ');
    const sql = `CREATE OR REPLACE TABLE ${targetRef(out)} AS
      SELECT ${quoteIdent(key)}${attrExprs ? `, ${attrExprs}` : ''}
      FROM main.${quoteIdent(src)}
      WHERE ${quoteIdent(key)} IS NOT NULL
      GROUP BY ${quoteIdent(key)}`;
    return {
      sql,
      targetTable: out,
      whatItWillDo: `Extracts unique Star-Schema dimension table "${out}" keyed by "${key}" with attributes (${attrs.join(', ')}) and links "${src}.${key}" → "${out}.${key}".`
    };
  }

  if (kind === 'create_bridge_table') {
    const tblA = String(op.tableA);
    const colA = String(op.colA);
    const tblB = String(op.tableB);
    const colB = String(op.colB);
    const out = sanitizeTableName(String(op.outputTable || `bridge_${colA}`));
    const keyCol = sanitizeTableName(colA);
    const sql = `CREATE OR REPLACE TABLE ${targetRef(out)} AS
      SELECT DISTINCT CAST(${quoteIdent(colA)} AS VARCHAR) AS ${quoteIdent(keyCol)} FROM main.${quoteIdent(tblA)} WHERE ${quoteIdent(colA)} IS NOT NULL
      UNION
      SELECT DISTINCT CAST(${quoteIdent(colB)} AS VARCHAR) AS ${quoteIdent(keyCol)} FROM main.${quoteIdent(tblB)} WHERE ${quoteIdent(colB)} IS NOT NULL`;
    return {
      sql,
      targetTable: out,
      whatItWillDo: `Creates unique bridge table "${out}" containing all keys from "${tblA}.${colA}" and "${tblB}.${colB}" and links both tables cleanly via safe many-to-one relationships.`
    };
  }

  if (kind === 'remove_subtotal_rows') {
    const tbl = String(op.table);
    const col = quoteIdent(String(op.column));
    const cond = `LOWER(TRIM(COALESCE(CAST(${col} AS VARCHAR), ''))) IN ('total', 'grand total', 'subtotal', 'sub-total', 'all total', 'overall total')`;
    const quarantineSql =
      op.quarantine && !overrideTarget
        ? `CREATE OR REPLACE TABLE main.${quoteIdent(`${tbl}_quarantine`)} AS SELECT *, 'subtotal_row_removed' AS _quarantine_reason FROM main.${quoteIdent(tbl)} WHERE ${cond}`
        : undefined;
    return {
      sql: `CREATE OR REPLACE TABLE ${targetRef(tbl)} AS SELECT * FROM main.${quoteIdent(tbl)} WHERE NOT (${cond})`,
      targetTable: tbl,
      quarantineSql,
      whatItWillDo: `Removes imported "Total / Grand Total / Subtotal" summary rows from "${tbl}.${String(op.column)}" so SUM() KPIs are never double-counted.`
    };
  }

  throw new Error(`Unsupported enrichment kind: ${kind}`);
}

const CUSTOM_ENRICHMENT_OPS = new Set([
  'create_dim_date',
  'create_clv_table',
  'extract_dimension_table',
  'create_bridge_table',
  'remove_subtotal_rows'
]);

/** Dry-run preview for any EnrichmentSuggestion (zero side-effects!). */
export async function previewEnrichmentSuggestion(
  workspaceId: string,
  suggestion: EnrichmentSuggestion
): Promise<DryRunPreviewResult> {
  const started = performance.now();

  // Measure preview: evaluate the measure SQL live against DuckDB!
  if (suggestion.kind === 'add_measure' && suggestion.measureDef) {
    const m = suggestion.measureDef;
    const sql = `SELECT ${m.expression} AS ${quoteIdent(m.name)} FROM main.${quoteIdent(m.tableName)}`;
    const res = await runRawSql(workspaceId, sql, { maxRows: 5 });
    return {
      ok: true,
      tableName: m.tableName,
      label: suggestion.title,
      whatItWillDo: `Registers verified canonical Measure "${m.name}" (${m.format}) on "${m.tableName}". Current workspace value: ${String(res.rows[0]?.[m.name] ?? '—')}.`,
      sql,
      rowsBefore: 1,
      rowsAfter: 1,
      rowDelta: 0,
      columnsBefore: 0,
      columnsAfter: 1,
      warnings: [],
      sampleBefore: [],
      sampleAfter: res.rows,
      columns: res.columns,
      executionMs: Math.round(performance.now() - started)
    };
  }

  const op = suggestion.op;
  if (!op) throw new Error('Enrichment suggestion has no executable operation.');

  if (!CUSTOM_ENRICHMENT_OPS.has(String(op.type))) {
    return previewPrepTransform(workspaceId, op as WonderPrepOp, suggestion.title);
  }

  // Dry-run specialized enrichment in _wt_preview schema
  const tmpRef = `_wt_preview.${quoteIdent(`enr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`)}`;
  const built = await buildEnrichmentSql(workspaceId, op, tmpRef);
  const liveBuilt = await buildEnrichmentSql(workspaceId, op);
  try {
    await executeStatement(workspaceId, `CREATE SCHEMA IF NOT EXISTS _wt_preview`);
    await executeStatement(workspaceId, built.sql);
    const cntRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM ${tmpRef}`);
    const rowsAfter = Number(cntRes.rows[0]?.c ?? 0);
    const sampleRes = await runRawSql(workspaceId, `SELECT * FROM ${tmpRef} LIMIT 15`);
    const isNewTable = op.type !== 'remove_subtotal_rows';
    let rowsBefore = 0;
    if (!isNewTable && typeof op.table === 'string') {
      const br = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM main.${quoteIdent(op.table)}`);
      rowsBefore = Number(br.rows[0]?.c ?? 0);
    }
    return {
      ok: true,
      tableName: built.targetTable || suggestion.tableName,
      label: suggestion.title,
      whatItWillDo: built.whatItWillDo,
      sql: liveBuilt.sql,
      rowsBefore,
      rowsAfter,
      rowDelta: rowsAfter - rowsBefore,
      columnsBefore: 0,
      columnsAfter: sampleRes.columns.length,
      warnings: [],
      sampleBefore: [],
      sampleAfter: sampleRes.rows,
      columns: sampleRes.columns,
      executionMs: Math.round(performance.now() - started)
    };
  } finally {
    await executeStatement(workspaceId, `DROP TABLE IF EXISTS ${tmpRef}`).catch(() => undefined);
  }
}

/** Execute any EnrichmentSuggestion cleanly, recording snapshots, relationships, or measures! */
export async function applyEnrichmentSuggestion(
  workspaceId: string,
  suggestion: EnrichmentSuggestion
): Promise<{
  ok: boolean;
  actionSummary: string;
  targetName: string;
  executedSql: string;
  relationshipsAdded?: number;
  measureCreated?: CalculatedMeasure;
}> {
  // 1. Canonical Measure creation
  if (suggestion.kind === 'add_measure' && suggestion.measureDef) {
    const m = suggestion.measureDef;
    // Verify expression runs cleanly in DuckDB first!
    const verifySql = `SELECT ${m.expression} AS val FROM main.${quoteIdent(m.tableName)}`;
    const check = await runRawSql(workspaceId, verifySql, { maxRows: 1 });
    const val = check.rows[0]?.val;

    const existing = store.data.measures.find(
      (x) => x.workspaceId === workspaceId && x.name.toLowerCase() === m.name.toLowerCase()
    );
    const created: CalculatedMeasure = existing || {
      id: newId('m'),
      workspaceId,
      name: m.name,
      tableName: m.tableName,
      expression: m.expression,
      format: m.format,
      description: m.description,
      verified: true,
      createdAt: new Date().toISOString()
    };
    if (!existing) {
      store.data.measures.push(created);
      store.save();
    }
    return {
      ok: true,
      actionSummary: `Registered verified Measure "${m.name}" on "${m.tableName}" (current value: ${val ?? '—'}). It is now available across Autopilot, Explore, Dashboards, and WonderBot Chat.`,
      targetName: m.name,
      executedSql: verifySql,
      measureCreated: created
    };
  }

  const op = suggestion.op;
  if (!op) throw new Error('Enrichment suggestion has no executable operation.');

  // 2. Standard WonderPrepOp (calculated_column, merge_columns, unpivot_table, append_tables, index_column, extract_date_part)
  if (!CUSTOM_ENRICHMENT_OPS.has(String(op.type))) {
    const res = await applyDataPrepTransform(workspaceId, op as WonderPrepOp, `Enrich: ${suggestion.title}`);
    store.data.prepSteps.push({
      id: newId('step'),
      workspaceId,
      tableName: suggestion.tableName,
      label: `Enrich: ${suggestion.title}`,
      op,
      enabled: true,
      createdAt: new Date().toISOString(),
      lastRunAt: new Date().toISOString(),
      lastStatus: 'ok'
    });
    store.save();
    return {
      ok: true,
      actionSummary: res.actionSummary || `Applied "${suggestion.title}".`,
      targetName: suggestion.targetName,
      executedSql: res.executedSql
    };
  }

  // 3. Specialized Enrichment Ops (dim_date, CLV, dim extract, bridge, subtotal removal)
  const built = await buildEnrichmentSql(workspaceId, op);
  if (op.type === 'remove_subtotal_rows' && typeof op.table === 'string') {
    await recordCustomHistorySnapshot(workspaceId, op.table, `Before: ${suggestion.title}`);
  }
  if (built.quarantineSql) {
    await executeStatement(workspaceId, built.quarantineSql);
  }
  await executeStatement(workspaceId, built.sql);
  invalidateSchema(workspaceId);

  if (built.targetTable) {
    await recordCustomHistorySnapshot(workspaceId, built.targetTable, `Enrich: ${suggestion.title}`, built.sql);
  }

  // Auto-register verified Star-Schema relationships!
  let relationshipsAdded = 0;
  const addRel = async (fromTable: string, fromColumn: string, toTable: string, toColumn: string) => {
    const exists = store.data.relationships.some(
      (r) =>
        r.workspaceId === workspaceId &&
        r.fromTable === fromTable &&
        r.fromColumn === fromColumn &&
        r.toTable === toTable &&
        r.toColumn === toColumn
    );
    if (exists) return;
    const rawRel: TableRelationship = {
      id: newId('rel'),
      workspaceId,
      fromTable,
      fromColumn,
      toTable,
      toColumn,
      cardinality: 'many-to-one',
      joinType: 'LEFT',
      isAutoDetected: true,
      active: true
    };
    const validated = await validateRelationship(workspaceId, rawRel);
    if (validated.valid !== false) {
      store.data.relationships.push(validated);
      relationshipsAdded++;
    }
  };

  if (op.type === 'create_dim_date' && built.targetTable) {
    await addRel(String(op.sourceTable), String(op.dateColumn), built.targetTable, 'date_key');
  } else if (op.type === 'extract_dimension_table' && built.targetTable) {
    await addRel(String(op.sourceTable), String(op.keyColumn), built.targetTable, String(op.keyColumn));
  } else if (op.type === 'create_bridge_table' && built.targetTable) {
    const keyCol = sanitizeTableName(String(op.colA));
    await addRel(String(op.tableA), String(op.colA), built.targetTable, keyCol);
    await addRel(String(op.tableB), String(op.colB), built.targetTable, keyCol);
  }

  store.data.prepSteps.push({
    id: newId('step'),
    workspaceId,
    tableName: built.targetTable || suggestion.tableName,
    label: `Enrich: ${suggestion.title}`,
    op,
    enabled: true,
    createdAt: new Date().toISOString(),
    lastRunAt: new Date().toISOString(),
    lastStatus: 'ok'
  });
  store.save();

  return {
    ok: true,
    actionSummary: `${built.whatItWillDo}${relationshipsAdded > 0 ? ` (${relationshipsAdded} Star-Schema relationship(s) auto-linked).` : ''}`,
    targetName: built.targetTable || suggestion.targetName,
    executedSql: built.sql,
    relationshipsAdded
  };
}
