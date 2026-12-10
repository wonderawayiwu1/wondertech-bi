/**
 * Dashboard filter (slicer / cross-filter / drill-through) rewriting, shared by the API (DuckDB) and the offline
 * HTML export (DuckDB-WASM), so a filtered visual returns exactly the same rows in the app and offline.
 *
 * 1) Filters are pushed down into EVERY source-table reference (including inside CTEs and sub-queries), so KPIs,
 *    counts, averages and charts all respond, through up to 3 relationships (semi-joins never duplicate rows).
 * 2) A filter on a column the query outputs but no source table holds filters the result rows instead.
 */

export interface SqlDashboardFilter {
  column: string;
  values: string[];
  table?: string;
}

export interface FilterSchema {
  name: string;
  columns: { name: string }[];
}

export interface FilterRelationship {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}

export const quoteSqlIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export const sqlLiteral = (val: unknown): string => {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return `'${String(val).replace(/'/g, "''")}'`;
};

/**
 * MTD/QTD/YTD/MoM/YoY/as-of-latest-period queries must see every row up to the selected period (so the
 * "previous month" exists), not only that month.
 */
export function isMtdOrMomQuery(sql: string): boolean {
  if (/\b(MAX\s*\(|LAG\s*\(|LEAD\s*\()/i.test(sql)) return true;
  if (/ROW_NUMBER\s*\(\s*\)\s*OVER\s*\(\s*ORDER\s+BY\s+[^)]*\bDESC\b/i.test(sql)) return true;
  return /(^|[^a-z])(mtd|qtd|ytd|mom|qoq|yoy|month_to_date|year_to_date|prev_month|prior_month|previous_month|prev_year|prior_year)([^a-z]|$)/i.test(sql);
}

/** Predicate for a single table column, supporting virtual `__month__:<dateCol>` slicers. */
export function buildColumnPredicate(colName: string, filter: SqlDashboardFilter, mtdAsOfMode: boolean): string {
  if (filter.column.startsWith('__month__:')) {
    const months = filter.values.map((v) => v.trim()).filter((v) => /^\d{4}-\d{2}$/.test(v));
    if (months.length === 0) return '1=1';
    if (mtdAsOfMode) {
      const maxMonth = [...months].sort().pop()!;
      return `TRY_CAST(${quoteSqlIdent(colName)} AS DATE) <= LAST_DAY(DATE '${maxMonth}-01')`;
    }
    return `strftime(TRY_CAST(${quoteSqlIdent(colName)} AS DATE), '%Y-%m') IN (${months.map(sqlLiteral).join(', ')})`;
  }
  return `CAST(${quoteSqlIdent(colName)} AS VARCHAR) IN (${filter.values.map(sqlLiteral).join(', ')})`;
}

/**
 * Semi-join condition that keeps rows of `baseTable` related (through up to 3 relationships, in either direction)
 * to rows where `table.column IN values`.
 */
export function buildRelatedFilter(
  baseTable: string,
  filter: SqlDashboardFilter,
  schemas: FilterSchema[],
  rels: FilterRelationship[],
  mtdAsOfMode = false
): string | null {
  const realColName = filter.column.startsWith('__month__:') ? filter.column.slice('__month__:'.length) : filter.column;
  const hasCol = (t: string) => schemas.find((s) => s.name === t)?.columns.find((c) => c.name.toLowerCase() === realColName.toLowerCase())?.name;
  const isTarget = (t: string) => !!hasCol(t) && (!filter.table || filter.table === t);

  const direct = isTarget(baseTable) || (!filter.table && hasCol(baseTable));
  if (direct) return buildColumnPredicate(hasCol(baseTable)!, filter, mtdAsOfMode);

  type Step = { table: string; localCol: string; remoteCol: string };
  const edges = (t: string): Step[] => [
    ...rels.filter((r) => r.fromTable === t).map((r) => ({ table: r.toTable, localCol: r.fromColumn, remoteCol: r.toColumn })),
    ...rels.filter((r) => r.toTable === t).map((r) => ({ table: r.fromTable, localCol: r.toColumn, remoteCol: r.fromColumn }))
  ];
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
          inner = `${quoteSqlIdent(s.localCol)} IN (SELECT ${quoteSqlIdent(s.remoteCol)} FROM ${quoteSqlIdent(s.table)} WHERE ${inner})`;
        }
        return inner;
      }
      queue.push({ table: step.table, path: nextPath });
    }
  }
  return null;
}

/** All matches of `re` in `sql` that occur outside single-quoted string literals. */
function allUnquotedMatches(sql: string, re: RegExp): RegExpMatchArray[] {
  const isInsideSingleQuote = (idx: number): boolean => {
    let inSingle = false;
    for (let i = 0; i < idx; i++) if (sql[i] === "'") inSingle = !inSingle;
    return inSingle;
  };
  return [...sql.matchAll(re)].filter((m) => m.index !== undefined && !isInsideSingleQuote(m.index));
}

/**
 * Rewrites `sql` so that it honours `filters`. `outputColumns` are the column names the unfiltered query returns.
 * Returns the SQL unchanged when no filter applies.
 */
export function applyDashboardFiltersToSql(
  sql: string,
  filters: SqlDashboardFilter[],
  outputColumns: string[],
  schemas: FilterSchema[],
  rels: FilterRelationship[]
): string {
  const cleanSql = sql.trim().replace(/;+\s*$/, '');
  const activeFilters = filters.filter((f) => f.values && f.values.length > 0 && f.column);
  if (activeFilters.length === 0) return cleanSql;
  const outputColMap = new Map(outputColumns.map((c) => [c.toLowerCase(), c]));
  const mtdAsOfMode = isMtdOrMomQuery(cleanSql);

  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let rewritten = cleanSql;
  const pushedDown = new Set<SqlDashboardFilter>();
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
      // An output column with this name is filtered after aggregation instead (e.g. a donut by party_alliance).
      if (!f.column.startsWith('__month__:') && outputColMap.has(f.column.toLowerCase()) && !f.table) continue;
      const cond = buildRelatedFilter(table, f, schemas, rels, mtdAsOfMode);
      if (cond) {
        conds.push(cond);
        pushedDown.add(f);
      }
    }
    if (conds.length === 0) continue;
    const isKeyword = !!aliasPart && /^\s*(WHERE|GROUP|ORDER|LEFT|INNER|RIGHT|FULL|JOIN|ON|USING|LIMIT|UNION|CROSS|HAVING|SET|VALUES)\b/i.test(aliasPart);
    const alias = aliasPart && !isKeyword ? aliasPart : ` AS ${quoteSqlIdent(table)}`;
    const sub = `(SELECT * FROM ${quoteSqlIdent(table)} WHERE ${conds.join(' AND ')})`;
    rewritten = rewritten.slice(0, target.index) + `${fromKw}${sub}${alias}${isKeyword ? aliasPart : ''}` + rewritten.slice(target.index + whole.length);
  }

  const outputFilters = activeFilters.filter((f) => !pushedDown.has(f) && outputColMap.has(f.column.toLowerCase()));
  if (outputFilters.length === 0) return rewritten;
  const where = outputFilters
    .map((f) => `CAST(${quoteSqlIdent(outputColMap.get(f.column.toLowerCase())!)} AS VARCHAR) IN (${f.values.map(sqlLiteral).join(', ')})`)
    .join(' AND ');
  return `SELECT * FROM (${rewritten}) AS _sub WHERE ${where}`;
}
