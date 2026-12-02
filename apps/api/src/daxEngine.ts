import type { QueryResult, TableSchema } from '@wondertech/shared';
import { getAllTableSchemas, quoteIdent, runRawSql } from './duckdb.js';
import { store } from './store.js';
import { normalizeAISettings, providerConfig } from './aiProviders.js';

export interface DaxQueryResponse {
  dax: string;
  compiledSql: string;
  engine: 'deterministic' | 'ai-transpiled';
  result: QueryResult;
}

/** Split top-level comma-separated arguments (respecting nested parens and quotes). */
function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote && s[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Strip DAX single-line (// or --) and block comments. */
function stripDaxComments(dax: string): string {
  return dax
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
    .replace(/(^|\s)--[^\n]*/g, '$1')
    .trim();
}

/** Resolve table[column] or 'table'[column] against real workspace schema (case-insensitive). */
function resolveTableCol(
  rawTable: string,
  rawCol: string,
  schemas: TableSchema[]
): { table: string; column: string; sqlRef: string } {
  const cleanT = rawTable.replace(/^['"]|['"]$/g, '').trim();
  const cleanC = rawCol.trim();
  const foundT = schemas.find((s) => s.name.toLowerCase() === cleanT.toLowerCase());
  const table = foundT?.name || cleanT;
  const foundC = foundT?.columns.find((c) => c.name.toLowerCase() === cleanC.toLowerCase());
  const column = foundC?.name || cleanC;
  return { table, column, sqlRef: `${quoteIdent(table)}.${quoteIdent(column)}` };
}

function findTable(rawName: string, schemas: TableSchema[]): string {
  const clean = rawName.replace(/^['"]|['"]$/g, '').trim();
  return schemas.find((s) => s.name.toLowerCase() === clean.toLowerCase())?.name || clean;
}

/** Convert a DAX boolean filter like `partywise_results[party_alliance] = "NDA"` or `orders[profit] > 0` into DuckDB SQL. */
function translateDaxCondition(
  cond: string,
  schemas: TableSchema[],
  tablesUsed: Set<string>,
  defaultTable?: string
): string {
  let out = cond.trim();
  // Replace DAX logical operators
  out = out.replace(/&&/g, ' AND ').replace(/\|\|/g, ' OR ');
  // Replace table[col] references
  out = out.replace(/('?[\w\s-]+'?)\[([^\]]+)\]/g, (_, t: string, c: string) => {
    const r = resolveTableCol(t, c, schemas);
    tablesUsed.add(r.table);
    return r.sqlRef;
  });
  // Replace bare [col] if defaultTable is known
  if (defaultTable) {
    out = out.replace(/(?<!\w)\[([^\]]+)\]/g, (_, c: string) => {
      const r = resolveTableCol(defaultTable, c, schemas);
      tablesUsed.add(r.table);
      return r.sqlRef;
    });
  }
  // Convert DAX double-quoted string literals (e.g. = "NDA") to SQL single-quoted literals ('NDA')
  // Careful not to touch already-quoted DuckDB identifiers ("table"."col")
  out = out.replace(/(=\s*|!=\s*|<>\s*|IN\s*\(\s*|,\s*)"([^"]*)"/gi, (_, op: string, val: string) => {
    return `${op}'${val.replace(/'/g, "''")}'`;
  });
  // DAX IN {"A", "B"} -> IN ('A', 'B')
  out = out.replace(/\bIN\s*\{([^}]+)\}/gi, (_, inner: string) => {
    const vals = splitArgs(inner).map((v) => {
      const stripped = v.replace(/^["']|["']$/g, '');
      return `'${stripped.replace(/'/g, "''")}'`;
    });
    return `IN (${vals.join(', ')})`;
  });
  return out;
}

/** Match balanced function call like FUNC(...) starting at index 0. */
function matchTopFunc(expr: string): { name: string; inner: string } | null {
  const m = expr.trim().match(/^([A-Z_][A-Z0-9_]*)\s*\(([\s\S]*)\)$/i);
  if (!m) return null;
  // Verify the opening '(' closes at the very last character
  const trimmed = expr.trim();
  const openIdx = trimmed.indexOf('(');
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = openIdx; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote && trimmed[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0 && i < trimmed.length - 1) return null; // binary expression like SUM(a) / SUM(b)
    }
  }
  return { name: m[1].toUpperCase(), inner: m[2].trim() };
}

/** Translate a DAX scalar / measure expression into a DuckDB SQL aggregation expression. */
function translateDaxExpr(
  expr: string,
  schemas: TableSchema[],
  tablesUsed: Set<string>,
  filterWhere?: string,
  defaultTable?: string
): string {
  const trimmed = expr.trim();
  const fn = matchTopFunc(trimmed);

  if (fn) {
    const args = splitArgs(fn.inner);
    const filterClause = filterWhere ? ` FILTER (WHERE ${filterWhere})` : '';

    if (['SUM', 'AVERAGE', 'AVG', 'MIN', 'MAX', 'COUNT', 'DISTINCTCOUNT'].includes(fn.name) && args.length === 1) {
      const refMatch = args[0].match(/^('?[\w\s-]+'?)\[([^\]]+)\]$/);
      if (refMatch) {
        const r = resolveTableCol(refMatch[1], refMatch[2], schemas);
        tablesUsed.add(r.table);
        if (fn.name === 'DISTINCTCOUNT') return `COUNT(DISTINCT ${r.sqlRef})${filterClause}`;
        const sqlFn = fn.name === 'AVERAGE' ? 'AVG' : fn.name;
        return `${sqlFn}(${r.sqlRef})${filterClause}`;
      }
    }

    if (fn.name === 'COUNTROWS' && args.length === 1) {
      const t = findTable(args[0], schemas);
      tablesUsed.add(t);
      return `COUNT(*)${filterClause}`;
    }

    if (fn.name === 'DIVIDE' && args.length >= 2) {
      const num = translateDaxExpr(args[0], schemas, tablesUsed, filterWhere, defaultTable);
      const den = translateDaxExpr(args[1], schemas, tablesUsed, filterWhere, defaultTable);
      const alt = args[2] ? translateDaxExpr(args[2], schemas, tablesUsed, filterWhere, defaultTable) : '0';
      return `COALESCE(CAST((${num}) AS DOUBLE) / NULLIF(CAST((${den}) AS DOUBLE), 0), ${alt})`;
    }

    if (fn.name === 'CALCULATE' && args.length >= 1) {
      const extraConds = args
        .slice(1)
        .filter((f) => !/^ALL\s*\(/i.test(f))
        .map((f) => translateDaxCondition(f, schemas, tablesUsed, defaultTable));
      const combinedFilter = [filterWhere, ...extraConds].filter(Boolean).join(' AND ');
      return translateDaxExpr(args[0], schemas, tablesUsed, combinedFilter || undefined, defaultTable);
    }

    if (['SUMX', 'AVERAGEX', 'MINX', 'MAXX', 'COUNTX'].includes(fn.name) && args.length === 2) {
      const t = findTable(args[0], schemas);
      tablesUsed.add(t);
      const innerExpr = translateDaxCondition(args[1], schemas, tablesUsed, t);
      const sqlFn = fn.name === 'AVERAGEX' ? 'AVG' : fn.name.slice(0, -1);
      return `${sqlFn}(${innerExpr})${filterClause}`;
    }

    if (fn.name === 'IF' && args.length >= 2) {
      const cond = translateDaxCondition(args[0], schemas, tablesUsed, defaultTable);
      const tVal = translateDaxExpr(args[1], schemas, tablesUsed, filterWhere, defaultTable);
      const fVal = args[2] ? translateDaxExpr(args[2], schemas, tablesUsed, filterWhere, defaultTable) : 'NULL';
      return `CASE WHEN ${cond} THEN ${tVal} ELSE ${fVal} END`;
    }

    if (fn.name === 'ROUND' && args.length === 2) {
      const v = translateDaxExpr(args[0], schemas, tablesUsed, filterWhere, defaultTable);
      return `ROUND(${v}, ${args[1]})`;
    }
  }

  // Handle compound arithmetic expressions like: CALCULATE(SUM(...), ...) / SUM(...) * 100
  // Replace any nested DAX function calls inside the arithmetic expression
  let out = trimmed;
  const funcPattern = /\b(CALCULATE|DIVIDE|DISTINCTCOUNT|COUNTROWS|SUMX|AVERAGEX|SUM|AVERAGE|MIN|MAX|COUNT|ROUND|IF)\s*\(/gi;
  let safety = 0;
  while (safety < 12) {
    safety++;
    funcPattern.lastIndex = 0;
    const match = funcPattern.exec(out);
    if (!match) break;
    const start = match.index;
    const open = out.indexOf('(', start);
    let depth = 0;
    let end = -1;
    let quote: '"' | "'" | null = null;
    for (let i = open; i < out.length; i++) {
      const ch = out[i];
      if (quote) {
        if (ch === quote && out[i - 1] !== '\\') quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) break;
    const subExpr = out.slice(start, end + 1);
    const translated = translateDaxExpr(subExpr, schemas, tablesUsed, filterWhere, defaultTable);
    if (translated === subExpr) break;
    out = out.slice(0, start) + translated + out.slice(end + 1);
  }

  // Replace any remaining table[col] references
  out = out.replace(/('?[\w\s-]+'?)\[([^\]]+)\]/g, (_, t: string, c: string) => {
    const r = resolveTableCol(t, c, schemas);
    tablesUsed.add(r.table);
    return r.sqlRef;
  });
  return out;
}

/** Deterministically compile common Power BI DAX queries & measures to DuckDB SQL. */
function compileDaxDeterministic(rawDax: string, schemas: TableSchema[]): string | null {
  let clean = stripDaxComments(rawDax);
  if (!clean) return null;

  // Support optional `DEFINE MEASURE ...` inline measure substitution
  const inlineMeasures = new Map<string, string>();
  const evalIdx = clean.search(/\bEVALUATE\b/i);
  if (evalIdx > 0 && /\bDEFINE\b/i.test(clean.slice(0, evalIdx))) {
    const defPart = clean.slice(0, evalIdx);
    for (const m of defPart.matchAll(/\bMEASURE\s+[\w'"\s-]*\[([^\]]+)\]\s*=\s*([^\n]+(?:\n(?!\s*MEASURE\b)[^\n]+)*)/gi)) {
      inlineMeasures.set(m[1].trim().toLowerCase(), m[2].trim());
    }
    clean = clean.slice(evalIdx);
  }

  // Substitute inline [MeasureName] references
  for (const [mName, mExpr] of inlineMeasures.entries()) {
    const esc = mName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean.replace(new RegExp(`(?<!\\w)\\[${esc}\\]`, 'gi'), `(${mExpr})`);
  }

  // Extract optional trailing ORDER BY ...
  let orderBySql = '';
  const obMatch = clean.match(/\s+ORDER\s+BY\s+([\s\S]+)$/i);
  if (obMatch) {
    const obRaw = obMatch[1].trim();
    clean = clean.slice(0, obMatch.index).trim();
    const parts = splitArgs(obRaw).map((p) => {
      const dirMatch = p.match(/\s+(ASC|DESC)\s*$/i);
      const dir = dirMatch ? dirMatch[1].toUpperCase() : 'ASC';
      const colRaw = dirMatch ? p.slice(0, dirMatch.index).trim() : p.trim();
      const bracket = colRaw.match(/\[([^\]]+)\]/);
      const colName = bracket ? bracket[1] : colRaw.replace(/^["']|["']$/g, '');
      return `${quoteIdent(colName)} ${dir}`;
    });
    orderBySql = ` ORDER BY ${parts.join(', ')}`;
  }

  const tablesUsed = new Set<string>();

  // Case A: EVALUATE ...
  if (/^EVALUATE\b/i.test(clean)) {
    const body = clean.replace(/^EVALUATE\b/i, '').trim();

    // 1. EVALUATE TOPN(n, tableExpr, orderExpr, DESC|ASC)
    const topFn = matchTopFunc(body);
    if (topFn && topFn.name === 'TOPN') {
      const args = splitArgs(topFn.inner);
      if (args.length >= 2) {
        const limitN = Math.max(1, parseInt(args[0], 10) || 10);
        const innerSql = compileDaxDeterministic(`EVALUATE ${args[1]}`, schemas);
        if (!innerSql) return null;
        if (args[2]) {
          const dir = (args[3] || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
          const colBracket = args[2].match(/\[([^\]]+)\]/);
          const colRef = colBracket ? quoteIdent(colBracket[1]) : translateDaxCondition(args[2], schemas, tablesUsed);
          return `SELECT * FROM (${innerSql}) AS _t ORDER BY ${colRef} ${dir} LIMIT ${limitN}`;
        }
        return `SELECT * FROM (${innerSql}) AS _t LIMIT ${limitN}`;
      }
    }

    // 2. EVALUATE FILTER(table, cond)
    if (topFn && topFn.name === 'FILTER') {
      const args = splitArgs(topFn.inner);
      if (args.length === 2) {
        const tbl = findTable(args[0], schemas);
        const cond = translateDaxCondition(args[1], schemas, tablesUsed, tbl);
        return `SELECT * FROM ${quoteIdent(tbl)} WHERE ${cond}${orderBySql} LIMIT 1000`;
      }
    }

    // 3. EVALUATE SUMMARIZE(table, groupCol1, ..., "Alias1", expr1, ...)
    //    or EVALUATE SUMMARIZECOLUMNS(groupCol1, ..., "Alias1", expr1, ...)
    if (topFn && (topFn.name === 'SUMMARIZE' || topFn.name === 'SUMMARIZECOLUMNS')) {
      const args = splitArgs(topFn.inner);
      let idx = 0;
      let baseTable = '';
      if (topFn.name === 'SUMMARIZE' && args[0] && !args[0].includes('[')) {
        baseTable = findTable(args[0], schemas);
        tablesUsed.add(baseTable);
        idx = 1;
      }
      const groupSelects: string[] = [];
      const groupRefs: string[] = [];
      const metricSelects: string[] = [];

      while (idx < args.length) {
        const a = args[idx];
        if (/^["']/.test(a) && idx + 1 < args.length) {
          const alias = a.replace(/^["']|["']$/g, '').trim();
          const mExpr = translateDaxExpr(args[idx + 1], schemas, tablesUsed, undefined, baseTable || undefined);
          metricSelects.push(`${mExpr} AS ${quoteIdent(alias)}`);
          idx += 2;
        } else {
          const ref = a.match(/^('?[\w\s-]+'?)\[([^\]]+)\]$/);
          if (ref) {
            const r = resolveTableCol(ref[1], ref[2], schemas);
            tablesUsed.add(r.table);
            if (!baseTable) baseTable = r.table;
            groupSelects.push(`${r.sqlRef} AS ${quoteIdent(r.column)}`);
            groupRefs.push(r.sqlRef);
          }
          idx += 1;
        }
      }

      if (!baseTable && tablesUsed.size > 0) baseTable = [...tablesUsed][0];
      if (!baseTable) return null;
      const fromSql = buildFromWithAutoJoins(baseTable, [...tablesUsed], schemas);
      const selectAll = [...groupSelects, ...metricSelects].join(', ');
      const groupSql = groupRefs.length > 0 ? ` GROUP BY ${groupRefs.join(', ')}` : '';
      return `SELECT ${selectAll} FROM ${fromSql}${groupSql}${orderBySql}`;
    }

    // 4. EVALUATE ROW("Label", expr, ...)
    if (topFn && topFn.name === 'ROW') {
      const args = splitArgs(topFn.inner);
      const selects: string[] = [];
      for (let i = 0; i + 1 < args.length; i += 2) {
        const alias = args[i].replace(/^["']|["']$/g, '').trim();
        const mExpr = translateDaxExpr(args[i + 1], schemas, tablesUsed);
        selects.push(`${mExpr} AS ${quoteIdent(alias)}`);
      }
      if (selects.length === 0 || tablesUsed.size === 0) return null;
      const base = [...tablesUsed][0];
      const fromSql = buildFromWithAutoJoins(base, [...tablesUsed], schemas);
      return `SELECT ${selects.join(', ')} FROM ${fromSql}`;
    }

    // 5. EVALUATE TableName
    if (/^'?[\w\s-]+'?$/.test(body)) {
      const tbl = findTable(body, schemas);
      if (schemas.some((s) => s.name === tbl)) {
        return `SELECT * FROM ${quoteIdent(tbl)}${orderBySql} LIMIT 1000`;
      }
    }

    return null;
  }

  // Case B: Direct DAX Measure / Scalar expression (e.g. `Total Votes = SUM(constituencywise_results[total_votes])` or `CALCULATE(...)`)
  let alias = 'dax_result';
  let exprBody = clean;
  const assignMatch = clean.match(/^([A-Za-z_][\w\s%()-]*)\s*=\s*([\s\S]+)$/);
  if (assignMatch && !assignMatch[1].includes('(') && !assignMatch[1].includes('[')) {
    alias = assignMatch[1].trim();
    exprBody = assignMatch[2].trim();
  }

  const sqlExpr = translateDaxExpr(exprBody, schemas, tablesUsed);
  if (tablesUsed.size === 0) return null;
  const base = [...tablesUsed][0];
  const fromSql = buildFromWithAutoJoins(base, [...tablesUsed], schemas);
  return `SELECT ROUND(${sqlExpr}, 4) AS ${quoteIdent(alias)} FROM ${fromSql}`;
}

/** Join multiple referenced tables using verified workspace relationships when needed. */
function buildFromWithAutoJoins(baseTable: string, allTables: string[], schemas: TableSchema[]): string {
  const others = allTables.filter((t) => t !== baseTable);
  if (others.length === 0) return quoteIdent(baseTable);

  const rels = store.data.relationships.filter((r) => r.active && r.valid !== false);
  const joined = new Set<string>([baseTable]);
  let sql = quoteIdent(baseTable);

  let progress = true;
  while (progress) {
    progress = false;
    for (const target of others) {
      if (joined.has(target)) continue;
      const rel = rels.find(
        (r) =>
          (joined.has(r.fromTable) && r.toTable === target) ||
          (joined.has(r.toTable) && r.fromTable === target)
      );
      if (rel) {
        sql += ` LEFT JOIN ${quoteIdent(target)} ON ${quoteIdent(rel.fromTable)}.${quoteIdent(rel.fromColumn)} = ${quoteIdent(rel.toTable)}.${quoteIdent(rel.toColumn)}`;
        joined.add(target);
        progress = true;
      }
    }
  }
  // If any table still wasn't linked by a relationship, try matching shared column name
  for (const target of others) {
    if (joined.has(target)) continue;
    const tSchema = schemas.find((s) => s.name === target);
    const bSchema = schemas.find((s) => s.name === baseTable);
    const shared = tSchema?.columns.find((c) => bSchema?.columns.some((bc) => bc.name.toLowerCase() === c.name.toLowerCase()));
    if (shared) {
      sql += ` LEFT JOIN ${quoteIdent(target)} ON ${quoteIdent(baseTable)}.${quoteIdent(shared.name)} = ${quoteIdent(target)}.${quoteIdent(shared.name)}`;
      joined.add(target);
    }
  }
  return sql;
}

/** AI-assisted fallback compiler for complex DAX (RANKX, VAR...RETURN, time-intelligence). */
async function compileDaxWithAI(dax: string, schemas: TableSchema[]): Promise<string> {
  const norm = normalizeAISettings(store.data.aiSettings);
  const cfg = norm.provider !== 'deterministic' ? providerConfig(norm, norm.provider) : null;
  if (!cfg) {
    throw new Error(
      'This DAX expression uses advanced syntax not supported by the offline DAX compiler. Configure an AI provider in Settings -> AI Providers or use SUM / CALCULATE / DIVIDE / EVALUATE SUMMARIZE / TOPN / FILTER.'
    );
  }
  const schemaSummary = schemas
    .map((s) => `Table "${s.name}": ${s.columns.map((c) => `"${c.name}" (${c.type})`).join(', ')}`)
    .join('\n');

  const body: Record<string, unknown> = {
    model: cfg.model,
    temperature: 0,
    max_tokens: 2048,
    messages: [
      {
        role: 'system',
        content: `You are a Power BI DAX and DuckDB SQL compiler. Convert the user's DAX query or measure into a single exact, read-only DuckDB SELECT query using ONLY the tables and columns in the schema. Return ONLY the raw DuckDB SQL query with no markdown fences and no explanation.`
      },
      {
        role: 'user',
        content: `Workspace Schema:\n${schemaSummary}\n\nDAX:\n${dax}`
      }
    ]
  };
  if (cfg.provider === 'nvidia' && /nemotron/i.test(cfg.model)) {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  const resp = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {})
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000)
  });
  if (!resp.ok) throw new Error(`DAX AI compiler error (${resp.status})`);
  const data = (await resp.json()) as { choices?: { message?: { content?: string } }[] };
  const raw = (data.choices?.[0]?.message?.content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:sql)?/gi, '')
    .replace(/```/g, '')
    .trim();
  if (!raw || !/^\s*(SELECT|WITH)\b/i.test(raw)) {
    throw new Error('Could not compile this DAX expression to DuckDB SQL.');
  }
  return raw;
}

export async function runDaxQuery(workspaceId: string, dax: string): Promise<DaxQueryResponse> {
  const trimmed = dax.trim();
  if (!trimmed) throw new Error('Please enter a DAX query or measure expression.');

  const schemas = await getAllTableSchemas(workspaceId);
  if (schemas.length === 0) throw new Error('No tables in this workspace yet. Upload data in Data Hub first.');

  let compiledSql = compileDaxDeterministic(trimmed, schemas);
  let engine: 'deterministic' | 'ai-transpiled' = 'deterministic';

  if (compiledSql) {
    try {
      const result = await runRawSql(workspaceId, compiledSql, { maxRows: 1000 });
      return { dax: trimmed, compiledSql, engine, result };
    } catch {
      // Fall through to AI compiler if deterministic translation hit a DuckDB error
      compiledSql = null;
    }
  }

  engine = 'ai-transpiled';
  compiledSql = await compileDaxWithAI(trimmed, schemas);
  const result = await runRawSql(workspaceId, compiledSql, { maxRows: 1000 });
  return { dax: trimmed, compiledSql, engine, result };
}
