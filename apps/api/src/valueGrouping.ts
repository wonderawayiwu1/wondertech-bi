/**
 * Suggestions for grouping a column's labels into categories (Power BI "Groups" / Power Query conditional column).
 *
 * 1. Domain groupings: built-in, rule-based maps for common analysis columns (e.g. road vehicle types -> Agricultural,
 *    Bike, Bus, Car, Other, Van; light conditions -> Day / Dark). Offered only when the rules recognise most of the
 *    column's values, so they never fire on an unrelated column.
 * 2. Shared-prefix grouping: "Darkness - lights lit" / "Darkness - no lighting" -> "Darkness".
 * Every suggestion maps each distinct value to exactly one group and reports coverage, so it can be applied with the
 * group_values transform (a NEW column; the original is never changed).
 */
import { quoteIdent, runRawSql } from './duckdb.js';

export interface GroupingSuggestion {
  id: string;
  title: string;
  source: 'domain' | 'prefix' | 'ai';
  newColumn: string;
  groups: Record<string, string[]>;
  /** share of rows whose value is placed by an explicit rule (the rest fall into the "otherwise" group) */
  coveragePct: number;
  otherwise: 'keep' | 'null' | { label: string };
  note?: string;
}

interface DomainGrouper {
  id: string;
  title: string;
  columnHint: RegExp;
  suffix: string;
  rules: { group: string; test: RegExp }[];
  otherLabel: string;
  /** minimum share of rows matched by an explicit rule before the grouper is offered */
  minMatchedPct: number;
}

const DOMAIN_GROUPERS: DomainGrouper[] = [
  {
    id: 'road_vehicle_type',
    title: 'Vehicle categories (Agricultural, Bike, Bus, Car, Van, Other)',
    columnHint: /vehicle|veh_type|vehicle_type|transport_mode|mode/i,
    suffix: '_group',
    rules: [
      { group: 'Agricultural', test: /agricultur|tractor|farm vehicle/i },
      { group: 'Bike', test: /motor ?cycle|motorbike|moped|scooter|pedal cycle|bicycle|\bbike\b|e-bike/i },
      { group: 'Bus', test: /\bbus\b|coach|minibus|mini-bus/i },
      { group: 'Car', test: /\bcar\b|\bcars\b|taxi|private hire|saloon|hatchback|\bsuv\b/i },
      { group: 'Van', test: /\bvan\b|goods|lorry|truck|\bhgv\b|\blgv\b|mgw|tonne/i }
    ],
    otherLabel: 'Other',
    minMatchedPct: 70
  },
  {
    id: 'light_conditions_day_dark',
    title: 'Day / Dark',
    columnHint: /light|lighting|daylight|day_night/i,
    suffix: '_group',
    rules: [
      { group: 'Day', test: /^\s*(day ?light|day|daytime)\b/i },
      { group: 'Dark', test: /dark|night/i }
    ],
    otherLabel: 'Other',
    minMatchedPct: 90
  }
];

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

export async function columnValueCounts(workspaceId: string, table: string, column: string, limit = 400): Promise<{ value: string; count: number }[]> {
  const c = quoteIdent(column);
  const res = await runRawSql(
    workspaceId,
    `SELECT CAST(${c} AS VARCHAR) AS v, COUNT(*) AS n FROM ${quoteIdent(table)} WHERE ${c} IS NOT NULL GROUP BY 1 ORDER BY n DESC LIMIT ${limit}`,
    { maxRows: limit }
  );
  return res.rows.map((r) => ({ value: String(r.v), count: Number(r.n) }));
}

export function domainSuggestions(column: string, values: { value: string; count: number }[]): GroupingSuggestion[] {
  const total = values.reduce((a, v) => a + v.count, 0);
  const out: GroupingSuggestion[] = [];
  for (const g of DOMAIN_GROUPERS) {
    const groups: Record<string, string[]> = {};
    let matched = 0;
    for (const v of values) {
      const rule = g.rules.find((r) => r.test.test(v.value));
      const label = rule ? rule.group : g.otherLabel;
      if (rule) matched += v.count;
      (groups[label] ||= []).push(v.value);
    }
    const coverage = pct(matched, total);
    const hinted = g.columnHint.test(column);
    if (coverage < g.minMatchedPct || (!hinted && coverage < 95)) continue;
    if (Object.keys(groups).length < 2 || Object.keys(groups).length >= values.length) continue;
    out.push({
      id: g.id,
      title: g.title,
      source: 'domain',
      newColumn: `${column}${g.suffix}`,
      groups,
      coveragePct: coverage,
      otherwise: { label: g.otherLabel },
      note: `Rules recognise ${coverage}% of rows; anything else goes to "${g.otherLabel}".`
    });
  }
  return out;
}

/** "Darkness - lights lit" + "Darkness - no lighting" -> "Darkness"; values without a shared prefix keep their label. */
export function prefixSuggestion(column: string, values: { value: string; count: number }[]): GroupingSuggestion | null {
  const prefixOf = (v: string) => {
    const m = v.match(/^(.+?)\s*(?:-|:|\(|\/|–)\s*.+$/);
    return m ? m[1].trim() : null;
  };
  const byPrefix = new Map<string, string[]>();
  for (const v of values) {
    const p = prefixOf(v.value);
    if (p) byPrefix.set(p, [...(byPrefix.get(p) || []), v.value]);
  }
  const groups: Record<string, string[]> = {};
  for (const [p, vals] of byPrefix) if (vals.length >= 2) groups[p] = vals;
  if (Object.keys(groups).length === 0) return null;
  const grouped = new Set(Object.values(groups).flat());
  const total = values.reduce((a, v) => a + v.count, 0);
  const covered = values.filter((v) => grouped.has(v.value)).reduce((a, v) => a + v.count, 0);
  const resulting = Object.keys(groups).length + values.filter((v) => !grouped.has(v.value)).length;
  if (resulting >= values.length) return null;
  return {
    id: 'shared_prefix',
    title: `Group by shared prefix (${Object.keys(groups).join(', ')})`,
    source: 'prefix',
    newColumn: `${column}_group`,
    groups,
    coveragePct: pct(covered, total),
    otherwise: 'keep',
    note: 'Values without a shared prefix keep their own label.'
  };
}

/** Validates an AI or user-proposed grouping against the real values: each value in exactly one group. */
export function validateGrouping(groups: Record<string, unknown>, values: { value: string; count: number }[]): { groups: Record<string, string[]>; errors: string[] } {
  const known = new Set(values.map((v) => v.value));
  const seen = new Set<string>();
  const clean: Record<string, string[]> = {};
  const errors: string[] = [];
  for (const [label, raw] of Object.entries(groups || {})) {
    const name = String(label).trim().slice(0, 60);
    if (!name || !Array.isArray(raw)) continue;
    for (const v of raw.map(String)) {
      if (!known.has(v)) {
        errors.push(`"${v}" is not a value of this column.`);
        continue;
      }
      if (seen.has(v)) {
        errors.push(`"${v}" appears in more than one group.`);
        continue;
      }
      seen.add(v);
      (clean[name] ||= []).push(v);
    }
  }
  return { groups: clean, errors };
}

export async function suggestGroupings(workspaceId: string, table: string, column: string): Promise<{ values: { value: string; count: number }[]; suggestions: GroupingSuggestion[]; truncated: boolean }> {
  const values = await columnValueCounts(workspaceId, table, column, 401);
  const truncated = values.length > 400;
  const vals = values.slice(0, 400);
  const suggestions = [...domainSuggestions(column, vals)];
  const pre = prefixSuggestion(column, vals);
  if (pre) suggestions.push(pre);
  return { values: vals, suggestions, truncated };
}

