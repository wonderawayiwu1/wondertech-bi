import type {
  VisualQueryAST,
  TableRelationship,
  QueryFilter,
  QueryResult
} from '@wondertech/shared';
import { quoteIdent, runRawSql, executeStatement, getAllTableSchemas, isUsableRelationship } from './duckdb.js';
import { store } from './store.js';

function escapeSqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return `'${String(val).replace(/'/g, "''")}'`;
}

interface JoinEdge {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  joinType: string;
}

function findJoinPlan(baseTable: string, neededTables: Set<string>, relationships: TableRelationship[]): JoinEdge[] {
  const active = relationships.filter(isUsableRelationship);
  const visited = new Set<string>([baseTable]);
  const plan: JoinEdge[] = [];

  for (const target of neededTables) {
    if (visited.has(target)) continue;

    // BFS from any already-visited table to target
    const queue: { table: string; path: JoinEdge[] }[] = Array.from(visited).map((t) => ({ table: t, path: [] }));
    const seen = new Set<string>(visited);

    let foundPath: JoinEdge[] | null = null;
    while (queue.length > 0 && !foundPath) {
      const current = queue.shift()!;
      for (const rel of active) {
        let nextTable: string | null = null;
        let edge: JoinEdge | null = null;

        if (rel.fromTable === current.table && !seen.has(rel.toTable)) {
          nextTable = rel.toTable;
          edge = {
            fromTable: rel.fromTable,
            fromColumn: rel.fromColumn,
            toTable: rel.toTable,
            toColumn: rel.toColumn,
            joinType: rel.joinType || 'LEFT'
          };
        } else if (rel.toTable === current.table && !seen.has(rel.fromTable)) {
          nextTable = rel.fromTable;
          edge = {
            fromTable: rel.toTable,
            fromColumn: rel.toColumn,
            toTable: rel.fromTable,
            toColumn: rel.fromColumn,
            joinType: rel.joinType || 'LEFT'
          };
        }

        if (nextTable && edge) {
          seen.add(nextTable);
          const nextPath = [...current.path, edge];
          if (nextTable === target) {
            foundPath = nextPath;
            break;
          }
          queue.push({ table: nextTable, path: nextPath });
        }
      }
    }

    if (foundPath) {
      for (const e of foundPath) {
        if (!visited.has(e.toTable)) {
          visited.add(e.toTable);
          plan.push(e);
        }
      }
    }
  }

  return plan;
}

function buildFilterExpr(f: QueryFilter): string {
  const col = `${quoteIdent(f.table)}.${quoteIdent(f.column)}`;
  switch (f.operator) {
    case 'IS_NULL':
      return `${col} IS NULL`;
    case 'NOT_NULL':
      return `${col} IS NOT NULL`;
    case 'CONTAINS':
      return `CAST(${col} AS VARCHAR) ILIKE ${escapeSqlLiteral(`%${f.value ?? ''}%`)}`;
    case 'IN': {
      const vals = Array.isArray(f.value) ? f.value : String(f.value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (vals.length === 0) return '1=1';
      return `${col} IN (${vals.map(escapeSqlLiteral).join(', ')})`;
    }
    default: {
      const op = ['=', '!=', '>', '>=', '<', '<='].includes(f.operator) ? f.operator : '=';
      return `${col} ${op} ${escapeSqlLiteral(f.value)}`;
    }
  }
}

export function compileVisualQuery(workspaceId: string, ast: VisualQueryAST): string {
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const neededTables = new Set<string>([ast.baseTable]);
  for (const d of ast.dimensions) neededTables.add(d.table);
  for (const m of ast.metrics) neededTables.add(m.table);
  for (const f of ast.filters) neededTables.add(f.table);

  const joins = findJoinPlan(ast.baseTable, neededTables, rels);
  const joinSql = joins
    .map(
      (j) =>
        `${j.joinType} JOIN ${quoteIdent(j.toTable)} ON ${quoteIdent(j.fromTable)}.${quoteIdent(j.fromColumn)} = ${quoteIdent(j.toTable)}.${quoteIdent(j.toColumn)}`
    )
    .join('\n');

  const selectParts: string[] = [];
  const groupAliases: string[] = [];
  const groupPositions: number[] = [];

  for (const d of ast.dimensions) {
    const colRef = `${quoteIdent(d.table)}.${quoteIdent(d.column)}`;
    let expr = colRef;
    if (d.dateBucket && d.dateBucket !== 'none') {
      if (d.dateBucket === 'month') expr = `strftime(TRY_CAST(${colRef} AS DATE), '%Y-%m')`;
      else if (d.dateBucket === 'year') expr = `strftime(TRY_CAST(${colRef} AS DATE), '%Y')`;
      else if (d.dateBucket === 'quarter') expr = `CAST(EXTRACT(YEAR FROM TRY_CAST(${colRef} AS DATE)) AS VARCHAR) || '-Q' || CAST(EXTRACT(QUARTER FROM TRY_CAST(${colRef} AS DATE)) AS VARCHAR)`;
      else if (d.dateBucket === 'week') expr = `strftime(date_trunc('week', TRY_CAST(${colRef} AS DATE)), '%Y-%m-%d')`;
      else if (d.dateBucket === 'day') expr = `strftime(TRY_CAST(${colRef} AS DATE), '%Y-%m-%d')`;
    }
    const alias = d.alias || d.column;
    selectParts.push(`${expr} AS ${quoteIdent(alias)}`);
    groupAliases.push(alias);
    groupPositions.push(selectParts.length);
  }

  const metricAliases: { alias: string; timeIntel?: string }[] = [];
  for (const m of ast.metrics) {
    const colRef = `${quoteIdent(m.table)}.${quoteIdent(m.column)}`;
    let aggExpr: string;
    if (m.customExpression) {
      aggExpr = m.customExpression;
    } else if (m.aggregation === 'COUNT_DISTINCT') {
      aggExpr = `COUNT(DISTINCT ${colRef})`;
    } else if (m.aggregation === 'COUNT') {
      aggExpr = `COUNT(${colRef})`;
    } else {
      aggExpr = `ROUND(${m.aggregation}(CAST(${colRef} AS DOUBLE)), 2)`;
    }
    const alias = m.alias || `${m.aggregation.toLowerCase()}_${m.column}`;
    selectParts.push(`${aggExpr} AS ${quoteIdent(alias)}`);
    metricAliases.push({ alias, timeIntel: m.timeIntelligence });
  }

  if (selectParts.length === 0) {
    return `SELECT * FROM ${quoteIdent(ast.baseTable)} LIMIT ${ast.limit || 200}`;
  }

  const whereParts = ast.filters.map(buildFilterExpr);
  const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
  const groupSql = groupPositions.length ? `GROUP BY ${groupPositions.join(', ')}` : '';

  const orderParts = ast.orderBy.map((o) => `${quoteIdent(o.field)} ${o.direction === 'ASC' ? 'ASC' : 'DESC'}`);
  const orderSql = orderParts.length
    ? `ORDER BY ${orderParts.join(', ')}`
    : groupAliases.length && ast.dimensions[0]?.dateBucket && ast.dimensions[0].dateBucket !== 'none'
      ? `ORDER BY ${quoteIdent(groupAliases[0])} ASC`
      : metricAliases.length
        ? `ORDER BY ${quoteIdent(metricAliases[0].alias)} DESC`
        : '';

  const baseQuery = `SELECT\n  ${selectParts.join(',\n  ')}\nFROM ${quoteIdent(ast.baseTable)}\n${joinSql ? `${joinSql}\n` : ''}${whereSql ? `${whereSql}\n` : ''}${groupSql ? `${groupSql}\n` : ''}`;

  // Apply Top-N + "Others" grouping (Power BI favorite!)
  if (ast.topN?.enabled && ast.topN.n > 0 && groupAliases.length === 1 && metricAliases.length >= 1) {
    const dimCol = quoteIdent(groupAliases[0]);
    const sortMetric = quoteIdent(ast.topN.orderByMetric || metricAliases[0].alias);
    const metricAggs = metricAliases
      .map((ma) => `ROUND(SUM(${quoteIdent(ma.alias)}), 2) AS ${quoteIdent(ma.alias)}`)
      .join(', ');
    if (ast.topN.groupOthers) {
      return `WITH base AS (\n${baseQuery}),\nranked AS (\n  SELECT *, ROW_NUMBER() OVER (ORDER BY ${sortMetric} DESC NULLS LAST) AS _rn FROM base\n),\nbucketed AS (\n  SELECT CASE WHEN _rn <= ${ast.topN.n} THEN CAST(${dimCol} AS VARCHAR) ELSE 'Others' END AS ${dimCol}, ${metricAliases.map((m) => quoteIdent(m.alias)).join(', ')}, _rn FROM ranked\n)\nSELECT ${dimCol}, ${metricAggs} FROM bucketed GROUP BY 1 ORDER BY MIN(_rn) ASC`;
    }
    return `WITH base AS (\n${baseQuery})\nSELECT * FROM base ORDER BY ${sortMetric} DESC LIMIT ${ast.topN.n}`;
  }

  // Apply 1-Click Time Intelligence Window Functions (No DAX needed!)
  const hasTimeIntel = metricAliases.some((m) => m.timeIntel && m.timeIntel !== 'none');
  if (hasTimeIntel && groupAliases.length >= 1) {
    const orderDim = quoteIdent(groupAliases[0]);
    const extraCols: string[] = [];
    for (const m of metricAliases) {
      const mc = quoteIdent(m.alias);
      if (m.timeIntel === 'running_total') {
        extraCols.push(`ROUND(SUM(${mc}) OVER (ORDER BY ${orderDim} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), 2) AS ${quoteIdent(`${m.alias}_running_total`)}`);
      } else if (m.timeIntel === 'rolling_7') {
        extraCols.push(`ROUND(AVG(${mc}) OVER (ORDER BY ${orderDim} ROWS BETWEEN 6 PRECEDING AND CURRENT ROW), 2) AS ${quoteIdent(`${m.alias}_rolling_7`)}`);
      } else if (m.timeIntel === 'rolling_30') {
        extraCols.push(`ROUND(AVG(${mc}) OVER (ORDER BY ${orderDim} ROWS BETWEEN 29 PRECEDING AND CURRENT ROW), 2) AS ${quoteIdent(`${m.alias}_rolling_30`)}`);
      } else if (m.timeIntel === 'mom_pct') {
        extraCols.push(`ROUND(100.0 * (${mc} - LAG(${mc}, 1) OVER (ORDER BY ${orderDim})) / NULLIF(LAG(${mc}, 1) OVER (ORDER BY ${orderDim}), 0), 2) AS ${quoteIdent(`${m.alias}_pop_pct`)}`);
      } else if (m.timeIntel === 'yoy_pct') {
        extraCols.push(`ROUND(100.0 * (${mc} - LAG(${mc}, 12) OVER (ORDER BY ${orderDim})) / NULLIF(LAG(${mc}, 12) OVER (ORDER BY ${orderDim}), 0), 2) AS ${quoteIdent(`${m.alias}_yoy_pct`)}`);
      } else if (m.timeIntel === 'pct_of_total') {
        extraCols.push(`ROUND(100.0 * ${mc} / NULLIF(SUM(${mc}) OVER (), 0), 2) AS ${quoteIdent(`${m.alias}_pct_of_total`)}`);
      } else if (m.timeIntel === 'rank') {
        extraCols.push(`DENSE_RANK() OVER (ORDER BY ${mc} DESC) AS ${quoteIdent(`${m.alias}_rank`)}`);
      }
    }
    const limitSql = ast.limit ? `LIMIT ${ast.limit}` : 'LIMIT 1000';
    return `WITH base AS (\n${baseQuery})\nSELECT *, ${extraCols.join(', ')} FROM base ORDER BY ${orderDim} ASC ${limitSql}`;
  }

  const limitSql = ast.limit ? `LIMIT ${ast.limit}` : 'LIMIT 1000';
  const offsetSql = ast.offset && ast.offset > 0 ? ` OFFSET ${Math.floor(ast.offset)}` : '';
  return `${baseQuery}${orderSql ? `${orderSql}\n` : ''}${limitSql}${offsetSql}`;
}

export function compileVisualCountQuery(workspaceId: string, ast: VisualQueryAST): string {
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const neededTables = new Set<string>([ast.baseTable]);
  for (const f of ast.filters) neededTables.add(f.table);
  const joins = findJoinPlan(ast.baseTable, neededTables, rels);
  const joinSql = joins
    .map(
      (j) =>
        `${j.joinType} JOIN ${quoteIdent(j.toTable)} ON ${quoteIdent(j.fromTable)}.${quoteIdent(j.fromColumn)} = ${quoteIdent(j.toTable)}.${quoteIdent(j.toColumn)}`
    )
    .join('\n');
  const whereSql = ast.filters.length > 0 ? `\nWHERE ${ast.filters.map(buildFilterExpr).join(' AND ')}` : '';
  return `SELECT COUNT(*) AS cnt FROM ${quoteIdent(ast.baseTable)}${joinSql ? `\n${joinSql}` : ''}${whereSql}`;
}

export interface DashboardFilter {
  column: string;
  values: string[];
  /** Table the slicer reads its values from (disambiguates same-named columns in several tables). */
  table?: string;
}

/** Index of each top-level (parenthesis depth 0, outside quotes) occurrence of `re` in `sql`. */
function topLevelMatches(sql: string, re: RegExp): RegExpMatchArray[] {
  const depthAt = (idx: number): number => {
    let depth = 0;
    let quote: string | null = null;
    for (let i = 0; i < idx; i++) {
      const ch = sql[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    return depth;
  };
  const all = [...sql.matchAll(re)];
  const top = all.filter((m) => depthAt(m.index ?? 0) === 0);
  return top.length > 0 ? top : all.slice(0, 1);
}

/**
 * Detect whether a SQL query computes MTD/QTD/YTD/MoM/YoY/as-of-latest-period metrics. Such queries
 * must see every row up to the selected period (so "previous month" exists), not only that month.
 * Identifier words are split on "_" too, so aliases like mom_loan_change or mtd_total are detected.
 */
export function isMtdOrMomQuery(sql: string): boolean {
  if (/\b(MAX\s*\(|LAG\s*\(|LEAD\s*\()/i.test(sql)) return true;
  // "latest period first" ranking: ROW_NUMBER() OVER (ORDER BY <period> DESC)
  if (/ROW_NUMBER\s*\(\s*\)\s*OVER\s*\(\s*ORDER\s+BY\s+[^)]*\bDESC\b/i.test(sql)) return true;
  return /(^|[^a-z])(mtd|qtd|ytd|mom|qoq|yoy|month_to_date|year_to_date|prev_month|prior_month|previous_month|prev_year|prior_year)([^a-z]|$)/i.test(sql);
}

/**
 * Period-over-period KPIs (MoM / QoQ / YoY) must report the relative % change,
 * ROUND(100.0 * (curr - prev) / NULLIF(prev, 0), 2) — never a raw difference (e.g. 279) or a
 * percentage-point difference of two rates. Rewrites the common "latest minus previous ranked period"
 * shape, for any dataset:
 *   SELECT (SELECT v FROM t WHERE rn = 1) - (SELECT v FROM t WHERE rn = 2) AS alias
 *   SELECT ROUND(((SELECT v ... rn = 1) - (SELECT v ... rn = 2)) * 100, 2) AS alias
 * Returns the original SQL when it does not match.
 */
export function normalizePeriodChangeSql(sql: string): { sql: string; changed: boolean; alias?: string } {
  const sub = (n: number) => String.raw`\(\s*SELECT\s+("?\w+"?)\s+FROM\s+("?\w+"?)\s+WHERE\s+("?\w+"?)\s*=\s*` + n + String.raw`\s*\)`;
  const pair = new RegExp(sub(1) + String.raw`\s*-\s*` + sub(2), 'i');
  const m = sql.match(pair);
  if (!m || m[1] !== m[4] || m[2] !== m[5] || m[3] !== m[6]) return { sql, changed: false };
  const curr = `(SELECT ${m[1]} FROM ${m[2]} WHERE ${m[3]} = 1)`;
  const prev = `(SELECT ${m[1]} FROM ${m[2]} WHERE ${m[3]} = 2)`;
  // The final top-level SELECT expression: "SELECT <expr> AS <alias>" at the end of the statement
  const finalSel = /SELECT\s+([\s\S]+?)\s+AS\s+("?)(\w+)\2\s*;?\s*$/i;
  const tailStart = sql.lastIndexOf(m[0]);
  const head = sql.slice(0, sql.lastIndexOf('SELECT', tailStart));
  const tail = sql.slice(head.length);
  const fm = tail.match(finalSel);
  if (!fm || !fm[1].includes(m[0])) return { sql, changed: false };
  // Already a relative change (divides by the previous period)? leave it alone.
  if (/NULLIF\s*\(|\/\s*\(\s*SELECT/i.test(fm[1])) return { sql, changed: false };
  const alias = /(_pct|_percent|_pct_change)$/i.test(fm[3]) ? fm[3] : `${fm[3]}_pct`;
  const rewritten = `${head}SELECT ROUND(100.0 * (${curr} - ${prev}) / NULLIF(${prev}, 0), 2) AS ${alias}`;
  return { sql: rewritten, changed: true, alias };
}

/** Build a predicate for a single table column, supporting virtual `__month__:<dateCol>` slicers. */
function buildColumnPredicate(colName: string, filter: DashboardFilter, mtdAsOfMode: boolean): string {
  if (filter.column.startsWith('__month__:')) {
    const months = filter.values
      .map((v) => v.trim())
      .filter((v) => /^\d{4}-\d{2}$/.test(v));
    if (months.length === 0) return '1=1';
    if (mtdAsOfMode) {
      // Pick the latest selected month so MTD = selected month and MoM = selected month vs prior month!
      const maxMonth = [...months].sort().pop()!;
      return `TRY_CAST(${quoteIdent(colName)} AS DATE) <= LAST_DAY(DATE '${maxMonth}-01')`;
    }
    return `strftime(TRY_CAST(${quoteIdent(colName)} AS DATE), '%Y-%m') IN (${months.map(escapeSqlLiteral).join(', ')})`;
  }
  const values = filter.values.map(escapeSqlLiteral).join(', ');
  return `CAST(${quoteIdent(colName)} AS VARCHAR) IN (${values})`;
}

/**
 * Semi-join condition that keeps rows of `baseTable` related (through up to 3 verified
 * relationships, in either direction) to rows where `table.column IN values`.
 * Semi-joins (IN subqueries) never duplicate rows, so totals stay correct.
 */
function buildRelatedFilter(
  baseTable: string,
  filter: DashboardFilter,
  schemas: { name: string; columns: { name: string }[] }[],
  rels: TableRelationship[],
  mtdAsOfMode = false
): string | null {
  const realColName = filter.column.startsWith('__month__:')
    ? filter.column.slice('__month__:'.length)
    : filter.column;
  const hasCol = (t: string) =>
    schemas.find((s) => s.name === t)?.columns.find((c) => c.name.toLowerCase() === realColName.toLowerCase())?.name;
  const isTarget = (t: string) => !!hasCol(t) && (!filter.table || filter.table === t);

  const direct = isTarget(baseTable) || (!filter.table && hasCol(baseTable));
  if (direct) return buildColumnPredicate(hasCol(baseTable)!, filter, mtdAsOfMode);

  type Step = { table: string; localCol: string; remoteCol: string };
  const edges = (t: string): Step[] => [
    ...rels.filter((r) => r.fromTable === t).map((r) => ({ table: r.toTable, localCol: r.fromColumn, remoteCol: r.toColumn })),
    ...rels.filter((r) => r.toTable === t).map((r) => ({ table: r.fromTable, localCol: r.toColumn, remoteCol: r.fromColumn }))
  ];
  // Breadth-first search for the shortest path to a table holding the column
  const queue: { table: string; path: Step[] }[] = [{ table: baseTable, path: [] }];
  const seen = new Set([baseTable]);
  while (queue.length) {
    const { table, path } = queue.shift()!;
    if (path.length >= 3) continue;
    for (const step of edges(table)) {
      if (seen.has(step.table)) continue;
      seen.add(step.table);
      const nextPath = [...path, step];
      if (isTarget(step.table)) {
        let inner = buildColumnPredicate(hasCol(step.table)!, filter, mtdAsOfMode);
        for (let i = nextPath.length - 1; i >= 0; i--) {
          const s = nextPath[i];
          inner = `${quoteIdent(s.localCol)} IN (SELECT ${quoteIdent(s.remoteCol)} FROM ${quoteIdent(s.table)} WHERE ${inner})`;
        }
        return inner;
      }
      queue.push({ table: step.table, path: nextPath });
    }
  }
  return null;
}

/** Return all matches of `re` in `sql` that occur outside single-quoted string literals (including inside CTEs & subqueries). */
function allUnquotedMatches(sql: string, re: RegExp): RegExpMatchArray[] {
  const isInsideSingleQuote = (idx: number): boolean => {
    let inSingle = false;
    for (let i = 0; i < idx; i++) {
      if (sql[i] === "'") inSingle = !inSingle;
    }
    return inSingle;
  };
  return [...sql.matchAll(re)].filter((m) => m.index !== undefined && !isInsideSingleQuote(m.index));
}

export async function runDashboardFilteredSql(
  workspaceId: string,
  baseSql: string,
  filters: DashboardFilter[]
): Promise<QueryResult> {
  const activeFilters = filters.filter((f) => f.values && f.values.length > 0 && f.column);
  if (activeFilters.length === 0) {
    return runRawSql(workspaceId, baseSql);
  }

  const cleanSql = baseSql.trim().replace(/;+\s*$/, '');
  // Cheap column probe (LIMIT 0) instead of running the full query twice
  const probeCols = await runRawSql(workspaceId, `SELECT * FROM (${cleanSql}) AS _probe LIMIT 0`, { maxRows: 1 });
  const outputColMap = new Map(probeCols.columns.map((c) => [c.name.toLowerCase(), c.name]));

  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const mtdAsOfMode = isMtdOrMomQuery(cleanSql);

  // 1) Push filters down into EVERY real source table reference (including inside CTEs and subqueries)
  //    so KPIs (Total, MTD, MoM, Good/Bad Loan %), counts, averages, and charts ALL respond dynamically!
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let rewritten = cleanSql;
  const pushedDown = new Set<DashboardFilter>();
  const tableNames = schemas.map((s) => s.name).sort((a, b) => b.length - a.length);
  const fromRe = new RegExp(`((?:FROM|JOIN)\\s+)"?(${tableNames.map(escapeRe).join('|')})"?(\\s+AS\\s+\\w+|\\s+\\w+)?`, 'gi');
  const targets = tableNames.length ? allUnquotedMatches(cleanSql, fromRe) : [];
  for (const target of [...targets].reverse()) {
    if (target.index === undefined) continue;
    const [whole, fromKw, tableRaw, aliasPart] = target;
    const table = schemas.find((s) => s.name.toLowerCase() === tableRaw.toLowerCase())?.name;
    if (!table) continue;
    const conds: string[] = [];
    for (const f of activeFilters) {
      // An output column with this name is filtered after aggregation below instead (e.g. a donut by party_alliance)
      if (!f.column.startsWith('__month__:') && outputColMap.has(f.column.toLowerCase()) && !f.table) continue;
      const cond = buildRelatedFilter(table, f, schemas, rels, mtdAsOfMode);
      if (cond) {
        conds.push(cond);
        pushedDown.add(f);
      }
    }
    if (conds.length === 0) continue;
    const isKeyword = !!aliasPart && /^\s*(WHERE|GROUP|ORDER|LEFT|INNER|RIGHT|FULL|JOIN|ON|USING|LIMIT|UNION|CROSS|HAVING|SET|VALUES)\b/i.test(aliasPart);
    const alias = aliasPart && !isKeyword ? aliasPart : ` AS ${quoteIdent(table)}`;
    const sub = `(SELECT * FROM ${quoteIdent(table)} WHERE ${conds.join(' AND ')})`;
    rewritten = rewritten.slice(0, target.index) + `${fromKw}${sub}${alias}${isKeyword ? aliasPart : ''}` + rewritten.slice(target.index + whole.length);
  }

  // 2) Remaining filters that match an output column: filter the result rows.
  const outputFilters = activeFilters.filter((f) => !pushedDown.has(f) && outputColMap.has(f.column.toLowerCase()));
  let finalSql = rewritten;
  if (outputFilters.length > 0) {
    const where = outputFilters
      .map((f) => `CAST(${quoteIdent(outputColMap.get(f.column.toLowerCase())!)} AS VARCHAR) IN (${f.values.map(escapeSqlLiteral).join(', ')})`)
      .join(' AND ');
    finalSql = `SELECT * FROM (${rewritten}) AS _sub WHERE ${where}`;
  }
  if (finalSql === cleanSql) return runRawSql(workspaceId, baseSql);

  try {
    return await runRawSql(workspaceId, finalSql);
  } catch {
    return runRawSql(workspaceId, baseSql);
  }
}

export interface ExplainDriverResult {
  summary: string;
  dimensionUsed: string;
  periodA: string;
  periodB: string;
  totalA: number;
  totalB: number;
  delta: number;
  deltaPercent: number;
  drivers: { label: string; valueA: number; valueB: number; contribution: number; shareOfChangePct: number }[];
}

export async function explainSpikeOrDrop(
  workspaceId: string,
  params: {
    table: string;
    metricColumn: string;
    periodColumn: string;
    periodA: string;
    periodB: string;
    breakdownColumn?: string;
  }
): Promise<ExplainDriverResult> {
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const baseSchema = schemas.find((s) => s.name === params.table);
  if (!baseSchema) throw new Error(`Table ${params.table} not found`);

  // Pick best breakdown column (from base table or joined dim table)
  let dimTable = params.table;
  let dimCol = params.breakdownColumn;
  let joinClause = '';

  if (!dimCol) {
    const localCat = baseSchema.columns.find(
      (c) => c.semanticType === 'categorical' && c.name !== params.periodColumn && c.distinctCount >= 2 && c.distinctCount <= 25
    );
    if (localCat) {
      dimCol = localCat.name;
    } else {
      for (const r of rels.filter((x) => x.fromTable === params.table)) {
        const target = schemas.find((s) => s.name === r.toTable);
        const cat = target?.columns.find((c) => c.semanticType === 'categorical' && c.distinctCount >= 2 && c.distinctCount <= 25);
        if (cat && target) {
          dimTable = target.name;
          dimCol = cat.name;
          joinClause = `LEFT JOIN ${quoteIdent(target.name)} ON ${quoteIdent(params.table)}.${quoteIdent(r.fromColumn)} = ${quoteIdent(target.name)}.${quoteIdent(r.toColumn)}`;
          break;
        }
      }
    }
  } else {
    // Find which table owns breakdownColumn
    const inBase = baseSchema.columns.some((c) => c.name === dimCol);
    if (!inBase) {
      const rel = rels.find(
        (r) =>
          r.fromTable === params.table &&
          schemas.find((s) => s.name === r.toTable)?.columns.some((c) => c.name === dimCol)
      );
      if (rel) {
        dimTable = rel.toTable;
        joinClause = `LEFT JOIN ${quoteIdent(rel.toTable)} ON ${quoteIdent(params.table)}.${quoteIdent(rel.fromColumn)} = ${quoteIdent(rel.toTable)}.${quoteIdent(rel.toColumn)}`;
      }
    }
  }

  if (!dimCol) throw new Error('No suitable categorical dimension found to explain this change.');

  const pColInfo = baseSchema.columns.find((c) => c.name === params.periodColumn);
  const pExpr =
    pColInfo?.semanticType === 'date' && /^\d{4}-\d{2}$/.test(params.periodA)
      ? `strftime(CAST(${quoteIdent(params.table)}.${quoteIdent(params.periodColumn)} AS DATE), '%Y-%m')`
      : `CAST(${quoteIdent(params.table)}.${quoteIdent(params.periodColumn)} AS VARCHAR)`;

  const mExpr = `CAST(${quoteIdent(params.table)}.${quoteIdent(params.metricColumn)} AS DOUBLE)`;
  const dExpr = `COALESCE(CAST(${quoteIdent(dimTable)}.${quoteIdent(dimCol)} AS VARCHAR), 'Unknown')`;

  const sql = `
    SELECT
      ${dExpr} AS label,
      ROUND(SUM(CASE WHEN ${pExpr} = ${escapeSqlLiteral(params.periodA)} THEN ${mExpr} ELSE 0 END), 2) AS val_a,
      ROUND(SUM(CASE WHEN ${pExpr} = ${escapeSqlLiteral(params.periodB)} THEN ${mExpr} ELSE 0 END), 2) AS val_b
    FROM ${quoteIdent(params.table)}
    ${joinClause}
    WHERE ${pExpr} IN (${escapeSqlLiteral(params.periodA)}, ${escapeSqlLiteral(params.periodB)})
    GROUP BY 1
    ORDER BY ABS(val_b - val_a) DESC
    LIMIT 12
  `;

  const res = await runRawSql(workspaceId, sql);
  const totalA = res.rows.reduce((acc, r) => acc + Number(r.val_a ?? 0), 0);
  const totalB = res.rows.reduce((acc, r) => acc + Number(r.val_b ?? 0), 0);
  const delta = Math.round((totalB - totalA) * 100) / 100;
  const deltaPercent = totalA !== 0 ? Math.round(((totalB - totalA) / Math.abs(totalA)) * 1000) / 10 : 0;

  const drivers = res.rows.map((r) => {
    const valueA = Number(r.val_a ?? 0);
    const valueB = Number(r.val_b ?? 0);
    const contribution = Math.round((valueB - valueA) * 100) / 100;
    const shareOfChangePct = delta !== 0 ? Math.round((contribution / delta) * 1000) / 10 : 0;
    return {
      label: String(r.label),
      valueA,
      valueB,
      contribution,
      shareOfChangePct
    };
  });

  const top = drivers[0];
  const dirWord = delta >= 0 ? 'increased' : 'decreased';
  const summary = top
    ? `${params.metricColumn} ${dirWord} by ${delta >= 0 ? '+' : ''}${delta.toLocaleString()} (${deltaPercent >= 0 ? '+' : ''}${deltaPercent}%) from ${params.periodA} to ${params.periodB}. The #1 driver by ${dimCol} was "${top.label}" (${top.contribution >= 0 ? '+' : ''}${top.contribution.toLocaleString()}, accounting for ${top.shareOfChangePct}% of the total change).`
    : `No change detected between ${params.periodA} and ${params.periodB}.`;

  return {
    summary,
    dimensionUsed: dimCol,
    periodA: params.periodA,
    periodB: params.periodB,
    totalA: Math.round(totalA * 100) / 100,
    totalB: Math.round(totalB * 100) / 100,
    delta,
    deltaPercent,
    drivers
  };
}

// ============================================================================
// Power BI Time-Travel Snapshot History (Undo / Redo / Jump to Any Step)
// ============================================================================

export interface PrepHistoryEntry {
  id: string;
  table: string;
  label: string;
  snapName: string;
  sql?: string;
  timestamp: string;
}

interface WorkspaceHistoryState {
  cursor: number;
  entries: PrepHistoryEntry[];
}

const prepHistoryByWs = new Map<string, WorkspaceHistoryState>();

function getWsHistory(workspaceId: string): WorkspaceHistoryState {
  let state = prepHistoryByWs.get(workspaceId);
  if (!state) {
    state = { cursor: -1, entries: [] };
    prepHistoryByWs.set(workspaceId, state);
  }
  return state;
}

async function createDuckSnapshot(workspaceId: string, tableName: string, snapName: string): Promise<boolean> {
  try {
    // Big-data guardrail: never clone 2M-200M row tables/views for Undo snapshots (protects disk & speed!)
    const cntRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM main.${quoteIdent(tableName)}`, { maxRows: 1 });
    if (Number(cntRes.rows[0]?.cnt ?? 0) > 2_000_000) {
      return false;
    }
    await executeStatement(workspaceId, `CREATE SCHEMA IF NOT EXISTS _wt_hist`);
    await executeStatement(
      workspaceId,
      `CREATE OR REPLACE TABLE _wt_hist.${quoteIdent(snapName)} AS SELECT * FROM main.${quoteIdent(tableName)}`
    );
    return true;
  } catch {
    return false;
  }
}

export function getPrepHistory(workspaceId: string): {
  cursor: number;
  canUndo: boolean;
  canRedo: boolean;
  entries: PrepHistoryEntry[];
} {
  const st = getWsHistory(workspaceId);
  return {
    cursor: st.cursor,
    canUndo: st.cursor > 0,
    canRedo: st.cursor >= 0 && st.cursor < st.entries.length - 1,
    entries: st.entries
  };
}

export async function restorePrepHistoryStep(
  workspaceId: string,
  targetIndex: number
): Promise<{ ok: boolean; restored: PrepHistoryEntry; history: ReturnType<typeof getPrepHistory> }> {
  const st = getWsHistory(workspaceId);
  if (targetIndex < 0 || targetIndex >= st.entries.length) {
    throw new Error('Requested history step is out of range.');
  }
  const entry = st.entries[targetIndex];
  await executeStatement(
    workspaceId,
    `CREATE OR REPLACE TABLE main.${quoteIdent(entry.table)} AS SELECT * FROM _wt_hist.${quoteIdent(entry.snapName)}`
  );
  st.cursor = targetIndex;
  return { ok: true, restored: entry, history: getPrepHistory(workspaceId) };
}

export async function undoPrepStep(workspaceId: string) {
  const st = getWsHistory(workspaceId);
  if (st.cursor <= 0) throw new Error('Nothing to undo yet.');
  return restorePrepHistoryStep(workspaceId, st.cursor - 1);
}

export async function redoPrepStep(workspaceId: string) {
  const st = getWsHistory(workspaceId);
  if (st.cursor < 0 || st.cursor >= st.entries.length - 1) throw new Error('Nothing to redo.');
  return restorePrepHistoryStep(workspaceId, st.cursor + 1);
}

export async function recordCustomHistorySnapshot(
  workspaceId: string,
  table: string,
  label: string,
  sql?: string
): Promise<void> {
  const st = getWsHistory(workspaceId);
  // If user undid and then applied a new transform, trim forward redo branch
  if (st.cursor < st.entries.length - 1) {
    st.entries = st.entries.slice(0, st.cursor + 1);
  }
  const snapName = `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const ok = await createDuckSnapshot(workspaceId, table, snapName);
  if (!ok) return;
  st.entries.push({
    id: snapName,
    table,
    label,
    snapName,
    sql,
    timestamp: new Date().toISOString()
  });
  if (st.entries.length > 35) {
    st.entries.shift();
  }
  st.cursor = st.entries.length - 1;
}

export async function applyDataPrepTransform(
  workspaceId: string,
  op:
    | { type: 'rename_column'; table: string; column: string; newName: string }
    | { type: 'drop_column'; table: string; column: string }
    | { type: 'duplicate_column'; table: string; column: string; newName: string }
    | { type: 'cast_numeric'; table: string; column: string }
    | { type: 'cast_int'; table: string; column: string }
    | { type: 'cast_text'; table: string; column: string }
    | { type: 'cast_date'; table: string; column: string }
    | { type: 'trim'; table: string; column: string }
    | { type: 'text_case'; table: string; column: string; mode: 'upper' | 'lower' | 'title' }
    | { type: 'replace_value'; table: string; column: string; findValue: string; replaceWith: string }
    | { type: 'split_column'; table: string; column: string; delimiter: string }
    | { type: 'remove_empty_rows'; table: string; column: string }
    | {
        type: 'filter_rows';
        table: string;
        column: string;
        operator: 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'gt' | 'lt' | 'in' | 'not_in';
        value: string | string[];
      }
    | { type: 'sort_table'; table: string; column: string; direction: 'ASC' | 'DESC' }
    | { type: 'index_column'; table: string; newColumn?: string }
    | { type: 'round_column'; table: string; column: string; decimals?: number }
    | { type: 'extract_date_part'; table: string; column: string; part: 'year' | 'month' | 'quarter' | 'day' }
    | {
        type: 'conditional_column';
        table: string;
        newColumn: string;
        sourceColumn: string;
        operator: 'equals' | 'contains' | 'gt' | 'lt';
        compareValue: string;
        thenValue: string;
        elseValue: string;
      }
    | {
        type: 'group_by';
        table: string;
        groupColumns: string[];
        aggColumn: string;
        aggFunc: 'SUM' | 'AVG' | 'COUNT' | 'MIN' | 'MAX' | 'COUNT_DISTINCT';
        outputColumn: string;
        outputTable: string;
      }
    | { type: 'rename_table'; table: string; newName: string }
    | { type: 'duplicate_table'; table: string; newName: string }
    | { type: 'drop_table'; table: string }
    | { type: 'dedupe'; table: string }
    | { type: 'fill_null'; table: string; column: string; fillValue: string }
    | { type: 'calculated_column'; table: string; newColumn: string; expression: string }
    | { type: 'merge_tables'; leftTable: string; rightTable: string; leftKey: string; rightKey: string; joinType: 'LEFT' | 'INNER' | 'FULL'; outputTable: string }
    | { type: 'append_tables'; tables: string[]; outputTable: string }
    | { type: 'custom_sql'; sql: string; table?: string },
  stepLabel?: string
): Promise<{ ok: boolean; executedSql: string; history: ReturnType<typeof getPrepHistory> }> {
  // Capture pre-transform "Source (Original)" snapshot if this table has no snapshot yet (enables 1-click Undo!)
  const sourceTable =
    'table' in op && op.table
      ? op.table
      : op.type === 'merge_tables'
        ? op.leftTable
        : undefined;
  const st = getWsHistory(workspaceId);
  if (sourceTable && !st.entries.some((e) => e.table === sourceTable)) {
    await recordCustomHistorySnapshot(workspaceId, sourceTable, `Source (${sourceTable})`);
  }

  let sql = '';
  let postSnapshotTable = sourceTable;

  switch (op.type) {
    case 'rename_column':
      sql = `ALTER TABLE ${quoteIdent(op.table)} RENAME COLUMN ${quoteIdent(op.column)} TO ${quoteIdent(op.newName)}`;
      break;
    case 'drop_column':
      sql = `ALTER TABLE ${quoteIdent(op.table)} DROP COLUMN ${quoteIdent(op.column)}`;
      break;
    case 'duplicate_column':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT *, ${quoteIdent(op.column)} AS ${quoteIdent(op.newName)} FROM ${quoteIdent(op.table)}`;
      break;
    case 'cast_numeric':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (TRY_CAST(regexp_replace(CAST(${quoteIdent(op.column)} AS VARCHAR), '[^0-9.\\-]', '', 'g') AS DOUBLE) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    case 'cast_int':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (TRY_CAST(ROUND(TRY_CAST(regexp_replace(CAST(${quoteIdent(op.column)} AS VARCHAR), '[^0-9.\\-]', '', 'g') AS DOUBLE)) AS BIGINT) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    case 'cast_text':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (CAST(${quoteIdent(op.column)} AS VARCHAR) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    case 'cast_date':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (TRY_CAST(${quoteIdent(op.column)} AS DATE) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    case 'trim':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (TRIM(CAST(${quoteIdent(op.column)} AS VARCHAR)) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    case 'text_case': {
      const expr =
        op.mode === 'upper'
          ? `UPPER(CAST(${quoteIdent(op.column)} AS VARCHAR))`
          : op.mode === 'lower'
            ? `LOWER(CAST(${quoteIdent(op.column)} AS VARCHAR))`
            : `UPPER(SUBSTR(CAST(${quoteIdent(op.column)} AS VARCHAR), 1, 1)) || LOWER(SUBSTR(CAST(${quoteIdent(op.column)} AS VARCHAR), 2))`;
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (${expr} AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    }
    case 'replace_value':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (REPLACE(CAST(${quoteIdent(op.column)} AS VARCHAR), ${escapeSqlLiteral(op.findValue)}, ${escapeSqlLiteral(op.replaceWith)}) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    case 'split_column': {
      const d = escapeSqlLiteral(op.delimiter || ',');
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT *, TRIM(SPLIT_PART(CAST(${quoteIdent(op.column)} AS VARCHAR), ${d}, 1)) AS ${quoteIdent(`${op.column}_1`)}, TRIM(SPLIT_PART(CAST(${quoteIdent(op.column)} AS VARCHAR), ${d}, 2)) AS ${quoteIdent(`${op.column}_2`)} FROM ${quoteIdent(op.table)}`;
      break;
    }
    case 'remove_empty_rows':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * FROM ${quoteIdent(op.table)} WHERE ${quoteIdent(op.column)} IS NOT NULL AND TRIM(CAST(${quoteIdent(op.column)} AS VARCHAR)) <> ''`;
      break;
    case 'filter_rows': {
      const c = quoteIdent(op.column);
      let cond = '1=1';
      if (op.operator === 'in' || op.operator === 'not_in') {
        const vals = Array.isArray(op.value) ? op.value : String(op.value).split(',').map((s) => s.trim());
        const list = vals.map(escapeSqlLiteral).join(', ');
        cond = op.operator === 'in' ? `CAST(${c} AS VARCHAR) IN (${list})` : `CAST(${c} AS VARCHAR) NOT IN (${list})`;
      } else if (op.operator === 'contains') {
        cond = `CAST(${c} AS VARCHAR) ILIKE ${escapeSqlLiteral(`%${op.value}%`)}`;
      } else if (op.operator === 'not_contains') {
        cond = `CAST(${c} AS VARCHAR) NOT ILIKE ${escapeSqlLiteral(`%${op.value}%`)}`;
      } else if (op.operator === 'gt') {
        cond = `TRY_CAST(${c} AS DOUBLE) > ${Number(op.value) || 0}`;
      } else if (op.operator === 'lt') {
        cond = `TRY_CAST(${c} AS DOUBLE) < ${Number(op.value) || 0}`;
      } else if (op.operator === 'not_equals') {
        cond = `CAST(${c} AS VARCHAR) <> ${escapeSqlLiteral(op.value)}`;
      } else {
        cond = `CAST(${c} AS VARCHAR) = ${escapeSqlLiteral(op.value)}`;
      }
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * FROM ${quoteIdent(op.table)} WHERE ${cond}`;
      break;
    }
    case 'sort_table':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * FROM ${quoteIdent(op.table)} ORDER BY ${quoteIdent(op.column)} ${op.direction === 'DESC' ? 'DESC' : 'ASC'} NULLS LAST`;
      break;
    case 'index_column':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT ROW_NUMBER() OVER () AS ${quoteIdent(op.newColumn || 'row_index')}, * FROM ${quoteIdent(op.table)}`;
      break;
    case 'round_column': {
      const dec = Math.max(0, Math.min(6, Number(op.decimals ?? 2)));
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (ROUND(TRY_CAST(${quoteIdent(op.column)} AS DOUBLE), ${dec}) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    }
    case 'extract_date_part': {
      const c = quoteIdent(op.column);
      const expr =
        op.part === 'year'
          ? `EXTRACT(YEAR FROM TRY_CAST(${c} AS DATE))`
          : op.part === 'month'
            ? `strftime(TRY_CAST(${c} AS DATE), '%Y-%m')`
            : op.part === 'quarter'
              ? `'Q' || CAST(EXTRACT(QUARTER FROM TRY_CAST(${c} AS DATE)) AS VARCHAR)`
              : `EXTRACT(DAY FROM TRY_CAST(${c} AS DATE))`;
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT *, (${expr}) AS ${quoteIdent(`${op.column}_${op.part}`)} FROM ${quoteIdent(op.table)}`;
      break;
    }
    case 'conditional_column': {
      const sc = quoteIdent(op.sourceColumn);
      const cond =
        op.operator === 'gt'
          ? `TRY_CAST(${sc} AS DOUBLE) > ${Number(op.compareValue) || 0}`
          : op.operator === 'lt'
            ? `TRY_CAST(${sc} AS DOUBLE) < ${Number(op.compareValue) || 0}`
            : op.operator === 'contains'
              ? `CAST(${sc} AS VARCHAR) ILIKE ${escapeSqlLiteral(`%${op.compareValue}%`)}`
              : `CAST(${sc} AS VARCHAR) = ${escapeSqlLiteral(op.compareValue)}`;
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT *, CASE WHEN ${cond} THEN ${escapeSqlLiteral(op.thenValue)} ELSE ${escapeSqlLiteral(op.elseValue)} END AS ${quoteIdent(op.newColumn)} FROM ${quoteIdent(op.table)}`;
      break;
    }
    case 'group_by': {
      const grpCols = op.groupColumns.map(quoteIdent).join(', ');
      const aggExpr =
        op.aggFunc === 'COUNT_DISTINCT'
          ? `COUNT(DISTINCT ${quoteIdent(op.aggColumn)})`
          : op.aggFunc === 'COUNT'
            ? `COUNT(${quoteIdent(op.aggColumn)})`
            : `ROUND(${op.aggFunc}(TRY_CAST(${quoteIdent(op.aggColumn)} AS DOUBLE)), 2)`;
      const dest = op.outputTable || `${op.table}_grouped`;
      postSnapshotTable = dest;
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(dest)} AS SELECT ${grpCols}, ${aggExpr} AS ${quoteIdent(op.outputColumn || `${op.aggFunc.toLowerCase()}_${op.aggColumn}`)} FROM ${quoteIdent(op.table)} GROUP BY ${grpCols}`;
      break;
    }
    case 'rename_table':
      postSnapshotTable = op.newName;
      sql = `ALTER TABLE ${quoteIdent(op.table)} RENAME TO ${quoteIdent(op.newName)}`;
      break;
    case 'duplicate_table':
      postSnapshotTable = op.newName;
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.newName)} AS SELECT * FROM ${quoteIdent(op.table)}`;
      break;
    case 'drop_table':
      postSnapshotTable = undefined;
      sql = `DROP TABLE IF EXISTS ${quoteIdent(op.table)}`;
      break;
    case 'dedupe':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT DISTINCT * FROM ${quoteIdent(op.table)}`;
      break;
    case 'fill_null':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT * REPLACE (COALESCE(CAST(${quoteIdent(op.column)} AS VARCHAR), ${escapeSqlLiteral(op.fillValue)}) AS ${quoteIdent(op.column)}) FROM ${quoteIdent(op.table)}`;
      break;
    case 'calculated_column':
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.table)} AS SELECT *, (${op.expression}) AS ${quoteIdent(op.newColumn)} FROM ${quoteIdent(op.table)}`;
      break;
    case 'merge_tables':
      postSnapshotTable = op.outputTable;
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.outputTable)} AS SELECT l.*, r.* EXCLUDE (${quoteIdent(op.rightKey)}) FROM ${quoteIdent(op.leftTable)} l ${op.joinType} JOIN ${quoteIdent(op.rightTable)} r ON l.${quoteIdent(op.leftKey)} = r.${quoteIdent(op.rightKey)}`;
      break;
    case 'append_tables':
      postSnapshotTable = op.outputTable;
      sql = `CREATE OR REPLACE TABLE ${quoteIdent(op.outputTable)} AS ${op.tables.map((t) => `SELECT *, '${t.replace(/'/g, "''")}' AS _source_table FROM ${quoteIdent(t)}`).join(' UNION ALL BY NAME ')}`;
      break;
    case 'custom_sql':
      sql = op.sql;
      break;
  }

  await executeStatement(workspaceId, sql);

  // Record post-transform snapshot so user can time-travel forward & backward to ANY step!
  if (postSnapshotTable) {
    await recordCustomHistorySnapshot(workspaceId, postSnapshotTable, stepLabel || op.type, sql);
  }

  return { ok: true, executedSql: sql, history: getPrepHistory(workspaceId) };
}
