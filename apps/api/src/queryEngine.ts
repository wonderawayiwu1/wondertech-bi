import type {
  VisualQueryAST,
  TableRelationship,
  QueryFilter,
  QueryResult
} from '@wondertech/shared';
import { quoteIdent, runRawSql, executeStatement, getAllTableSchemas, isUsableRelationship, countSqlStatements, assertSafeTransformSql, type RlsViewFilter } from './duckdb.js';
import {
  buildWonderPrepSql,
  describePrepOperation,
  ensureMaterializedBaseTable,
  runWorkspaceHealthAudit,
  type WonderPrepOp
} from './dataPrepEngine.js';
import { newId, store } from './store.js';
import { getSemanticModel, metricRowDefinition } from './semanticEngine.js';
import { preserveOriginal, getVaultEntry, originalSourceSql, renameVaultEntry, restoreOriginal } from './sourceVault.js';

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
  filters: DashboardFilter[],
  opts?: { rls?: RlsViewFilter[] }
): Promise<QueryResult> {
  const rls = opts?.rls && opts.rls.length > 0 ? opts.rls : undefined;
  const activeFilters = filters.filter((f) => f.values && f.values.length > 0 && f.column);
  if (activeFilters.length === 0) {
    return runRawSql(workspaceId, baseSql, { rls });
  }

  const cleanSql = baseSql.trim().replace(/;+\s*$/, '');
  // Cheap column probe (LIMIT 0) instead of running the full query twice
  const probeCols = await runRawSql(workspaceId, `SELECT * FROM (${cleanSql}) AS _probe LIMIT 0`, { maxRows: 1, rls });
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
  if (finalSql === cleanSql) return runRawSql(workspaceId, baseSql, { rls });

  try {
    return await runRawSql(workspaceId, finalSql, { rls });
  } catch {
    return runRawSql(workspaceId, baseSql, { rls });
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
  /** Metric actually compared (certified metric name, or the raw column). */
  metricUsed?: string;
  certifiedMetricId?: string;
  /** Mandatory filters of the metric that were applied (e.g. order_status IN (Completed)). */
  appliedFilters?: string[];
  warnings?: string[];
  /** Drivers are observed contributions, never confirmed causes. */
  evidence: 'observed_contribution';
  sql?: string;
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
    /** Certified semantic metric to explain (reuses its exact definition and mandatory filters). */
    metricId?: string;
    /** Filters active on the chart (slicers / cross-filters). */
    filters?: DashboardFilter[];
  }
): Promise<ExplainDriverResult> {
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const warnings: string[] = [];
  const appliedFilters: string[] = [];

  // Resolve the metric: a certified metric reuses its own table, row expression and mandatory filters.
  const model = await getSemanticModel(workspaceId);
  let table = params.table;
  let valueExpr: string;
  let mandatoryWhere: string | undefined;
  let metricLabel = params.metricColumn;
  let certifiedMetricId: string | undefined;
  const certified = params.metricId ? metricRowDefinition(model, params.metricId) : undefined;
  if (params.metricId && !certified) throw new Error(`Metric "${params.metricId}" cannot be explained by period (it is not an additive certified metric).`);
  if (certified) {
    table = certified.table;
    valueExpr = `CAST((${certified.valueExpr}) AS DOUBLE)`;
    mandatoryWhere = certified.whereSql;
    metricLabel = certified.metric.name;
    certifiedMetricId = certified.metric.id;
    appliedFilters.push(...certified.metric.defaultFilters.map((f) => `${f.column} IN (${f.values.join(', ')})`));
  } else {
    if (!params.metricColumn) throw new Error('metricColumn or metricId is required.');
    valueExpr = `CAST(${quoteIdent(params.metricColumn)} AS DOUBLE)`;
    const rule = model.statusRule;
    if (rule && rule.table === table) {
      warnings.push(
        `"${params.metricColumn}" is summed over every ${rule.column} (${[...rule.validValues, ...rule.excludedValues].join(', ')}), matching the chart. Certified sales metrics only count ${rule.validValues.join('/')} orders.`
      );
    }
  }
  const baseSchema = schemas.find((s) => s.name === table);
  if (!baseSchema) throw new Error(`Table ${table} not found`);
  const periodColumn = certified ? model.tables.find((t) => t.name === table)?.dateColumn || params.periodColumn : params.periodColumn;
  if (!baseSchema.columns.some((c) => c.name === periodColumn)) throw new Error(`Period column ${periodColumn} not found on ${table}`);

  // Breakdown: a column of the fact itself, or of a dimension reached through a verified many-to-one key.
  let dimCol = params.breakdownColumn;
  let dimSource: { table: string; fromColumn: string; toColumn: string } | undefined;
  const manyToOne = rels.filter((r) => r.fromTable === table && r.cardinality !== 'many-to-many' && r.cardinality !== 'one-to-many');
  if (!dimCol) {
    const localCat = baseSchema.columns.find(
      (c) => c.semanticType === 'categorical' && c.name !== periodColumn && !model.statusRule?.column.includes(c.name) && c.distinctCount >= 2 && c.distinctCount <= 25
    );
    if (localCat) dimCol = localCat.name;
    else {
      for (const r of manyToOne) {
        const target = schemas.find((s) => s.name === r.toTable);
        const cat = target?.columns.find((c) => c.semanticType === 'categorical' && c.distinctCount >= 2 && c.distinctCount <= 25);
        if (cat && target) {
          dimCol = cat.name;
          dimSource = { table: target.name, fromColumn: r.fromColumn, toColumn: r.toColumn };
          break;
        }
      }
    }
  } else if (!baseSchema.columns.some((c) => c.name === dimCol)) {
    const rel = manyToOne.find((r) => schemas.find((s) => s.name === r.toTable)?.columns.some((c) => c.name === dimCol));
    if (!rel) throw new Error(`Breakdown column ${dimCol} is not on ${table} or a dimension joined many-to-one.`);
    dimSource = { table: rel.toTable, fromColumn: rel.fromColumn, toColumn: rel.toColumn };
  }
  if (!dimCol) throw new Error('No suitable categorical dimension found to explain this change.');

  const pColInfo = baseSchema.columns.find((c) => c.name === periodColumn);
  const monthText = /^\d{4}-\d{2}$/.test(params.periodA);
  const pExpr =
    monthText && (pColInfo?.semanticType === 'date' || /DATE|TIMESTAMP/i.test(pColInfo?.type || ''))
      ? `strftime(CAST(${quoteIdent(periodColumn)} AS DATE), '%Y-%m')`
      : `CAST(${quoteIdent(periodColumn)} AS VARCHAR)`;
  // The dimension is attached inside a sub-query so the fact keeps its name: slicers push into FROM "<fact>".
  const dimSelect = dimSource
    ? `(SELECT f.*, d.${quoteIdent(dimCol)} AS __dim FROM ${quoteIdent(table)} AS f LEFT JOIN ${quoteIdent(dimSource.table)} AS d ON f.${quoteIdent(dimSource.fromColumn)} = d.${quoteIdent(dimSource.toColumn)})`
    : undefined;
  const dExpr = `COALESCE(CAST(${dimSource ? '__dim' : quoteIdent(dimCol)} AS VARCHAR), 'Unknown')`;
  const where = [`${pExpr} IN (${escapeSqlLiteral(params.periodA)}, ${escapeSqlLiteral(params.periodB)})`, mandatoryWhere].filter(Boolean).join(' AND ');
  const sql = `SELECT ${dExpr} AS label,
      SUM(CASE WHEN ${pExpr} = ${escapeSqlLiteral(params.periodA)} THEN ${valueExpr} ELSE 0 END) AS val_a,
      SUM(CASE WHEN ${pExpr} = ${escapeSqlLiteral(params.periodB)} THEN ${valueExpr} ELSE 0 END) AS val_b
    FROM ${dimSelect ? `${dimSelect} AS ${quoteIdent(table)}` : quoteIdent(table)}
    WHERE ${where}
    GROUP BY 1`;

  const filters = (params.filters || []).filter((f) => f && f.column && Array.isArray(f.values) && f.values.length > 0);
  for (const f of filters) appliedFilters.push(`${f.column} IN (${f.values.slice(0, 10).join(', ')})`);
  const res = filters.length > 0 ? await runDashboardFilteredSql(workspaceId, sql, filters) : await runRawSql(workspaceId, sql, { maxRows: 5000 });
  // Totals come from EVERY group (not just the displayed top drivers).
  const totalA = res.rows.reduce((acc, r) => acc + Number(r.val_a ?? 0), 0);
  const totalB = res.rows.reduce((acc, r) => acc + Number(r.val_b ?? 0), 0);
  const delta = Math.round((totalB - totalA) * 100) / 100;
  const deltaPercent = totalA !== 0 ? Math.round(((totalB - totalA) / Math.abs(totalA)) * 1000) / 10 : 0;

  const drivers = res.rows
    .map((r) => {
      const valueA = Math.round(Number(r.val_a ?? 0) * 100) / 100;
      const valueB = Math.round(Number(r.val_b ?? 0) * 100) / 100;
      const contribution = Math.round((valueB - valueA) * 100) / 100;
      const shareOfChangePct = delta !== 0 ? Math.round((contribution / delta) * 1000) / 10 : 0;
      return { label: String(r.label), valueA, valueB, contribution, shareOfChangePct };
    })
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))
    .slice(0, 12);

  const top = drivers[0];
  const dirWord = delta >= 0 ? 'increased' : 'decreased';
  const summary = top
    ? `${metricLabel} ${dirWord} by ${delta >= 0 ? '+' : ''}${delta.toLocaleString()} (${deltaPercent >= 0 ? '+' : ''}${deltaPercent}%) from ${params.periodA} to ${params.periodB}. The largest observed contribution by ${dimCol} came from "${top.label}" (${top.contribution >= 0 ? '+' : ''}${top.contribution.toLocaleString()}, ${top.shareOfChangePct}% of the change). These are observed contributions, not confirmed causes.`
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
    drivers,
    metricUsed: metricLabel,
    certifiedMetricId,
    appliedFilters,
    warnings: warnings.length ? warnings : undefined,
    evidence: 'observed_contribution',
    sql: res.sql || sql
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
  rowCount?: number;
  timestamp: string;
  /** This step renamed `renamedFrom` to `table` (the old name stops existing at this step). */
  renamedFrom?: string;
  /** This step created `table` (it did not exist before), e.g. merge / group-by / duplicate outputs. */
  created?: boolean;
  /** This step dropped `table`; there is no snapshot for the dropped state. */
  dropped?: boolean;
  /** The step only rewrote its own table from itself (CREATE OR REPLACE t AS ... FROM t), so it can be re-run. */
  replayable?: boolean;
  /** No snapshot is kept for this state (table too large, or pruned); it is rebuilt by replay when needed. */
  snapshotSkipped?: boolean;
  rowsBefore?: number;
  columnsBefore?: string[];
  columnsAfter?: string[];
}

interface WorkspaceHistoryState {
  cursor: number;
  entries: PrepHistoryEntry[];
}

/** History entries are small (label + SQL); they are kept far longer than the heavy snapshot tables. */
const MAX_HISTORY_ENTRIES = 500;
/** Snapshot tables kept per workspace (newest first). Older states are rebuilt by replay from an earlier base. */
const MAX_SNAPSHOTS = 50;
const SNAPSHOT_ROW_LIMIT = Number(process.env.PREP_SNAPSHOT_ROW_LIMIT || 2_000_000);
/** Ops that read other tables or are random can't be re-executed to rebuild a past state. */
const NON_REPLAYABLE_OPS = new Set(['merge_tables', 'append_tables', 'drop_orphan_rows', 'custom_sql', 'sample_table', 'drop_table']);

function getWsHistory(workspaceId: string): WorkspaceHistoryState {
  if (!store.data.prepHistory) {
    store.data.prepHistory = {};
  }
  let state = store.data.prepHistory[workspaceId];
  if (!state) {
    state = { cursor: -1, entries: [] };
    store.data.prepHistory[workspaceId] = state;
  }
  return state;
}

async function dropSnapshots(workspaceId: string, entries: PrepHistoryEntry[]): Promise<void> {
  for (const e of entries) {
    if (!e.snapName || e.dropped) continue;
    await executeStatement(workspaceId, `DROP TABLE IF EXISTS _wt_hist.${quoteIdent(e.snapName)}`).catch(() => undefined);
  }
}

async function existingSnapshotNames(workspaceId: string): Promise<Set<string>> {
  try {
    const res = await runRawSql(
      workspaceId,
      `SELECT table_name FROM information_schema.tables WHERE table_schema = '_wt_hist'`,
      { maxRows: 100_000 }
    );
    return new Set(res.rows.map((r) => String(r.table_name)));
  } catch {
    return new Set();
  }
}

async function tableExists(workspaceId: string, tableName: string): Promise<boolean> {
  const res = await runRawSql(
    workspaceId,
    `SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = 'main' AND table_name = '${tableName.replace(/'/g, "''")}'`,
    { maxRows: 1 }
  );
  return Number(res.rows[0]?.c ?? 0) > 0;
}

async function tableColumns(workspaceId: string, tableName: string): Promise<string[]> {
  try {
    const res = await runRawSql(
      workspaceId,
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'main' AND table_name = '${tableName.replace(/'/g, "''")}' ORDER BY ordinal_position`,
      { maxRows: 10_000 }
    );
    return res.rows.map((r) => String(r.column_name));
  } catch {
    return [];
  }
}

async function createDuckSnapshot(workspaceId: string, tableName: string, snapName: string): Promise<{ ok: boolean; rowCount?: number; tooLarge?: boolean }> {
  try {
    // Big-data guardrail: never clone multi-million-row tables for Undo snapshots (the vault + replay covers them)
    const cntRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM main.${quoteIdent(tableName)}`, { maxRows: 1 });
    const rowCount = Number(cntRes.rows[0]?.cnt ?? 0);
    if (rowCount > SNAPSHOT_ROW_LIMIT) {
      return { ok: false, rowCount, tooLarge: true };
    }
    await executeStatement(workspaceId, `CREATE SCHEMA IF NOT EXISTS _wt_hist`);
    await executeStatement(
      workspaceId,
      `CREATE OR REPLACE TABLE _wt_hist.${quoteIdent(snapName)} AS SELECT * FROM main.${quoteIdent(tableName)}`
    );
    return { ok: true, rowCount };
  } catch {
    return { ok: false };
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

type DesiredTableState = { kind: 'absent' } | { kind: 'snapshot'; entry: PrepHistoryEntry; index: number } | { kind: 'untouched' };

/** What a table should look like once history position `index` is restored. */
function desiredStateAt(entries: PrepHistoryEntry[], table: string, index: number): DesiredTableState {
  for (let i = index; i >= 0; i--) {
    const e = entries[i];
    if (e.renamedFrom === table && e.table !== table) return { kind: 'absent' };
    if (e.table !== table) continue;
    if (e.dropped) return { kind: 'absent' };
    return { kind: 'snapshot', entry: e, index: i };
  }
  // No event at or before `index`: the table's state before its first recorded change.
  const firstIdx = entries.findIndex((e, i) => i > index && (e.table === table || e.renamedFrom === table));
  const first = firstIdx >= 0 ? entries[firstIdx] : undefined;
  if (!first) return { kind: 'untouched' };
  if (first.table === table && (first.created || (first.renamedFrom && first.renamedFrom !== table))) return { kind: 'absent' };
  if (first.table === table && !first.dropped && /^Source \(/.test(first.label)) return { kind: 'snapshot', entry: first, index: firstIdx };
  return { kind: 'untouched' };
}

/**
 * SQL producing `table`'s content at history `index` when its snapshot is gone: start from the nearest earlier
 * snapshot (or the vault original for a "Source" state) and re-run the recorded in-place steps in order.
 * Returns the list of statements to execute into `intoTable`, or throws with a clear reason.
 */
function rebuildPlan(
  workspaceId: string,
  entries: PrepHistoryEntry[],
  table: string,
  index: number,
  snaps: Set<string>,
  intoTable: string
): string[] {
  const replay: PrepHistoryEntry[] = [];
  for (let i = index; i >= 0; i--) {
    const e = entries[i];
    if (e.table !== table) continue;
    if (e.snapName && snaps.has(e.snapName)) {
      return [
        `CREATE OR REPLACE TABLE main.${quoteIdent(intoTable)} AS SELECT * FROM _wt_hist.${quoteIdent(e.snapName)}`,
        ...replay.reverse().map((r) => retarget(r.sql!, table, intoTable))
      ];
    }
    if (/^(Source|Restore original) \(/.test(e.label)) {
      const vault = getVaultEntry(workspaceId, table);
      if (!vault) break;
      return [`CREATE OR REPLACE TABLE main.${quoteIdent(intoTable)} AS ${originalSourceSql(vault)}`, ...replay.reverse().map((r) => retarget(r.sql!, table, intoTable))];
    }
    if (e.renamedFrom && e.renamedFrom !== table) {
      // State right after a rename = the old table's state just before it.
      return [...rebuildPlan(workspaceId, entries, e.renamedFrom, i - 1, snaps, intoTable), ...replay.reverse().map((r) => retarget(r.sql!, table, intoTable))];
    }
    if (!e.replayable || !e.sql) {
      throw new Error(
        `"${e.label}" on "${table}" has no saved snapshot and cannot be re-run safely (it reads other tables or is random), so this point in history cannot be rebuilt. Use "Restore original" or re-run the steps.`
      );
    }
    replay.push(e);
  }
  throw new Error(`No saved base state exists for "${table}" at this point in history. Use "Restore original" instead.`);
}

/** Point a recorded in-place statement (… main."t" … main."t") at another table name. */
function retarget(sql: string, from: string, to: string): string {
  if (from === to) return sql;
  return sql.split(`main.${quoteIdent(from)}`).join(`main.${quoteIdent(to)}`);
}

export async function restorePrepHistoryStep(
  workspaceId: string,
  targetIndex: number
): Promise<{ ok: boolean; restored: PrepHistoryEntry; history: ReturnType<typeof getPrepHistory>; restoredTables: string[]; rebuiltByReplay: string[] }> {
  const st = getWsHistory(workspaceId);
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= st.entries.length) {
    throw new Error('Requested history step is out of range.');
  }
  const current = st.cursor < 0 ? st.entries.length - 1 : st.cursor;
  const lo = Math.min(current, targetIndex);
  const hi = Math.max(current, targetIndex);

  // Every table changed between the current position and the target must be put back to its state at the target.
  const tables = new Set<string>();
  for (let i = lo + (lo === hi ? 0 : 1); i <= hi; i++) {
    const e = st.entries[i];
    tables.add(e.table);
    if (e.renamedFrom) tables.add(e.renamedFrom);
  }
  if (lo === hi) tables.add(st.entries[targetIndex].table);

  const plan: { table: string; state: DesiredTableState }[] = [...tables].map((table) => ({
    table,
    state: desiredStateAt(st.entries, table, targetIndex)
  }));

  // Resolve every table's SQL BEFORE touching live tables: either its snapshot, or a replay from an earlier base.
  const snaps = await existingSnapshotNames(workspaceId);
  const statements = new Map<string, string[]>();
  const rebuiltByReplay: string[] = [];
  for (const { table, state } of plan) {
    if (state.kind !== 'snapshot') continue;
    if (state.entry.snapName && snaps.has(state.entry.snapName)) {
      statements.set(table, [`CREATE OR REPLACE TABLE main.${quoteIdent(table)} AS SELECT * FROM _wt_hist.${quoteIdent(state.entry.snapName)}`]);
    } else {
      try {
        statements.set(table, rebuildPlan(workspaceId, st.entries, table, state.index, snaps, table));
        rebuiltByReplay.push(table);
      } catch (err) {
        throw new Error(`Cannot restore: ${err instanceof Error ? err.message : String(err)} Your live tables were not changed.`);
      }
    }
  }

  const restoredTables: string[] = [];
  for (const { table, state } of plan) {
    if (state.kind === 'untouched') continue;
    await executeStatement(workspaceId, `DROP VIEW IF EXISTS main.${quoteIdent(table)}`).catch(() => undefined);
    if (state.kind === 'absent') {
      await executeStatement(workspaceId, `DROP TABLE IF EXISTS main.${quoteIdent(table)}`).catch(() => undefined);
    } else {
      for (const sql of statements.get(table) || []) await executeStatement(workspaceId, sql);
    }
    restoredTables.push(table);
  }
  st.cursor = targetIndex;
  store.save();
  return { ok: true, restored: st.entries[targetIndex], history: getPrepHistory(workspaceId), restoredTables, rebuiltByReplay };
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

async function pushHistoryEntry(workspaceId: string, entry: PrepHistoryEntry): Promise<void> {
  const st = getWsHistory(workspaceId);
  // If user undid and then applied a new transform, trim forward redo branch (and free its snapshots)
  if (st.cursor < st.entries.length - 1) {
    const trimmed = st.entries.slice(st.cursor + 1);
    st.entries = st.entries.slice(0, st.cursor + 1);
    await dropSnapshots(workspaceId, trimmed);
  }
  st.entries.push(entry);
  // Keep the newest MAX_SNAPSHOTS snapshot tables; older states stay reachable by replay (entries keep their SQL).
  const withSnap = st.entries.filter((e) => e.snapName && !e.snapshotSkipped && !e.dropped);
  for (const old of withSnap.slice(0, Math.max(0, withSnap.length - MAX_SNAPSHOTS))) {
    if (/^Source \(/.test(old.label) && !getVaultEntry(workspaceId, old.table)) continue; // no other base for this table
    await dropSnapshots(workspaceId, [old]);
    old.snapshotSkipped = true;
  }
  while (st.entries.length > MAX_HISTORY_ENTRIES) {
    const removed = st.entries.shift();
    if (removed) await dropSnapshots(workspaceId, [removed]);
  }
  st.cursor = st.entries.length - 1;
  store.save();
}

/** Forget every history step for a table (used when a step can neither be snapshotted nor replayed). */
async function purgeTableHistory(workspaceId: string, table: string): Promise<void> {
  const st = getWsHistory(workspaceId);
  const removed = st.entries.filter((e) => e.table === table || e.renamedFrom === table);
  if (removed.length === 0) return;
  st.entries = st.entries.filter((e) => !(e.table === table || e.renamedFrom === table));
  st.cursor = st.entries.length - 1;
  await dropSnapshots(workspaceId, removed);
  store.save();
}

export async function recordCustomHistorySnapshot(
  workspaceId: string,
  table: string,
  label: string,
  sql?: string,
  extra?: Pick<PrepHistoryEntry, 'renamedFrom' | 'created' | 'replayable' | 'rowsBefore' | 'columnsBefore'> & { allowSkip?: boolean }
): Promise<boolean> {
  const snapName = `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const snap = await createDuckSnapshot(workspaceId, table, snapName);
  if (!snap.ok && !(snap.tooLarge && extra?.allowSkip)) return false;
  await pushHistoryEntry(workspaceId, {
    id: snapName,
    table,
    label,
    snapName: snap.ok ? snapName : '',
    sql,
    rowCount: snap.rowCount,
    timestamp: new Date().toISOString(),
    columnsAfter: await tableColumns(workspaceId, table),
    ...(snap.ok ? {} : { snapshotSkipped: true }),
    ...(extra?.renamedFrom ? { renamedFrom: extra.renamedFrom } : {}),
    ...(extra?.created ? { created: true } : {}),
    ...(extra?.replayable ? { replayable: true } : {}),
    ...(extra?.rowsBefore !== undefined ? { rowsBefore: extra.rowsBefore } : {}),
    ...(extra?.columnsBefore ? { columnsBefore: extra.columnsBefore } : {})
  });
  return true;
}

/** Replace a table with its preserved original (any size) and record it as an undoable history step. */
export async function restoreTableOriginal(workspaceId: string, table: string): Promise<{ ok: boolean; rowCount: number; history: ReturnType<typeof getPrepHistory> }> {
  const res = await restoreOriginal(workspaceId, table);
  const st = getWsHistory(workspaceId);
  if (!st.entries.some((e) => e.table === table)) await recordCustomHistorySnapshot(workspaceId, table, `Source (${table})`, undefined, { allowSkip: true });
  else await recordCustomHistorySnapshot(workspaceId, table, `Restore original (${table})`, undefined, { allowSkip: true, replayable: false });
  return { ok: true, rowCount: res.rowCount, history: getPrepHistory(workspaceId) };
}

export async function applyDataPrepTransform(
  workspaceId: string,
  op: WonderPrepOp,
  stepLabel?: string
): Promise<{
  ok: boolean;
  executedSql: string;
  rowsBefore?: number;
  rowsAfter?: number;
  rowDelta?: number;
  actionSummary?: string;
  quarantineTable?: string;
  quarantinedRows?: number;
  materializedView?: boolean;
  warnings?: string[];
  history: ReturnType<typeof getPrepHistory>;
}> {
  const sourceTable =
    'table' in op && op.table
      ? op.table
      : op.type === 'merge_tables'
        ? op.leftTable
        : op.type === 'append_tables'
          ? op.tables[0]
          : undefined;

  // The untouched original goes to the source vault before anything changes — for an attached view that is the
  // view definition itself (its files), so it must be captured before the view is materialized below.
  if (sourceTable) await preserveOriginal(workspaceId, sourceTable, 'before_first_transform').catch(() => undefined);
  // Auto-materialize read-only VIEWs into BASE TABLEs before mutating
  let materializedView = false;
  if (sourceTable && op.type !== 'drop_table' && op.type !== 'duplicate_table' && op.type !== 'sample_table') {
    materializedView = await ensureMaterializedBaseTable(workspaceId, sourceTable);
  }

  // Capture exact row count BEFORE mutating so we return a crystal-clear action receipt
  let rowsBefore = 0;
  if (sourceTable) {
    try {
      const r = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM main.${quoteIdent(sourceTable)}`, { maxRows: 1 });
      rowsBefore = Number(r.rows[0]?.c ?? 0);
    } catch {
      rowsBefore = 0;
    }
  }

  // Compile first (no side effects) so we know the target before snapshotting anything.
  const built = await buildWonderPrepSql(workspaceId, op);
  if (op.type === 'custom_sql') await assertSafeTransformSql(workspaceId, built.sql);
  if (op.type !== 'custom_sql' && (await countSqlStatements(workspaceId, built.sql)) !== 1) {
    throw new Error('This transform compiles to more than one SQL statement (check expressions for ";"). Nothing was run.');
  }
  const warnings: string[] = [];

  const columnsBefore = sourceTable ? await tableColumns(workspaceId, sourceTable) : undefined;
  // Capture pre-transform "Source (Original)" snapshot if this table has no snapshot yet (enables 1-click Undo!)
  const st = getWsHistory(workspaceId);
  const hasHistory = (t: string) => st.entries.some((e) => e.table === t || e.renamedFrom === t);
  if (sourceTable && !hasHistory(sourceTable)) {
    await recordCustomHistorySnapshot(workspaceId, sourceTable, `Source (${sourceTable})`, undefined, { allowSkip: Boolean(getVaultEntry(workspaceId, sourceTable)) });
  }
  const target = built.targetTable;
  const isRename = op.type === 'rename_table';
  let targetCreated = false;
  if (target && target !== sourceTable && !built.isTableDrop) {
    const existed = await tableExists(workspaceId, target).catch(() => false);
    if (existed && !isRename && !hasHistory(target)) {
      // An existing table is about to be overwritten by this step's output: keep its original for Undo.
      await recordCustomHistorySnapshot(workspaceId, target, `Source (${target})`);
    }
    targetCreated = !existed;
  }

  // If quarantine option was requested, save rejected rows BEFORE mutating target table
  let quarantineTable: string | undefined;
  let quarantinedRows: number | undefined;
  if (built.quarantineSql && sourceTable) {
    await executeStatement(workspaceId, built.quarantineSql);
    quarantineTable = `${sourceTable}_quarantine`;
    try {
      const qr = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM main.${quoteIdent(quarantineTable)}`, { maxRows: 1 });
      quarantinedRows = Number(qr.rows[0]?.c ?? 0);
    } catch {
      // ignore
    }
  }

  await executeStatement(workspaceId, built.sql);

  let rowsAfter = rowsBefore;
  if (target && !built.isTableDrop) {
    try {
      const r = await runRawSql(workspaceId, `SELECT COUNT(*) AS c FROM main.${quoteIdent(target)}`, { maxRows: 1 });
      rowsAfter = Number(r.rows[0]?.c ?? 0);
    } catch {
      rowsAfter = rowsBefore;
    }
    // In-place steps (t rebuilt from t) can be re-run to rebuild history without a snapshot; renames need no copy.
    const replayable = Boolean(sourceTable && target === sourceTable && !NON_REPLAYABLE_OPS.has(op.type));
    if (isRename && sourceTable) renameVaultEntry(workspaceId, sourceTable, target);
    const recorded = await recordCustomHistorySnapshot(workspaceId, target, stepLabel || op.type, built.sql, {
      renamedFrom: isRename && sourceTable && sourceTable !== target ? sourceTable : undefined,
      created: targetCreated && !isRename,
      replayable,
      rowsBefore,
      columnsBefore,
      allowSkip: replayable || isRename
    });
    if (!recorded) {
      // Too large to snapshot AND not replayable (reads other tables): older states can no longer be rebuilt.
      await purgeTableHistory(workspaceId, target);
      if (isRename && sourceTable) await purgeTableHistory(workspaceId, sourceTable);
      warnings.push(
        `"${target}" has more than ${SNAPSHOT_ROW_LIMIT.toLocaleString()} rows and this step reads other tables, so it cannot be undone step-by-step. Its original is still available through "Restore original"${getVaultEntry(workspaceId, sourceTable || target) ? '' : ' for the source table'}.`
      );
    } else if (!replayable && !isRename) {
      // snapshot kept: fully undoable
    } else if (getWsHistory(workspaceId).entries.at(-1)?.snapshotSkipped) {
      warnings.push(`"${target}" is large, so Undo for this step rebuilds the table by replaying steps from its saved original (slower, but exact).`);
    }
  } else if (built.isTableDrop && sourceTable) {
    rowsAfter = 0;
    if (hasHistory(sourceTable)) {
      await pushHistoryEntry(workspaceId, {
        id: `d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        table: sourceTable,
        label: stepLabel || `Drop table ${sourceTable}`,
        snapName: '',
        sql: built.sql,
        rowCount: 0,
        dropped: true,
        timestamp: new Date().toISOString()
      });
    } else {
      warnings.push(`"${sourceTable}" was too large to snapshot, so this drop cannot be undone.`);
    }
  } else if (built.isTableDrop) {
    rowsAfter = 0;
  }

  const rowDelta = rowsAfter - rowsBefore;
  const actionSummary = describePrepOperation(op, rowsBefore, rowsAfter, quarantineTable);

  return {
    ok: true,
    executedSql: built.sql,
    rowsBefore,
    rowsAfter,
    rowDelta,
    actionSummary,
    quarantineTable,
    quarantinedRows,
    materializedView,
    warnings: warnings.length > 0 ? warnings : undefined,
    history: getPrepHistory(workspaceId)
  };
}

/**
 * Guided Auto-Clean: runs safe-only or human-selected WonderPrep findings as reversible,
 * snapshotted stages, returning before/after Health Score and step-by-step results.
 */
export async function runGuidedAutoClean(
  workspaceId: string,
  options: {
    tableName?: string;
    mode?: 'safe_only' | 'selected' | 'all';
    findingIds?: string[];
    quarantine?: boolean;
  } = {}
): Promise<{
  scoreBefore: number;
  scoreAfter: number;
  appliedCount: number;
  skippedCount: number;
  results: {
    findingId: string;
    table: string;
    column: string;
    category: string;
    severity: string;
    action: string;
    status: 'Fixed' | 'Skipped';
    detail?: string;
  }[];
  history: ReturnType<typeof getPrepHistory>;
}> {
  const mode = options.mode || 'safe_only';
  const beforeAudit = await runWorkspaceHealthAudit(workspaceId, options.tableName);
  const allFindings = beforeAudit.tables.flatMap((t) => t.findings);

  const selectedFindings = allFindings.filter((f) => {
    if (!f.recommendedOp) return false;
    if (options.findingIds && options.findingIds.length > 0) {
      return options.findingIds.includes(f.id);
    }
    if (mode === 'safe_only') return f.autoSafe;
    return true;
  });

  // Order fixes cleanly: column names last so earlier column references stay valid!
  const ordered = [...selectedFindings].sort((a, b) => {
    const isRenameA = a.recommendedOp?.type === 'standardize_column_names' ? 1 : 0;
    const isRenameB = b.recommendedOp?.type === 'standardize_column_names' ? 1 : 0;
    if (isRenameA !== isRenameB) return isRenameA - isRenameB;
    const order = ['normalize_nulls', 'clean_text', 'dedupe', 'dedupe_by_key', 'cast_numeric', 'cast_boolean', 'smart_cast_date', 'map_values', 'fix_negatives', 'cap_outliers', 'impute_null', 'fill_null'];
    const ia = order.indexOf(String(a.recommendedOp?.type || ''));
    const ib = order.indexOf(String(b.recommendedOp?.type || ''));
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const results: {
    findingId: string;
    table: string;
    column: string;
    category: string;
    severity: string;
    action: string;
    status: 'Fixed' | 'Skipped';
    detail?: string;
  }[] = [];

  for (const f of ordered) {
    const op = { ...(f.recommendedOp as Record<string, unknown>) };
    if (options.quarantine && ['dedupe', 'dedupe_by_key', 'drop_null_rows', 'handle_outliers', 'fix_negatives', 'drop_orphan_rows'].includes(String(op.type))) {
      op.quarantine = true;
    }
    try {
      const label = `Auto-Clean: ${f.recommendedAction}`;
      await applyDataPrepTransform(workspaceId, op as WonderPrepOp, label);
      store.data.prepSteps.push({
        id: newId('step'),
        workspaceId,
        tableName: f.tableName,
        label,
        op,
        enabled: true,
        createdAt: new Date().toISOString(),
        lastRunAt: new Date().toISOString(),
        lastStatus: 'ok'
      });
      store.save();
      results.push({
        findingId: f.id,
        table: f.tableName,
        column: f.columnName || '—',
        category: f.category,
        severity: f.severity,
        action: f.recommendedAction,
        status: 'Fixed'
      });
    } catch (err) {
      results.push({
        findingId: f.id,
        table: f.tableName,
        column: f.columnName || '—',
        category: f.category,
        severity: f.severity,
        action: f.recommendedAction,
        status: 'Skipped',
        detail: err instanceof Error ? err.message.slice(0, 120) : String(err)
      });
    }
  }

  const afterAudit = await runWorkspaceHealthAudit(workspaceId, options.tableName);
  return {
    scoreBefore: beforeAudit.overallScore,
    scoreAfter: afterAudit.overallScore,
    appliedCount: results.filter((r) => r.status === 'Fixed').length,
    skippedCount: results.filter((r) => r.status === 'Skipped').length,
    results,
    history: getPrepHistory(workspaceId)
  };
}
