import { areSemanticallyDistinctLabels } from './labelSemantics.js';
import type {
  ColumnStandardizationReport,
  StandardizationClassification,
  StandardizationDictionary,
  StandardizationSuggestion
} from '@wondertech/shared';
import { escapeSqlLiteral, executeStatement, invalidateSchema, quoteIdent, runRawSql } from './duckdb.js';
import { preserveOriginal } from './sourceVault.js';
import { newId, store } from './store.js';

// ============================================================================
// WonderTech BI — Phase 2 Correction: Reusable Semantic Value Standardization Engine
// Deterministic Normalization + Synonym Dictionaries + Levenshtein/Jaro-Winkler
// + Distinct-Entity Protection (e.g. Ghana's 16 Administrative Regions)
// ============================================================================

export const BUILT_IN_STANDARDIZATION_DICTIONARIES: StandardizationDictionary[] = [
  {
    id: 'payment_method_dictionary',
    name: 'Payment Methods',
    domain: 'payments',
    columnHints: ['payment', 'pay_method', 'payment_method', 'payment_type', 'tender'],
    mappings: {
      Cash: ['cash', 'cash payment', 'cash payments', 'cash on delivery', 'cod', 'physical cash', 'cashier'],
      'Mobile Money': ['momo', 'mobile money', 'mobilemoney', 'mobile money payment', 'mtn momo', 'vodafone cash', 'telecel cash', 'airteltigo money', 'at money', 'mm'],
      'Bank Transfer': ['bank transfer', 'bank transfers', 'bank trf', 'bank payment', 'wire transfer', 'wire', 'eft', 'ach', 'direct transfer', 'bank dep'],
      'Credit Card': ['credit card', 'credit cards', 'cc', 'visa credit', 'mastercard credit', 'card credit'],
      'Debit Card': ['debit card', 'debit cards', 'dc', 'atm card', 'visa debit', 'mastercard debit'],
      Card: ['card', 'card payment', 'pos card', 'pos'],
      Cheque: ['cheque', 'check', 'bank cheque', 'bank check']
    },
    updatedAt: '2026-12-08T00:00:00.000Z'
  },
  {
    id: 'sales_channel_dictionary',
    name: 'Sales Channels',
    domain: 'channels',
    columnHints: ['channel', 'sales_channel', 'order_channel', 'purchase_channel', 'source'],
    mappings: {
      'In-Store': ['in store', 'in-store', 'instore', 'store', 'physical store', 'walk in', 'walk-in', 'branch', 'retail store', 'offline'],
      Online: ['online', 'web', 'website', 'e-commerce', 'ecommerce', 'e commerce', 'online store', 'web store'],
      'Mobile App': ['mobile app', 'app', 'mobile', 'ios app', 'android app', 'in-app'],
      Wholesale: ['wholesale', 'b2b', 'bulk', 'corporate', 'distributor'],
      'Phone Order': ['phone', 'phone order', 'call center', 'tele-sales', 'telesales', 'whatsapp', 'social'],
      Marketplace: ['marketplace', 'third party', '3p', 'jumia', 'amazon']
    },
    updatedAt: '2026-12-08T00:00:00.000Z'
  },
  {
    id: 'order_status_dictionary',
    name: 'Order & Refund Statuses',
    domain: 'status',
    columnHints: ['status', 'order_status', 'transaction_status', 'refund_status', 'return_status'],
    mappings: {
      Completed: ['completed', 'complete', 'done', 'delivered', 'fulfilled', 'paid', 'settled', 'closed', 'success', 'succeeded'],
      Pending: ['pending', 'open', 'awaiting', 'in progress', 'on hold', 'unpaid', 'queued'],
      Cancelled: ['cancelled', 'canceled', 'void', 'voided', 'aborted', 'rejected', 'declined'],
      Approved: ['approved', 'approve', 'accepted'],
      Processed: ['processed', 'refunded', 'reimbursed']
    },
    updatedAt: '2026-12-08T00:00:00.000Z'
  },
  {
    id: 'product_category_dictionary',
    name: 'Product Categories',
    domain: 'products',
    columnHints: ['category', 'product_category', 'dept', 'department', 'sub_category', 'subcategory'],
    mappings: {
      Electronics: ['electronics', 'electronic', 'elec', 'tech', 'gadgets', 'consumer electronics'],
      'Home & Kitchen': ['home & kitchen', 'home and kitchen', 'home kitchen', 'household', 'kitchenware', 'appliances'],
      'Clothing & Apparel': ['clothing', 'apparel', 'clothing & apparel', 'fashion', 'garments', 'wear'],
      'Groceries & Food': ['groceries', 'grocery', 'food', 'food & beverage', 'fmcg', 'supermarket'],
      'Beauty & Personal Care': ['beauty', 'personal care', 'cosmetics', 'health & beauty', 'skincare'],
      Furniture: ['furniture', 'furnishings', 'home furniture', 'office furniture'],
      'Office Supplies': ['office supplies', 'stationery', 'office', 'supplies']
    },
    updatedAt: '2026-12-08T00:00:00.000Z'
  },
  {
    id: 'ghana_regions_dictionary',
    name: 'Ghana Administrative Regions (16 Regions)',
    domain: 'geography',
    columnHints: ['region', 'ghana_region', 'admin_region', 'province', 'state'],
    mappings: {
      'Greater Accra': ['greater accra', 'greater accra region', 'gt accra', 'gt. accra', 'accra region', 'gar'],
      Ashanti: ['ashanti', 'ashanti region', 'ashanti reg'],
      Western: ['western', 'western region', 'western reg'],
      'Western North': ['western north', 'western north region'],
      Central: ['central', 'central region', 'central reg'],
      Eastern: ['eastern', 'eastern region', 'eastern reg'],
      Volta: ['volta', 'volta region', 'volta reg'],
      Oti: ['oti', 'oti region'],
      Northern: ['northern', 'northern region', 'northern reg'],
      Savannah: ['savannah', 'savannah region'],
      'North East': ['north east', 'north-east', 'north east region', 'northeast'],
      'Upper East': ['upper east', 'upper east region', 'uer'],
      'Upper West': ['upper west', 'upper west region', 'uwr'],
      Bono: ['bono', 'bono region'],
      'Bono East': ['bono east', 'bono east region'],
      Ahafo: ['ahafo', 'ahafo region']
    },
    protectedDistinctValues: [
      'Greater Accra',
      'Ashanti',
      'Western',
      'Western North',
      'Central',
      'Eastern',
      'Volta',
      'Oti',
      'Northern',
      'Savannah',
      'North East',
      'Upper East',
      'Upper West',
      'Bono',
      'Bono East',
      'Ahafo'
    ],
    updatedAt: '2026-12-08T00:00:00.000Z'
  }
];

// ----------------------------------------------------------------------------
// String Normalization & Deterministic Similarity Metrics
// ----------------------------------------------------------------------------

function normKey(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[_/\\-]+/g, ' ')
    .replace(/[^a-z0-9\s&]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function singularize(s: string): string {
  if (s.endsWith('ies') && s.length > 4) return `${s.slice(0, -3)}y`;
  if (s.endsWith('s') && !s.endsWith('ss') && s.length > 3) return s.slice(0, -1);
  return s;
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let cur = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

export function jaroWinklerSimilarity(s1: string, s2: string): number {
  if (s1 === s2) return 1;
  const len1 = s1.length;
  const len2 = s2.length;
  if (len1 === 0 || len2 === 0) return 0;

  const matchDist = Math.max(0, Math.floor(Math.max(len1, len2) / 2) - 1);
  const s1Matches = new Array<boolean>(len1).fill(false);
  const s2Matches = new Array<boolean>(len2).fill(false);

  let matches = 0;
  for (let i = 0; i < len1; i++) {
    const start = Math.max(0, i - matchDist);
    const end = Math.min(i + matchDist + 1, len2);
    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;

  let k = 0;
  let transpositions = 0;
  for (let i = 0; i < len1; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }

  const jaro = (matches / len1 + matches / len2 + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  for (let i = 0; i < Math.min(4, len1, len2); i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

// ----------------------------------------------------------------------------
// Dictionary Registry CRUD
// ----------------------------------------------------------------------------

export function listStandardizationDictionaries(workspaceId?: string): StandardizationDictionary[] {
  const custom = workspaceId
    ? (store.data.standardizationDictionaries || []).filter((d) => d.workspaceId === workspaceId)
    : [];
  return [...custom, ...BUILT_IN_STANDARDIZATION_DICTIONARIES];
}

export function saveStandardizationDictionary(
  workspaceId: string,
  input: Omit<StandardizationDictionary, 'id' | 'workspaceId' | 'updatedAt'> & { id?: string }
): StandardizationDictionary {
  if (!input.name?.trim()) throw new Error('Dictionary name is required.');
  if (!Array.isArray(store.data.standardizationDictionaries)) store.data.standardizationDictionaries = [];
  const now = new Date().toISOString();

  if (input.id) {
    const existing = store.data.standardizationDictionaries.find(
      (d) => d.workspaceId === workspaceId && d.id === input.id
    );
    if (existing) {
      existing.name = input.name.trim();
      existing.domain = input.domain;
      existing.columnHints = input.columnHints || [];
      existing.mappings = input.mappings || {};
      existing.protectedDistinctValues = input.protectedDistinctValues;
      existing.updatedAt = now;
      store.save();
      return existing;
    }
  }

  const dict: StandardizationDictionary = {
    id: newId('sdict'),
    workspaceId,
    name: input.name.trim(),
    domain: input.domain || 'custom',
    columnHints: input.columnHints || [],
    mappings: input.mappings || {},
    protectedDistinctValues: input.protectedDistinctValues,
    updatedAt: now
  };
  store.data.standardizationDictionaries.unshift(dict);
  store.save();
  return dict;
}

function matchDictionaryForColumn(
  columnName: string,
  values: string[],
  dicts: StandardizationDictionary[]
): StandardizationDictionary | undefined {
  const lowerCol = columnName.toLowerCase();
  // 1. Direct column-name hint match
  const byHint = dicts.find((d) => d.columnHints.some((h) => lowerCol.includes(h.toLowerCase())));
  if (byHint) return byHint;

  // 2. Value-based match (>= 2 distinct observed values match a dictionary's canonical/synonym entries)
  let best: { dict: StandardizationDictionary; hits: number } | null = null;
  for (const d of dicts) {
    const vocab = new Set<string>();
    for (const [canon, syns] of Object.entries(d.mappings)) {
      vocab.add(normKey(canon));
      for (const s of syns) vocab.add(normKey(s));
    }
    const hits = values.filter((v) => vocab.has(normKey(v))).length;
    if (hits >= 2 && (!best || hits > best.hits)) {
      best = { dict: d, hits };
    }
  }
  return best?.dict;
}

/**
 * Non-destructive comparison normalization for relationship discovery.
 * Reuses built-in + workspace standardization dictionaries, Unicode/case/whitespace/plural folding,
 * and safe typo matching (edit distance <= 1 against known dictionary canonicals) without altering source data.
 */
export function normalizeValuesForComparison(
  workspaceId: string,
  columnHint: string,
  values: string[]
): Map<string, { key: string; kind: 'exact' | 'normalized' | 'synonym' | 'fuzzy' }> {
  const dicts = listStandardizationDictionaries(workspaceId);
  const activeDict = matchDictionaryForColumn(columnHint, values, dicts);
  const synonymToCanon = new Map<string, string>();
  const canonicalKeys: string[] = [];
  const protectedSet = new Set<string>();

  if (activeDict) {
    for (const p of activeDict.protectedDistinctValues || []) {
      protectedSet.add(normKey(p));
    }
    for (const [canon, syns] of Object.entries(activeDict.mappings)) {
      const ck = normKey(canon);
      canonicalKeys.push(ck);
      synonymToCanon.set(ck, ck);
      synonymToCanon.set(ck.replace(/s$/, ''), ck);
      for (const s of syns) {
        const sk = normKey(s);
        if (sk) synonymToCanon.set(sk, ck);
      }
    }
  }

  const out = new Map<string, { key: string; kind: 'exact' | 'normalized' | 'synonym' | 'fuzzy' }>();
  for (const raw of values) {
    const trimmed = raw.trim();
    const nk = normKey(trimmed);
    if (!nk) {
      out.set(raw, { key: '', kind: 'exact' });
      continue;
    }
    if (protectedSet.has(nk)) {
      out.set(raw, { key: nk, kind: trimmed.toLowerCase() === nk ? 'exact' : 'normalized' });
      continue;
    }
    const dictHit = synonymToCanon.get(nk) || synonymToCanon.get(nk.replace(/s$/, ''));
    if (dictHit) {
      out.set(raw, {
        key: dictHit,
        kind: dictHit === nk ? (trimmed.toLowerCase() === nk ? 'exact' : 'normalized') : 'synonym'
      });
      continue;
    }
    // Safe typo check (edit distance 1, high Jaro-Winkler) against dictionary canonicals
    if (canonicalKeys.length > 0 && !/\d/.test(trimmed) && nk.length >= 3) {
      let best: { ck: string; score: number } | null = null;
      for (const ck of canonicalKeys) {
        if (!ck || protectedSet.has(ck)) continue;
        if (areSemanticallyDistinctLabels(nk, ck)) continue;
        const dist = levenshteinDistance(nk, ck);
        if (dist === 1) {
          const jw = jaroWinklerSimilarity(nk, ck);
          if (jw >= 0.86 && (!best || jw > best.score)) best = { ck, score: jw };
        }
      }
      if (best) {
        out.set(raw, { key: best.ck, kind: 'fuzzy' });
        continue;
      }
    }
    out.set(raw, {
      key: nk,
      kind: trimmed === nk ? 'exact' : 'normalized'
    });
  }
  return out;
}

// ----------------------------------------------------------------------------
// Core Column Standardization Analyzer
// ----------------------------------------------------------------------------

export async function analyzeColumnStandardization(
  workspaceId: string,
  tableName: string,
  columnName: string,
  options: { dictionaryId?: string; maxDistinct?: number } = {}
): Promise<ColumnStandardizationReport> {
  const started = performance.now();
  const qt = quoteIdent(tableName);
  const qc = quoteIdent(columnName);
  const maxDistinct = options.maxDistinct ?? 200;

  const [cntRes, freqRes] = await Promise.all([
    runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qt}`, { maxRows: 1 }),
    runRawSql(
      workspaceId,
      `SELECT CAST(${qc} AS VARCHAR) AS val, COUNT(*) AS cnt
       FROM ${qt}
       WHERE ${qc} IS NOT NULL AND TRIM(CAST(${qc} AS VARCHAR)) <> ''
       GROUP BY 1
       ORDER BY cnt DESC, val ASC
       LIMIT ${maxDistinct}`,
      { maxRows: maxDistinct }
    )
  ]);

  const totalRows = Number(cntRes.rows[0]?.cnt ?? 0);
  const observed = freqRes.rows.map((r) => ({ value: String(r.val ?? ''), count: Number(r.cnt ?? 0) }));
  const dicts = listStandardizationDictionaries(workspaceId);
  const activeDict = options.dictionaryId
    ? dicts.find((d) => d.id === options.dictionaryId)
    : matchDictionaryForColumn(columnName, observed.map((o) => o.value), dicts);

  // Build reverse lookup from active dictionary
  const synToCanon = new Map<string, { canonical: string; isExactCanon: boolean }>();
  const protectedSet = new Set<string>(
    (activeDict?.protectedDistinctValues || []).map((v) => normKey(v))
  );
  const canonicalPool: string[] = [];

  if (activeDict) {
    for (const [canon, syns] of Object.entries(activeDict.mappings)) {
      canonicalPool.push(canon);
      synToCanon.set(normKey(canon), { canonical: canon, isExactCanon: true });
      synToCanon.set(singularize(normKey(canon)), { canonical: canon, isExactCanon: true });
      for (const s of syns) {
        const nk = normKey(s);
        if (!synToCanon.has(nk)) synToCanon.set(nk, { canonical: canon, isExactCanon: false });
        const sg = singularize(nk);
        if (!synToCanon.has(sg)) synToCanon.set(sg, { canonical: canon, isExactCanon: false });
      }
    }
  }

  // Group formatting-identical values first (choosing most frequent spelling as local canonical if no dict)
  const localGroups = new Map<string, { canonical: string; totalCount: number }>();
  for (const item of observed) {
    const nk = normKey(item.value);
    const sg = singularize(nk);
    const existing = localGroups.get(nk) || localGroups.get(sg);
    if (!existing) {
      localGroups.set(nk, { canonical: item.value.trim(), totalCount: item.count });
    } else {
      existing.totalCount += item.count;
    }
  }

  const allCanonicals = Array.from(
    new Set([...canonicalPool, ...Array.from(localGroups.values()).map((g) => g.canonical)])
  );

  const suggestions: StandardizationSuggestion[] = [];
  const afterAutoSet = new Set<string>();

  for (const item of observed) {
    const raw = item.value;
    const nk = normKey(raw);
    const sg = singularize(nk);

    // 1. Dictionary exact / synonym / abbreviation match
    const dictHit = synToCanon.get(nk) || synToCanon.get(sg);
    if (dictHit) {
      if (raw === dictHit.canonical) {
        afterAutoSet.add(raw);
        continue; // Already exact canonical!
      }
      const isFormatting = normKey(raw) === normKey(dictHit.canonical);
      const isAbbrev = raw.trim().length <= 8 && raw.trim().length < dictHit.canonical.length * 0.65;
      const classification: StandardizationClassification = isFormatting
        ? 'formatting'
        : isAbbrev
        ? 'abbreviation'
        : 'synonym';
      const confidence = isFormatting ? 100 : isAbbrev ? 96 : 99;
      suggestions.push({
        id: newId('std'),
        originalValue: raw,
        canonicalValue: dictHit.canonical,
        frequency: item.count,
        confidence,
        classification,
        autoSafe: true,
        reason: isFormatting
          ? `Case/punctuation/whitespace variation of "${dictHit.canonical}".`
          : `Matched known ${classification} in "${activeDict!.name}" dictionary.`,
        dictionaryId: activeDict?.id
      });
      afterAutoSet.add(dictHit.canonical);
      continue;
    }

    // Never fuzzy-merge protected distinct entities (e.g. Greater Accra vs Eastern)
    if (protectedSet.has(nk)) {
      afterAutoSet.add(raw);
      continue;
    }

    // 2. Formatting/case/plural match against dominant observed value
    const localHit = localGroups.get(nk) || localGroups.get(sg);
    if (localHit && localHit.canonical !== raw) {
      suggestions.push({
        id: newId('std'),
        originalValue: raw,
        canonicalValue: localHit.canonical,
        frequency: item.count,
        confidence: 98,
        classification: 'formatting',
        autoSafe: true,
        reason: `Formatting, case, or pluralization variation of dominant value "${localHit.canonical}".`
      });
      afterAutoSet.add(localHit.canonical);
      continue;
    }

    // 3. Controlled Fuzzy Typo Detection (Levenshtein + Jaro-Winkler, excluding strings with digits/model codes)
    if (!/\d/.test(raw) && nk.length >= 3) {
      let bestMatch: { canon: string; score: number; dist: number } | null = null;
      for (const canon of allCanonicals) {
        const cnk = normKey(canon);
        if (!cnk || cnk === nk || /\d/.test(canon)) continue;
        // Spelled alike but opposite in meaning ("lights unlit" / "lights lit"): never a typo candidate.
        if (areSemanticallyDistinctLabels(raw, canon)) continue;
        // Never merge into another protected entity if raw looks like a different multi-word region
        if (protectedSet.has(cnk) && nk.includes(' ') && cnk.includes(' ')) continue;

        const dist = levenshteinDistance(nk, cnk);
        const jw = jaroWinklerSimilarity(nk, cnk);
        const maxDist = Math.max(1, Math.floor(Math.min(nk.length, cnk.length) * 0.28));
        if (dist <= maxDist && jw >= 0.84) {
          if (!bestMatch || jw > bestMatch.score) {
            bestMatch = { canon, score: jw, dist };
          }
        }
      }

      if (bestMatch) {
        const confidence = Math.min(97, Math.round(bestMatch.score * 100));
        const autoSafe = bestMatch.dist === 1 && confidence >= 88;
        suggestions.push({
          id: newId('std'),
          originalValue: raw,
          canonicalValue: bestMatch.canon,
          frequency: item.count,
          confidence,
          classification: autoSafe ? 'typo' : 'ambiguous',
          autoSafe,
          reason: autoSafe
            ? `High-confidence typographical variation (edit distance ${bestMatch.dist}, Jaro-Winkler ${confidence}%) of "${bestMatch.canon}".`
            : `Possible match to "${bestMatch.canon}" (${confidence}% similarity) — requires human approval.`,
          dictionaryId: activeDict?.id
        });
        afterAutoSet.add(autoSafe ? bestMatch.canon : raw);
        continue;
      }
    }

    afterAutoSet.add(raw);
  }

  suggestions.sort((a, b) => b.confidence - a.confidence || b.frequency - a.frequency);

  return {
    workspaceId,
    tableName,
    columnName,
    totalRows,
    distinctBefore: observed.length,
    distinctAfterAuto: afterAutoSet.size,
    detectedDictionaryId: activeDict?.id,
    suggestions,
    durationMs: Math.round((performance.now() - started) * 10) / 10
  };
}

/**
 * Apply approved standardization mappings to a DuckDB table column.
 * Preserves the immutable original in SourceVault and optionally adds `<col>_raw` for auditability.
 */
export async function applyColumnStandardization(
  workspaceId: string,
  tableName: string,
  columnName: string,
  mappings: { originalValue: string; canonicalValue: string }[],
  options: { preserveRawColumn?: boolean; allowDistinctMerge?: boolean } = {}
): Promise<{ ok: boolean; tableName: string; columnName: string; updatedRows: number; mappedValues: number; preservedColumn?: string }> {
  const cleanMappings = mappings.filter((m) => m.originalValue !== undefined && m.canonicalValue !== undefined && m.originalValue !== m.canonicalValue);
  // Refuse merges of labels that mean different things, even when hand-approved, unless explicitly forced.
  const opposite = cleanMappings.filter((m) => areSemanticallyDistinctLabels(String(m.originalValue), String(m.canonicalValue)));
  if (opposite.length > 0 && !options.allowDistinctMerge) {
    const err = new Error(
      `Refused: ${opposite.map((m) => `"${m.originalValue}" → "${m.canonicalValue}"`).join(', ')} would merge labels with different meanings (a negation or opposite word). Use Group Values to combine categories into a new column instead.`
    ) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  if (cleanMappings.length === 0) {
    return { ok: true, tableName, columnName, updatedRows: 0, mappedValues: 0 };
  }

  await preserveOriginal(workspaceId, tableName, `standardize:${columnName}`).catch(() => undefined);
  const qt = quoteIdent(tableName);
  const qc = quoteIdent(columnName);

  const whenClauses = cleanMappings
    .map((m) => `WHEN CAST(${qc} AS VARCHAR) = ${escapeSqlLiteral(m.originalValue)} THEN ${escapeSqlLiteral(m.canonicalValue)}`)
    .join(' ');
  const caseExpr = `CASE ${whenClauses} ELSE CAST(${qc} AS VARCHAR) END`;

  const origList = cleanMappings.map((m) => escapeSqlLiteral(m.originalValue)).join(', ');
  const countRes = await runRawSql(
    workspaceId,
    `SELECT COUNT(*) AS cnt FROM ${qt} WHERE CAST(${qc} AS VARCHAR) IN (${origList})`,
    { maxRows: 1 }
  );
  const updatedRows = Number(countRes.rows[0]?.cnt ?? 0);

  const desc = await runRawSql(workspaceId, `DESCRIBE ${qt}`, { maxRows: 1000 });
  const cols = desc.rows.map((r) => String(r.column_name));
  const rawBackupCol = `${columnName}_raw`;
  const hasRawAlready = cols.some((c) => c.toLowerCase() === rawBackupCol.toLowerCase());

  const selectCols = cols.map((c) => (c === columnName ? `${caseExpr} AS ${qc}` : quoteIdent(c)));
  if (options.preserveRawColumn && !hasRawAlready) {
    selectCols.push(`${qc} AS ${quoteIdent(rawBackupCol)}`);
  }

  await executeStatement(
    workspaceId,
    `CREATE OR REPLACE TABLE main.${qt} AS SELECT ${selectCols.join(', ')} FROM main.${qt}`
  );
  invalidateSchema(workspaceId);

  return {
    ok: true,
    tableName,
    columnName,
    updatedRows,
    mappedValues: cleanMappings.length,
    preservedColumn: options.preserveRawColumn ? rawBackupCol : undefined
  };
}
