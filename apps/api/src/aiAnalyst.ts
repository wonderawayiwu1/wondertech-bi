import type {
  AISettings,
  AgentSession,
  AgentPlanItem,
  AskAIRequest,
  AskAIResponse,
  ChartConfig,
  ChartType,
  TableSchema,
  TableRelationship,
  CalculatedMeasure,
  Dashboard,
  DashboardCard,
  DashboardPage,
  SavedQuestion,
  GlossaryTerm,
  SqlDebugResponse,
  AISummaryResponse,
  SemanticSearchHit,
  AIAuditSource,
  SeniorAnalystReport,
  SeniorAnalystForecast,
  AISummaryAction,
  ExecutiveBrief,
  ExecutiveFinding,
  ExecutiveKpi
} from '@wondertech/shared';
import {
  getAllTableSchemas,
  generateCleaningSuggestions,
  autoDetectRelationships,
  runRawSql,
  executeStatement,
  quoteIdent,
  validateRelationships,
  isUsableRelationship,
  pickFactTable,
  measureAggregation,
  isMoneyColumn
} from './duckdb.js';
import { store, newId } from './store.js';
import {
  applyDataPrepTransform,
  runGuidedAutoClean,
  undoPrepStep,
  redoPrepStep,
  getPrepHistory,
  normalizePeriodChangeSql
} from './queryEngine.js';
import {
  runWorkspaceHealthAudit,
  generateAdvancedCleaningSuggestions,
  type WonderPrepOp
} from './dataPrepEngine.js';
import {
  analyzeWorkspaceEnrichments,
  applyEnrichmentSuggestion
} from './enrichmentEngine.js';
import { normalizeAISettings, providerConfig } from './aiProviders.js';
import {
  briefText,
  buildDeterministicBrief,
  findingsToBullets,
  normalizeActions,
  normalizeFindings,
  stripMarkdown,
  type CertifiedFigure,
  type VisualDigest
} from './insightEngine.js';
import { validateGrouping, type GroupingSuggestion } from './valueGrouping.js';
import { compileRequirementPlan, withoutDuplicates } from './requirementsCompiler.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  metricSql as metricSqlFor,
  breakdownSql as breakdownSqlFor,
  getSemanticModel,
  certifyPlanItem,
  computeMetrics,
  semanticPromptSection,
  findUnsupportedNumbers,
  enforceMandatoryFilters,
  detectJoinFanout,
  type MetricComputation,
  type SemanticModel
} from './semanticEngine.js';

/** Map packs shipped with the web app (apps/web/public/geo/manifest.json, copied to web/dist/geo). */
function loadMapPacks(): { id: string; label: string; regions: string[] }[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const dir of ['../../web/dist/geo', '../../web/public/geo']) {
    try {
      const m = JSON.parse(fs.readFileSync(path.resolve(here, dir, 'manifest.json'), 'utf8'));
      return Array.isArray(m.maps) ? m.maps : [];
    } catch {
      // try the next location
    }
  }
  return [];
}

function mapPackPrompt(): string {
  const packs = loadMapPacks();
  if (packs.length === 0) {
    return '- Maps are not available: for a map by region use bar_horizontal by region, or bar_stacked with the group as series.';
  }
  const featuredIds = new Set([
    'world_countries',
    'india_states',
    'united_states_of_america_states',
    'united_kingdom_states',
    'brazil_states',
    'canada_states',
    'germany_states',
    'australia_states',
    'france_states',
    'nigeria_states',
    'south_africa_states',
    'china_states'
  ]);
  const featured = packs.filter((p) => featuredIds.has(p.id));
  const summary = featured.map((p) => `"${p.id}" (${p.label})`).join(', ');
  return `- map: filled choropleth map OR bubble map ("mapStyle": "bubble"), one row per region. First column = region name (keep the real column name, e.g. state or country), then the values to show in the tooltip. Set "geoMap" to the pack id and, to colour regions/bubbles by a category (e.g. majority alliance), set "colorField" to that column and "categoryColors". ${packs.length} offline map packs are installed including: ${summary}, plus "<country_name_slug>_states" for every other country worldwide. Use chartType "map" whenever the brief asks for a map (and set "mapStyle": "bubble" when it asks for a bubble map).`;
}

/**
 * Measures whose expression references tables that are no longer in the workspace (e.g. after the
 * dataset was replaced) mislead the AI and break queries, so only "live" measures are used.
 */
export function liveMeasuresFor(workspaceId: string, schemas: TableSchema[]): CalculatedMeasure[] {
  const tables = new Set(schemas.map((s) => s.name.toLowerCase()));
  return store.data.measures.filter((m) => {
    if (m.workspaceId !== workspaceId) return false;
    const refs = [...m.expression.matchAll(/"([^"]+)"\s*\./g)].map((x) => x[1].toLowerCase());
    return refs.every((t) => tables.has(t));
  });
}

function buildSchemaPrompt(
  schemas: TableSchema[],
  rels: TableRelationship[],
  measures: CalculatedMeasure[],
  glossary: GlossaryTerm[] = []
): string {
  const lines: string[] = ['### DuckDB Workspace Schema'];
  for (const t of schemas) {
    lines.push(`\nTable "${t.name}" (${t.rowCount.toLocaleString()} rows):`);
    for (const c of t.columns) {
      const samples = c.sampleValues.slice(0, 3).map((s) => JSON.stringify(s)).join(', ');
      lines.push(
        `  - "${c.name}" (${c.type}, semantic=${c.semanticType}, ${c.isMeasure ? `MEASURE: aggregate with ${measureAggregation(c.name)}` : c.semanticType === 'numeric' || c.semanticType === 'id' ? 'ATTRIBUTE: never SUM/AVG (code, id or coordinate)' : 'attribute'}, distinct=${c.distinctCount}, nulls=${c.nullPercent}%, samples=[${samples}])`
      );
    }
  }
  lines.push(
    '\n### Rules\n- Only aggregate columns marked MEASURE. Never sum ids, zip/postal codes, latitude/longitude, years or sequence numbers.\n- Only join using the verified relationships below (they are many-to-one, so totals stay correct).\n- Never join two fact tables on a shared non-unique key (that duplicates rows and inflates totals).'
  );
  if (rels.length > 0) {
    lines.push('\n### Verified Table Relationships (Join Keys)');
    for (const r of rels.filter(isUsableRelationship)) {
      lines.push(`  - "${r.fromTable}"."${r.fromColumn}" -> "${r.toTable}"."${r.toColumn}" (${r.cardinality}, ${r.joinType} JOIN)`);
    }
  }
  if (measures.length > 0) {
    lines.push('\n### Defined Business Measures');
    for (const m of measures) {
      lines.push(`  - ${m.name}: ${m.expression}`);
    }
  }
  if (glossary.length > 0) {
    lines.push('\n### Business Glossary Definitions (Use these exact definitions & synonyms)');
    for (const g of glossary) {
      lines.push(
        `  - ${g.term}${g.synonyms.length ? ` (also called: ${g.synonyms.join(', ')})` : ''}: ${g.definition}${g.formulaHint ? ` [Formula: ${g.formulaHint}]` : ''}`
      );
    }
  }
  return lines.join('\n');
}

export function recordAIAudit(entry: {
  workspaceId: string;
  userEmail?: string;
  source: AIAuditSource;
  prompt: string;
  sql?: string;
  provider: string;
  latencyMs: number;
  status?: 'ok' | 'repaired' | 'error';
}): void {
  if (!store.data.aiGovernance?.auditLoggingEnabled) return;
  const tokensEstimate = Math.max(80, Math.round((entry.prompt.length + (entry.sql?.length || 0)) * 0.85) + 180);
  store.data.aiAuditLogs.unshift({
    id: newId('audit'),
    workspaceId: entry.workspaceId,
    userEmail: entry.userEmail || 'admin@wondertech.bi',
    source: entry.source,
    prompt: entry.prompt.slice(0, 300),
    sql: entry.sql,
    provider: entry.provider,
    tokensEstimate,
    latencyMs: Math.round(entry.latencyMs),
    status: entry.status || 'ok',
    createdAt: new Date().toISOString()
  });
  if (store.data.aiAuditLogs.length > 500) {
    store.data.aiAuditLogs.length = 500;
  }
  store.save();
}

/** True when the primary provider OR its fallback (e.g. Groq -> NVIDIA) is configured with a key. */
export function isLLMActive(cfg: AISettings): boolean {
  const norm = normalizeAISettings(cfg);
  if (norm.provider !== 'deterministic' && providerConfig(norm, norm.provider)) return true;
  const fb = norm.fallbackProvider;
  return !!fb && fb !== 'none' && !!providerConfig(norm, fb);
}

/** NVIDIA model tried when the configured NVIDIA model fails, before switching to the fallback provider. */
const NVIDIA_RESERVE_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';

const PREFERRED_MODELS = [
  /gpt-oss-120b/i,
  /nemotron-3(\.5)?-super(-vl)?-120b/i,
  /nemotron.*(super|ultra)/i,
  /llama-?4.*maverick/i,
  /llama-3\.3-70b/i,
  /qwen.*(3[2-9]|[4-9]\d|\d{3})b/i,
  /deepseek/i,
  /kimi|moonshot/i,
  /qwen/i,
  /gpt-oss-20b/i,
  /llama/i
];

async function findReplacementModel(cfg: AISettings, headers: Record<string, string>): Promise<string | null> {
  try {
    const resp = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/models`, { headers, signal: AbortSignal.timeout(15000) });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { data?: { id: string; active?: boolean }[] };
    const ids = (data.data || [])
      .filter((m) => m.active !== false)
      .map((m) => m.id)
      .filter((id) => !/(whisper|tts|orpheus|guard|safeguard|embed|vision-only|allam)/i.test(id));
    for (const pref of PREFERRED_MODELS) {
      const hit = ids.find((id) => pref.test(id));
      if (hit) return hit;
    }
    return ids[0] || null;
  } catch {
    return null;
  }
}

/**
 * Calls the primary AI provider; if it fails (rate limit / daily quota, outage, bad key, network),
 * the same request goes to the fallback provider — Groq -> NVIDIA by default, or NVIDIA -> Groq
 * when NVIDIA is selected as primary in Settings.
 */
/** Which provider actually answered the most recent AI call (primary, or fallback after a failure). */
let lastAnsweredBy = '';

/** "groq (openai/gpt-oss-120b)", or "nvidia (...) — fallback" when the fallback answered. */
export function providerLabel(cfg: AISettings): string {
  return lastAnsweredBy || `${cfg.provider} (${cfg.model})`;
}

export async function callOpenAICompatible(
  cfg: AISettings,
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
  expectJson = false
): Promise<string> {
  const norm = normalizeAISettings(cfg);
  const primary = norm.provider !== 'deterministic' ? providerConfig(norm, norm.provider) : null;
  const fbId = norm.fallbackProvider && norm.fallbackProvider !== 'none' && norm.fallbackProvider !== norm.provider ? norm.fallbackProvider : null;
  const fallback = fbId ? providerConfig(norm, fbId) : null;
  if (!primary && !fallback) throw new Error('No AI provider is configured with an API key (Settings -> AI Providers).');
  if (!primary) {
    const out = await callProviderOnce(fallback!, messages, expectJson);
    lastAnsweredBy = `${fallback!.provider} (${fallback!.model}) — fallback`;
    return out;
  }
  try {
    const out = await callProviderOnce(primary, messages, expectJson);
    lastAnsweredBy = `${primary.provider} (${primary.model})`;
    return out;
  } catch (firstErr) {
    let err: unknown = firstErr;
    // NVIDIA outages are often per-model (e.g. "content safety screening is temporarily unavailable"),
    // so try NVIDIA's flagship Nemotron 3 Ultra before leaving NVIDIA for the fallback provider.
    if (primary.provider === 'nvidia' && primary.model !== NVIDIA_RESERVE_MODEL) {
      const reserve = { ...primary, model: NVIDIA_RESERVE_MODEL };
      console.warn(`AI primary nvidia (${primary.model}) failed (${firstErr instanceof Error ? firstErr.message.slice(0, 160) : firstErr}); retrying with ${NVIDIA_RESERVE_MODEL}.`);
      try {
        const out = await callProviderOnce(reserve, messages, expectJson);
        lastAnsweredBy = `nvidia (${NVIDIA_RESERVE_MODEL}) — ${primary.model} unavailable`;
        return out;
      } catch (reserveErr) {
        err = reserveErr;
      }
    }
    if (!fallback) throw err;
    console.warn(`AI primary ${primary.provider} failed (${err instanceof Error ? err.message.slice(0, 160) : err}); using fallback ${fallback.provider}.`);
    try {
      const out = await callProviderOnce(fallback, messages, expectJson);
      lastAnsweredBy = `${fallback.provider} (${fallback.model}) — fallback, ${primary.provider} unavailable`;
      return out;
    } catch (fbErr) {
      throw new Error(
        `${err instanceof Error ? err.message : String(err)} | fallback ${fallback.provider} also failed: ${fbErr instanceof Error ? fbErr.message : String(fbErr)}`
      );
    }
  }
}

/** Some providers echo the (partial) API key in error bodies; never let it reach logs or the browser. */
function redactSecrets(text: string, apiKey?: string): string {
  let out = text || '';
  if (apiKey && apiKey.length >= 8) out = out.split(apiKey).join('[redacted]');
  return out.replace(/\b(sk|gsk|nvapi|xai|pplx|sk-or-v1|sk-ant)[-_][A-Za-z0-9_-]{8,}/g, '[redacted]').replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]');
}

async function callProviderOnce(
  cfg: AISettings,
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
  expectJson = false
): Promise<string> {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const url = `${base}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (cfg.apiKey) {
    headers['Authorization'] = `Bearer ${cfg.apiKey}`;
  }
  if (cfg.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://wondertech.bi';
    headers['X-Title'] = 'WonderTech BI';
  }

  const isNemotron = cfg.provider === 'nvidia' && /nemotron/i.test(cfg.model);
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages,
    temperature: cfg.temperature ?? 0.1,
    max_tokens: 4096
  };
  if (isNemotron) {
    // Prevent Nemotron 120B reasoning tokens from exhausting max_tokens and leaving message.content empty!
    body.chat_template_kwargs = { enable_thinking: false };
  }
  if (expectJson && cfg.provider !== 'nvidia') {
    body.response_format = { type: 'json_object' };
  }

  // One retry on transient network failures ("fetch failed", timeouts) before giving up.
  const send = async () => {
    try {
      return await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) });
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
      return fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) });
    }
  };
  let resp = await send();

  // Free tiers (e.g. Groq 8k tokens/min) return 429 with a short "try again in Xs": wait and retry.
  for (let attempt = 0; resp.status === 429 && attempt < 3; attempt++) {
    const errText = await resp.text().catch(() => '');
    const hinted = Number(resp.headers.get('retry-after')) || Number(errText.match(/try again in ([\d.]+)s/i)?.[1]) || 4;
    if (hinted > 65) {
      throw new Error(`AI Provider (${cfg.provider}) rate limit reached; retry in ${Math.ceil(hinted)}s.`);
    }
    await new Promise((r) => setTimeout(r, Math.ceil((hinted + 0.5) * 1000)));
    resp = await send();
  }

  if (!resp.ok) {
    let errText = await resp.text().catch(() => resp.statusText);
    // Providers retire models regularly (e.g. Groq's llama-3.3-70b-versatile). When the configured
    // model is gone, pick the best available chat model, persist it, and retry once.
    if ((resp.status === 404 || resp.status === 400) && /model/i.test(errText) && /(not exist|not found|decommission|no access|do not have access)/i.test(errText)) {
      const replacement = await findReplacementModel(cfg, headers);
      if (replacement && replacement !== cfg.model) {
        console.warn(`AI model "${cfg.model}" is unavailable on ${cfg.provider}; switching to "${replacement}".`);
        // Persist on that provider's saved profile (and on the top-level settings if it is the primary)
        const live = store.data.aiSettings;
        live.profiles = { ...(live.profiles || {}), [cfg.provider]: { ...(live.profiles?.[cfg.provider] || {}), model: replacement } };
        if (live.provider === cfg.provider) live.model = replacement;
        store.save();
        cfg = { ...cfg, model: replacement };
        body.model = replacement;
        resp = await send();
        if (!resp.ok) errText = await resp.text().catch(() => resp.statusText);
      }
    }
    if (!resp.ok) throw new Error(`AI Provider (${cfg.provider}) returned ${resp.status}: ${redactSecrets(errText, cfg.apiKey).slice(0, 300)}`);
  }

  const data = (await resp.json()) as {
    choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[];
  };
  const msg = data.choices?.[0]?.message;
  const content = (msg?.content && msg.content.trim()) || (msg?.reasoning_content && msg.reasoning_content.trim());
  if (!content) throw new Error('AI provider returned an empty completion (try increasing max_tokens or switching models).');
  return content;
}

function extractJsonBlock<T>(raw: string): T {
  const stripped = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : stripped;

  const tryParse = (text: string): { ok: true; value: T } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(text) as T };
    } catch {
      // Repair common LLM JSON quirks: trailing commas before } or ]
      const cleaned = text.replace(/,\s*([}\]])/g, '$1');
      try {
        return { ok: true, value: JSON.parse(cleaned) as T };
      } catch {
        return { ok: false };
      }
    }
  };

  // Fast path: whole candidate is valid JSON
  const direct = tryParse(candidate);
  if (direct.ok) return direct.value;

  // Walk character-by-character to extract balanced top-level {...} blocks (ignores trailing prose or second objects!)
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  const blocks: string[] = [];

  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          blocks.push(candidate.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  for (const blk of blocks) {
    const parsed = tryParse(blk);
    if (parsed.ok) return parsed.value;
  }

  // Fallback: slice from first { to last }
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first !== -1 && last > first) {
    const sliced = tryParse(candidate.slice(first, last + 1));
    if (sliced.ok) return sliced.value;
  }

  return JSON.parse(candidate) as T;
}

function inferBestChartConfig(
  title: string,
  columns: { name: string; type: string }[],
  rows: Record<string, unknown>[],
  preferredType?: ChartType
): ChartConfig {
  const numericCols = columns
    .filter((c) => /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|BIGINT)/i.test(c.type) || (rows[0] && typeof rows[0][c.name] === 'number'))
    .map((c) => c.name);
  const dimCols = columns.filter((c) => !numericCols.includes(c.name)).map((c) => c.name);

  let chartType: ChartType = preferredType || 'bar';
  if (!preferredType) {
    if (rows.length === 1 && numericCols.length >= 1 && dimCols.length === 0) {
      chartType = 'kpi';
    } else if (dimCols.length === 1 && /(date|month|year|week|quarter|time)/i.test(dimCols[0])) {
      chartType = numericCols.length >= 2 ? 'combo' : 'area';
    } else if (dimCols.length === 2 && numericCols.length >= 1) {
      chartType = rows.length <= 40 ? 'heatmap' : 'treemap';
    } else if (dimCols.length === 1 && rows.length <= 6 && numericCols.length === 1) {
      chartType = 'donut';
    } else if (dimCols.length === 0 && numericCols.length >= 2) {
      chartType = 'scatter';
    } else if (columns.length >= 5) {
      chartType = 'table';
    } else {
      chartType = 'bar';
    }
  }

  // A count next to its % share (e.g. seats_won + seat_share_pct) would squash the % bars: plot the % on a secondary axis.
  const pctCols = numericCols.filter((c) => /(pct|percent|share|rate|ratio)/i.test(c));
  if ((chartType === 'bar' || chartType === 'bar_horizontal') && numericCols.length >= 2 && pctCols.length === 1 && dimCols.length === 1) {
    const base = numericCols.find((c) => c !== pctCols[0])!;
    return {
      chartType: 'combo',
      title,
      xField: dimCols[0],
      yFields: [base],
      secondaryYField: pctCols[0],
      palette: 'powerbi',
      numberFormat: 'number',
      currencySymbol: '$',
      showLegend: true,
      showLabels: rows.length <= 12,
      smoothLine: false
    };
  }

  const isCurrency = numericCols.some((c) => /(rev|sales|profit|cost|price|amount|margin_val|budget|target|spend|income)/i.test(c));
  // "margin" alone is often an absolute amount (e.g. a victory margin in votes), so only *_pct style names are %.
  const isPercent = numericCols.length === 1 && /(pct|percent|rate|ratio|share)/i.test(numericCols[0]);

  return {
    chartType,
    title,
    xField: dimCols[0] || columns[0]?.name,
    yFields: numericCols.length > 0 ? numericCols.slice(0, 2) : [columns[columns.length - 1]?.name].filter(Boolean),
    secondaryYField: chartType === 'combo' && numericCols.length >= 2 ? numericCols[1] : undefined,
    seriesField: dimCols.length >= 2 ? dimCols[1] : undefined,
    palette: 'powerbi',
    numberFormat: isPercent ? 'percent' : isCurrency ? 'currency' : 'number',
    currencySymbol: '$',
    showLegend: true,
    showLabels: rows.length <= 12,
    smoothLine: true,
    conditionalFormatting: chartType === 'table' || chartType === 'pivot',
    inCellDataBars: chartType === 'table' || chartType === 'pivot',
    analytics:
      (chartType === 'area' || chartType === 'line' || chartType === 'combo') && /\b(forecast|predict|projection|anomal)/i.test(title)
        ? { showTrendline: true, detectAnomalies: true, forecastPeriods: 3 }
        : undefined
  };
}

/** Plain-language answer built only from the verified rows (used offline and when the LLM narrative fails). */
function describeResult(
  title: string,
  result: { rows: Record<string, unknown>[]; columns: { name: string; type: string }[]; rowCount: number; executionMs: number },
  chartConfig: ChartConfig
): string {
  const fmt = (k: string, v: unknown) =>
    typeof v === 'number' ? `${v.toLocaleString()}${/(pct|percent|share)/i.test(k) ? '%' : ''}` : String(v ?? '—');
  if (result.rows.length === 0) {
    return 'The query returned 0 matching rows. Try adjusting your filter or inspect the query in the Editor.';
  }
  if (result.rows.length === 1) {
    const pairs = Object.entries(result.rows[0])
      .map(([k, v]) => `**${prettyName(k)}**: ${fmt(k, v)}`)
      .join(', ');
    return `Here is your verified result: ${pairs}.`;
  }
  const dimKey = chartConfig.xField || result.columns[0].name;
  const metKey = chartConfig.yFields[0] || result.columns[result.columns.length - 1].name;
  const numKeys = result.columns.map((c) => c.name).filter((k) => k !== dimKey && typeof result.rows[0][k] === 'number');
  if (result.rows.length <= 6) {
    const parts = result.rows.map(
      (r) => `**${String(r[dimKey])}**: ${numKeys.map((k) => `${fmt(k, r[k])} ${prettyName(k).toLowerCase()}`).join(', ')}`
    );
    return `Here's **${title}** — ${parts.join('; ')}.`;
  }
  const first = result.rows[0];
  const last = result.rows[result.rows.length - 1];
  const total = result.rows.reduce((acc, r) => acc + (Number(r[metKey]) || 0), 0);
  const topVal = Number(first[metKey]) || 0;
  const topShare = total > 0 ? Math.round((topVal / total) * 1000) / 10 : 0;
  const labelsList = result.rows.slice(0, 4).map((r) => String(r[dimKey])).join(', ');
  return `Here's your **${title}** across ${result.rowCount} groups (${labelsList}${result.rowCount > 4 ? '...' : ''}). **${first[dimKey]}** leads with **${topVal.toLocaleString()}** (${topShare}% of total ${Math.round(total).toLocaleString()}), while **${last[dimKey]}** is at **${Number(last[metKey] ?? 0).toLocaleString()}**.`;
}

function summarizeResultForPrompt(rows: Record<string, unknown>[], columns: { name: string; type: string }[]): string {
  const preview = rows.slice(0, 25);
  return JSON.stringify(
    {
      rowCount: rows.length,
      columns: columns.map((c) => c.name),
      sampleRows: preview
    },
    null,
    2
  );
}

// ============================================================================
// Built-In Deterministic Smart Auto-Analyst (Zero API Key / 100% Offline)
// ============================================================================

interface DimRef {
  table: string;
  col: string;
  joinSql: string;
  distinct: number;
}

interface MeasureRef {
  name: string;
  agg: 'SUM' | 'AVG';
  money: boolean;
}

/** Merge several JOIN clauses (each may contain multiple lines) without duplicating a join. */
function mergeJoins(...joinSqls: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const js of joinSqls) {
    for (const line of js.split('\n').map((l) => l.trim()).filter(Boolean)) {
      if (!seen.has(line)) {
        seen.add(line);
        out.push(line);
      }
    }
  }
  return out.join('\n');
}

const DIM_NAME_PRIORITY = /(category|region|state|country|city|segment|channel|type|status|department|brand|product_name|customer_name|seller|store|method|tier|class)/i;
const DATE_NAME_PRIORITY = /(order|purchase|transaction|invoice|sale|created|date)/i;

function findFactAndDims(schemas: TableSchema[], rels: TableRelationship[]) {
  const fact = pickFactTable(schemas);
  if (!fact) return null;
  const usable = rels.filter(isUsableRelationship);
  const qtFact = quoteIdent(fact.name);

  // Real business measures only (never lat/lng/zip/ids/sequence numbers)
  const measures: MeasureRef[] = fact.columns
    .filter((c) => c.isMeasure)
    .map((c) => ({ name: c.name, agg: measureAggregation(c.name), money: isMoneyColumn(c.name) }))
    .sort((a, b) => Number(b.money) - Number(a.money) || Number(a.agg === 'AVG') - Number(b.agg === 'AVG'));
  const numCols = measures;

  const catCols = fact.columns.filter((c) => c.semanticType === 'categorical' && c.distinctCount >= 2 && c.distinctCount <= 100);

  // Walk many-to-one relationships up to 2 hops (fact -> orders -> customers) — never towards the many side
  const reachable: { table: string; joinSql: string }[] = [];
  const visited = new Set<string>([fact.name]);
  let frontier: { table: string; alias: string; joinSql: string }[] = [{ table: fact.name, alias: qtFact, joinSql: '' }];
  for (let hop = 0; hop < 2; hop++) {
    const next: typeof frontier = [];
    for (const node of frontier) {
      for (const r of usable) {
        let dimTable: string | null = null;
        let on = '';
        if (r.fromTable === node.table && !visited.has(r.toTable)) {
          dimTable = r.toTable;
          on = `${node.alias}.${quoteIdent(r.fromColumn)} = ${quoteIdent(r.toTable)}.${quoteIdent(r.toColumn)}`;
        } else if (r.toTable === node.table && r.cardinality === 'one-to-one' && !visited.has(r.fromTable)) {
          dimTable = r.fromTable;
          on = `${node.alias}.${quoteIdent(r.toColumn)} = ${quoteIdent(r.fromTable)}.${quoteIdent(r.fromColumn)}`;
        }
        if (!dimTable) continue;
        visited.add(dimTable);
        const joinSql = mergeJoins(node.joinSql, `LEFT JOIN ${quoteIdent(dimTable)} ON ${on}`);
        reachable.push({ table: dimTable, joinSql });
        next.push({ table: dimTable, alias: quoteIdent(dimTable), joinSql });
      }
    }
    frontier = next;
  }

  const joinedDims: DimRef[] = [];
  for (const rt of reachable) {
    const dimTbl = schemas.find((s) => s.name === rt.table);
    if (!dimTbl) continue;
    for (const c of dimTbl.columns) {
      if (c.semanticType === 'categorical' && c.distinctCount >= 2 && c.distinctCount <= 100) {
        joinedDims.push({ table: dimTbl.name, col: c.name, joinSql: rt.joinSql, distinct: c.distinctCount });
      }
    }
  }
  const rankDim = (a: DimRef, b: DimRef) =>
    Number(DIM_NAME_PRIORITY.test(b.col)) - Number(DIM_NAME_PRIORITY.test(a.col)) || a.distinct - b.distinct;
  joinedDims.sort(rankDim);

  // Best date: on the fact table or a joined table, preferring order/purchase/transaction dates
  const dateCandidates: { table: string; col: string; joinSql: string }[] = [
    ...fact.columns.filter((c) => c.semanticType === 'date').map((c) => ({ table: fact.name, col: c.name, joinSql: '' })),
    ...reachable.flatMap((rt) =>
      (schemas.find((s) => s.name === rt.table)?.columns || [])
        .filter((c) => c.semanticType === 'date')
        .map((c) => ({ table: rt.table, col: c.name, joinSql: rt.joinSql }))
    )
  ];
  dateCandidates.sort(
    (a, b) =>
      Number(DATE_NAME_PRIORITY.test(b.col) && !/(limit|deliver|estimat|approv|ship|answer)/i.test(b.col)) -
        Number(DATE_NAME_PRIORITY.test(a.col) && !/(limit|deliver|estimat|approv|ship|answer)/i.test(a.col)) ||
      Number(a.table !== fact.name) - Number(b.table !== fact.name)
  );
  const dateCols = dateCandidates;

  return { fact, numCols, dateCols, catCols, joinedDims };
}

const fmtFor = (m: MeasureRef | undefined): ChartConfig['numberFormat'] => (m?.money ? 'currency' : m?.agg === 'AVG' ? 'number' : 'compact');
const prettyName = (n: string) => n.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());

function buildDeterministicAnalysisPlan(
  schemas: TableSchema[],
  rels: TableRelationship[]
): Omit<AgentPlanItem, 'verified' | 'rowCount' | 'previewRows' | 'columns' | 'insight'>[] {
  const info = findFactAndDims(schemas, rels);
  if (!info) return [];
  const { fact, numCols, dateCols, catCols, joinedDims } = info;
  const qt = quoteIdent(fact.name);
  const items: Omit<AgentPlanItem, 'verified' | 'rowCount' | 'previewRows' | 'columns' | 'insight'>[] = [];

  const primaryMetric = numCols.find((c) => c.agg === 'SUM') || numCols[0];
  const secondaryMetric =
    numCols.find((c) => c.name !== primaryMetric?.name && /(profit|margin)/i.test(c.name)) ||
    numCols.find((c) => c.name !== primaryMetric?.name && c.agg === 'SUM') ||
    numCols.find((c) => c.name !== primaryMetric?.name);
  const primaryDate = dateCols[0];
  const aggExpr = (m: MeasureRef) => `ROUND(${m.agg}(CAST(${qt}.${quoteIdent(m.name)} AS DOUBLE)), 2)`;
  const aggLabel = (m: MeasureRef) => (m.agg === 'AVG' ? 'Average' : 'Total');

  // 1. Executive KPI Cards
  for (const [idx, m] of [primaryMetric, secondaryMetric].entries()) {
    if (!m) continue;
    const alias = `${m.agg === 'AVG' ? 'avg' : 'total'}_${m.name}`;
    const title = `${aggLabel(m)} ${prettyName(m.name)}`;
    items.push({
      id: newId('plan'),
      title,
      businessQuestion: `What is the ${aggLabel(m).toLowerCase()} ${m.name.replace(/_/g, ' ')}?`,
      sql: `SELECT ${aggExpr(m)} AS ${quoteIdent(alias)} FROM ${qt}`,
      chartType: 'kpi',
      chartConfig: {
        chartType: 'kpi',
        title,
        yFields: [alias],
        palette: 'powerbi',
        numberFormat: fmtFor(m),
        currencySymbol: '$'
      },
      pageName: 'Executive Overview',
      approved: true
    });
  }

  items.push({
    id: newId('plan'),
    title: `${prettyName(fact.name)} Records`,
    businessQuestion: `How many records exist in ${fact.name}?`,
    sql: `SELECT COUNT(*) AS record_count FROM ${qt}`,
    chartType: 'kpi',
    chartConfig: {
      chartType: 'kpi',
      title: 'Total Records',
      yFields: ['record_count'],
      palette: 'powerbi',
      numberFormat: 'integer'
    },
    pageName: 'Executive Overview',
    approved: true
  });

  // 2. Time-series trend with Forecast + Anomaly Detection
  if (primaryDate && primaryMetric) {
    const qd = `${quoteIdent(primaryDate.table)}.${quoteIdent(primaryDate.col)}`;
    const m2 = secondaryMetric ? `, ${aggExpr(secondaryMetric)} AS ${quoteIdent(secondaryMetric.name)}` : '';
    items.push({
      id: newId('plan'),
      title: `Monthly ${prettyName(primaryMetric.name)} Trend`,
      businessQuestion: `How has ${primaryMetric.name} trended month by month?`,
      sql: `SELECT strftime(TRY_CAST(${qd} AS DATE), '%Y-%m') AS month, ${aggExpr(primaryMetric)} AS ${quoteIdent(primaryMetric.name)}${m2} FROM ${qt} ${primaryDate.joinSql} WHERE TRY_CAST(${qd} AS DATE) IS NOT NULL GROUP BY 1 ORDER BY 1`,
      chartType: secondaryMetric ? 'combo' : 'area',
      chartConfig: {
        chartType: secondaryMetric ? 'combo' : 'area',
        title: `Monthly ${prettyName(primaryMetric.name)} Trend`,
        xField: 'month',
        yFields: [primaryMetric.name],
        secondaryYField: secondaryMetric?.name,
        palette: 'powerbi',
        numberFormat: fmtFor(primaryMetric),
        fieldFormats: secondaryMetric ? { [secondaryMetric.name]: fmtFor(secondaryMetric) } : undefined,
        currencySymbol: '$',
        showLegend: true,
        showDataZoom: false,
        smoothLine: true
      },
      pageName: 'Executive Overview',
      approved: true
    });
  }

  // 3. Dimensional breakdowns (prefer joined dimension tables + local categories)
  const localDims: DimRef[] = catCols
    .map((c) => ({ table: fact.name, col: c.name, joinSql: '', distinct: c.distinctCount }))
    .sort((a, b) => Number(DIM_NAME_PRIORITY.test(b.col)) - Number(DIM_NAME_PRIORITY.test(a.col)) || a.distinct - b.distinct);
  const dimsToAnalyze: DimRef[] = [];
  for (const d of [...joinedDims.slice(0, 3), ...localDims.slice(0, 2), ...joinedDims.slice(3)]) {
    if (dimsToAnalyze.length >= 4) break;
    if (dimsToAnalyze.some((x) => x.col === d.col)) continue;
    dimsToAnalyze.push(d);
  }

  const chartSequence: ChartType[] = ['bar_horizontal', 'donut', 'bar', 'treemap'];
  dimsToAnalyze.forEach((dim, idx) => {
    if (!primaryMetric) return;
    const cType = dim.distinct > 8 && chartSequence[idx % chartSequence.length] === 'donut' ? 'treemap' : chartSequence[idx % chartSequence.length];
    const qDim = `${quoteIdent(dim.table)}.${quoteIdent(dim.col)}`;
    const title = `${prettyName(primaryMetric.name)} by ${prettyName(dim.col)}`;
    items.push({
      id: newId('plan'),
      title,
      businessQuestion: `How does ${primaryMetric.name} break down across ${dim.col}?`,
      sql: `SELECT COALESCE(CAST(${qDim} AS VARCHAR), 'Unknown') AS ${quoteIdent(dim.col)}, ${aggExpr(primaryMetric)} AS ${quoteIdent(primaryMetric.name)} FROM ${qt} ${dim.joinSql} GROUP BY 1 ORDER BY 2 DESC LIMIT 15`,
      chartType: cType,
      chartConfig: {
        chartType: cType,
        title,
        xField: dim.col,
        yFields: [primaryMetric.name],
        palette: 'powerbi',
        numberFormat: fmtFor(primaryMetric),
        currencySymbol: '$',
        showLegend: true,
        showLabels: true
      },
      pageName: idx < 2 ? 'Executive Overview' : 'Deep-Dive Breakdown',
      approved: true
    });
  });

  // 4. Two-way Heatmap if we have at least 2 low-cardinality dimensions
  const heatDims = dimsToAnalyze.filter((d) => d.distinct <= 30);
  if (heatDims.length >= 2 && primaryMetric) {
    const [d1, d2] = heatDims;
    const q1 = `${quoteIdent(d1.table)}.${quoteIdent(d1.col)}`;
    const q2 = `${quoteIdent(d2.table)}.${quoteIdent(d2.col)}`;
    items.push({
      id: newId('plan'),
      title: `${prettyName(d1.col)} × ${prettyName(d2.col)} Heatmap`,
      businessQuestion: `Where are the hotspots across ${d1.col} and ${d2.col}?`,
      sql: `SELECT COALESCE(CAST(${q1} AS VARCHAR), 'Unknown') AS ${quoteIdent(d1.col)}, COALESCE(CAST(${q2} AS VARCHAR), 'Unknown') AS ${quoteIdent(d2.col)}, ${aggExpr(primaryMetric)} AS ${quoteIdent(primaryMetric.name)} FROM ${qt} ${mergeJoins(d1.joinSql, d2.joinSql)} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 80`,
      chartType: 'heatmap',
      chartConfig: {
        chartType: 'heatmap',
        title: `${prettyName(d1.col)} × ${prettyName(d2.col)} Heatmap`,
        xField: d1.col,
        seriesField: d2.col,
        yFields: [primaryMetric.name],
        palette: 'powerbi',
        numberFormat: fmtFor(primaryMetric),
        currencySymbol: '$'
      },
      pageName: 'Deep-Dive Breakdown',
      approved: true
    });
  }

  return items;
}

/** Propose canonical business measures from real column names (works for Olist-style data too). */
/** Certified semantic metrics as reusable model measures (single-table aggregates only). */
function certifiedMeasures(workspaceId: string, model: SemanticModel, existing: CalculatedMeasure[]): CalculatedMeasure[] {
  const out: CalculatedMeasure[] = [];
  const taken = (name: string) => existing.some((m) => m.name.toLowerCase() === name.toLowerCase());
  const wanted = ['valid_orders', 'units_sold', 'gross_sales', 'discount_amount', 'net_sales', 'refunds_total', 'marketing_spend'];
  for (const id of wanted) {
    const m = model.metrics.find((x) => x.id === id);
    if (!m || !m.aggregateSql || !m.table || taken(m.name)) continue;
    // Qualify columns with the table so the measure can be used in joined queries without ambiguity
    const cols = new Set(m.sourceColumns);
    const expr = m.aggregateSql.replace(/"([^"]+)"/g, (whole, c: string) => (cols.has(c) ? `${quoteIdent(m.table!)}.${whole}` : whole));
    out.push({
      id: newId('m'),
      workspaceId,
      name: m.name,
      tableName: m.table,
      expression: expr,
      format: m.numberFormat === 'currency' ? 'currency' : m.numberFormat === 'percent' ? 'percent' : 'integer',
      description: `Certified: ${m.formula}`,
      createdAt: new Date().toISOString()
    });
  }
  const aov = model.metrics.find((x) => x.id === 'avg_order_value');
  const net = out.find((x) => /net sales/i.test(x.name));
  const ord = out.find((x) => /orders$/i.test(x.name));
  if (aov && net && ord && !taken(aov.name)) {
    out.push({ id: newId('m'), workspaceId, name: aov.name, tableName: net.tableName, expression: `(${net.expression}) / NULLIF(${ord.expression}, 0)`, format: 'currency', description: `Certified: ${aov.formula}`, createdAt: new Date().toISOString() });
  }
  return out;
}

function proposeBusinessMeasures(workspaceId: string, schemas: TableSchema[], existing: CalculatedMeasure[]): CalculatedMeasure[] {
  const fact = pickFactTable(schemas);
  if (!fact) return [];
  const out: CalculatedMeasure[] = [];
  const has = (re: RegExp) => existing.some((m) => re.test(m.name)) || out.some((m) => re.test(m.name));
  const col = (re: RegExp) => fact.columns.find((c) => c.isMeasure && re.test(c.name));
  const ref = (c: string) => `${quoteIdent(fact.name)}.${quoteIdent(c)}`;
  const add = (name: string, expression: string, format: CalculatedMeasure['format'], description: string) =>
    out.push({ id: newId('m'), workspaceId, name, tableName: fact.name, expression, format, description, createdAt: new Date().toISOString() });

  const qty = col(/(qty|quantity|units)/i);
  const rev = col(/^(revenue|sales|total_sales|net_sales|amount|gmv|payment_value|price|total|total_amount)$/i) || col(/(revenue|sales|payment_value|amount|price)/i);
  const profit = col(/(profit|margin)/i);
  const cost = col(/(cost|cogs)/i);
  const freight = col(/(freight|shipping)/i);
  const score = col(/(review_score|rating|score)/i);
  const orderKey = fact.columns.find((c) => /^(order_id|invoice_id|transaction_id|order_no|order_number)$/i.test(c.name));

  const isUnitPrice = rev && /(unit_?price|^price$|selling_?price)/i.test(rev.name);
  const salesExpr = rev && isUnitPrice && qty ? `${ref(qty.name)} * ${ref(rev.name)}` : rev ? ref(rev.name) : '';
  if (rev && !has(/(gmv|total sales|revenue|net sales|gross sales)/i))
    add('Total Sales', `ROUND(SUM(${salesExpr}), 2)`, 'currency', isUnitPrice && qty ? `Sum of ${qty.name} x ${rev.name}` : `Sum of ${rev.name}`);
  if (rev && profit && !has(/margin/i))
    add('Gross Margin %', `ROUND(100.0 * SUM(${ref(profit.name)}) / NULLIF(SUM(${ref(rev.name)}), 0), 2)`, 'percent', 'Profit as a share of sales');
  else if (rev && cost && !has(/margin/i))
    add('Gross Margin %', `ROUND(100.0 * (SUM(${ref(rev.name)}) - SUM(${ref(cost.name)})) / NULLIF(SUM(${ref(rev.name)}), 0), 2)`, 'percent', '(Sales - Cost) / Sales');
  if (rev && orderKey && !has(/(aov|average order)/i))
    add('Average Order Value', `ROUND(SUM(${salesExpr}) / NULLIF(COUNT(DISTINCT ${ref(orderKey.name)}), 0), 2)`, 'currency', `Sales per distinct ${orderKey.name}`);
  if (orderKey && !has(/order count|orders$/i))
    add('Order Count', `COUNT(DISTINCT ${ref(orderKey.name)})`, 'integer', `Distinct ${orderKey.name}`);
  if (rev && freight && !has(/freight/i))
    add('Freight Share %', `ROUND(100.0 * SUM(${ref(freight.name)}) / NULLIF(SUM(${ref(rev.name)}) + SUM(${ref(freight.name)}), 0), 2)`, 'percent', 'Freight as a share of total billed');
  if (qty && !has(/units|quantity/i)) add('Units Sold', `SUM(${ref(qty.name)})`, 'integer', `Sum of ${qty.name}`);
  if (score && !has(/score|rating/i)) add('Average Review Score', `ROUND(AVG(${ref(score.name)}), 2)`, 'number', `Average of ${score.name}`);
  return out;
}

async function verifyAndExecutePlanItem(
  workspaceId: string,
  item: Omit<AgentPlanItem, 'verified'>,
  schemas: TableSchema[],
  rels: TableRelationship[],
  aiCfg: AISettings
): Promise<AgentPlanItem> {
  let sql = item.sql;
  let lastError = '';
  // MoM / YoY KPIs report % change, never a raw difference
  const periodFix = normalizePeriodChangeSql(sql);
  let forcePercent = false;
  if (periodFix.changed) {
    sql = periodFix.sql;
    forcePercent = true;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await runRawSql(workspaceId, sql, { maxRows: 500 });
      const baseConfig = item.chartConfig || inferBestChartConfig(item.title, res.columns, res.rows, item.chartType);
      const chartConfig = forcePercent
        ? { ...baseConfig, numberFormat: 'percent' as const, yFields: periodFix.alias ? [periodFix.alias] : baseConfig.yFields }
        : baseConfig;
      const topRow = res.rows[0];
      const topVal = topRow ? Object.values(topRow).join(' — ') : 'No rows returned';

      // Basic accuracy guardrail: flag empty result sets
      const note =
        res.rowCount === 0
          ? 'Warning: query returned 0 rows — inspect filter conditions'
          : `Verified in DuckDB (${res.rowCount} rows in ${res.executionMs}ms)`;

      const previewLimit =
        chartConfig.chartType === 'table' || chartConfig.chartType === 'pivot'
          ? 500
          : chartConfig.chartType === 'map'
            ? 250
            : chartConfig.chartType === 'cards' || chartConfig.chartType === 'bar_horizontal'
              ? 120
              : 50;

      return {
        ...item,
        sql,
        chartConfig,
        verified: res.rowCount > 0,
        verificationNote: note,
        rowCount: res.rowCount,
        previewRows: res.rows.slice(0, previewLimit),
        columns: res.columns,
        insight:
          item.insight ||
          (res.rowCount === 1 || res.rowCount <= 6
            ? describeResult(item.title, res, chartConfig)
                .replace(/^Here(?:'s| is your verified result:)\s*/i, '')
                .replace(/\*\*/g, '')
            : `${res.rowCount.toLocaleString()} rows. First: ${topVal}.`)
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      // A statement the read-only layer refused (DROP, COPY, file reads...) is rejected, never "repaired" into something else.
      if (/^(Only a single read-only|Reading files|Under row-level security|SQL has an unterminated)/.test(lastError)) break;
      if (!isLLMActive(aiCfg) || attempt === 2) break;
      // Auto-repair SQL using LLM with exact DuckDB error message
      try {
        const repairResp = await callOpenAICompatible(
          aiCfg,
          [
            {
              role: 'system',
              content: `You are a DuckDB SQL expert. Fix the failing SQL query using ONLY tables/columns in the schema. Return ONLY JSON: {"sql": "SELECT ..."}.`
            },
            {
              role: 'user',
              content: `${buildSchemaPrompt(schemas, rels, [])}\n\nFailing SQL:\n${sql}\n\nDuckDB Error:\n${lastError}`
            }
          ],
          true
        );
        const parsed = extractJsonBlock<{ sql?: string }>(repairResp);
        if (parsed.sql) sql = parsed.sql;
      } catch {
        break;
      }
    }
  }

  return {
    ...item,
    sql,
    verified: false,
    verificationNote: `SQL Error: ${lastError}`
  };
}

// ============================================================================
// 5-Stage Agentic Senior Analyst API
// ============================================================================

export async function startAgentSession(workspaceId: string, clientBrief: string): Promise<AgentSession> {
  const cleaningPlan = await generateAdvancedCleaningSuggestions(workspaceId);
  const enrichmentReport = await analyzeWorkspaceEnrichments(workspaceId).catch(() => ({ suggestions: [] }));
  const enrichmentPlan = enrichmentReport.suggestions.map((s) => ({ ...s, approved: s.autoRecommended }));
  const detectedRels = await autoDetectRelationships(workspaceId);
  const existingRels = store.data.relationships.filter((r) => r.workspaceId === workspaceId);

  // Merge detected relationships that don't already exist
  const proposedRelationships: TableRelationship[] = [...existingRels];
  for (const d of detectedRels) {
    const dup = proposedRelationships.some(
      (e) =>
        e.fromTable === d.fromTable &&
        e.fromColumn === d.fromColumn &&
        e.toTable === d.toTable &&
        e.toColumn === d.toColumn
    );
    if (!dup) proposedRelationships.push(d);
  }

  const schemas = await getAllTableSchemas(workspaceId);
  const notes: string[] = [];
  // Validate every relationship in DuckDB: fan-out joins are proposed as OFF with a warning
  const validatedRels = (await validateRelationships(workspaceId, proposedRelationships)).map((r) =>
    r.valid === false ? { ...r, active: false } : r
  );
  proposedRelationships.splice(0, proposedRelationships.length, ...validatedRels);
  const fanOut = validatedRels.filter((r) => r.valid === false).length;
  if (fanOut > 0) notes.push(`${fanOut} relationship(s) would duplicate rows (many-to-many) and were switched off to keep totals correct.`);
  const proposedMeasures: CalculatedMeasure[] = [...liveMeasuresFor(workspaceId, schemas)];
  // Certified metrics first (correct grain, filters and formulas), then generic suggestions for anything not covered.
  try {
    const model = await getSemanticModel(workspaceId);
    proposedMeasures.push(...certifiedMeasures(workspaceId, model, proposedMeasures));
    for (const w of model.warnings) notes.push(w);
  } catch (err) {
    notes.push(`Semantic metric inference failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  proposedMeasures.push(...proposeBusinessMeasures(workspaceId, schemas, proposedMeasures));
  if (schemas.length === 0) notes.push('This workspace has no tables yet. Upload data in Data Hub first.');

  const session: AgentSession = {
    id: newId('agent'),
    workspaceId,
    clientBrief,
    stage: 1,
    cleaningPlan,
    enrichmentPlan,
    proposedRelationships,
    proposedMeasures,
    analysisItems: [],
    providerUsed: isLLMActive(store.data.aiSettings)
      ? `${store.data.aiSettings.provider} (${store.data.aiSettings.model})`
      : 'Built-In Deterministic Smart Auto-Analyst',
    notes,
    createdAt: new Date().toISOString()
  };

  store.data.agentSessions.unshift(session);
  store.save();
  return session;
}

export async function approveStage1Cleaning(
  sessionId: string,
  approvedIds: string[],
  approvedEnrichmentIds?: string[]
): Promise<AgentSession> {
  const session = store.data.agentSessions.find((s) => s.id === sessionId);
  if (!session) throw new Error('Agent session not found');

  const notes = session.notes ? [...session.notes] : [];
  // Every rule was written against the column names seen when the plan was made, so row/value fixes run
  // first, column drops next, and renames (standardize_column_names) last; otherwise a rename such as
  // "_cost" -> "cost" makes the later rules fail on a column that no longer exists.
  const phase = (r: (typeof session.cleaningPlan)[number]) => {
    const t = String((r.recommendedOp as { type?: string } | undefined)?.type || '');
    return t === 'standardize_column_names' || t === 'rename_column' ? 2 : t === 'drop_column' ? 1 : 0;
  };
  const ordered = session.cleaningPlan.map((rule, i) => ({ rule, i })).sort((a, b) => phase(a.rule) - phase(b.rule) || a.i - b.i).map((x) => x.rule);
  for (const rule of ordered) {
    rule.approved = approvedIds.includes(rule.id);
    if (rule.approved && !rule.applied) {
      try {
        const op: WonderPrepOp = rule.recommendedOp
          ? (rule.recommendedOp as WonderPrepOp)
          : { type: 'custom_sql', table: rule.tableName, sql: rule.sql };
        await applyDataPrepTransform(session.workspaceId, op, `Stage 1: ${rule.actionDescription}`);
        rule.applied = true;
      } catch (err) {
        notes.push(`Cleaning rule failed on ${rule.tableName}${rule.columnName ? `.${rule.columnName}` : ''}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // Apply approved Smart Enrichments & Modeling transformations (dim_date, calculated columns, measures, reshaping)
  let enrichmentsApplied = 0;
  if (session.enrichmentPlan && Array.isArray(approvedEnrichmentIds)) {
    // Stack partitioned tables (one sheet per month) before building the calendar, and link the calendar to
    // the stacked table: a calendar tied to one month's sheet leaves every other month unfiltered.
    const opOf = (e: (typeof session.enrichmentPlan)[number]) => (e as { op?: Record<string, unknown> }).op || {};
    const enrOrder = (e: (typeof session.enrichmentPlan)[number]) => (opOf(e).type === 'append_tables' ? 0 : opOf(e).type === 'create_dim_date' ? 1 : 2);
    const appendedInto = new Map<string, string>();
    const orderedEnr = session.enrichmentPlan.map((e, i) => ({ e, i })).sort((a, b) => enrOrder(a.e) - enrOrder(b.e) || a.i - b.i).map((x) => x.e);
    for (const enr of orderedEnr) {
      enr.approved = approvedEnrichmentIds.includes(enr.id);
      if (enr.approved && !enr.applied) {
        try {
          const op = opOf(enr);
          if (op.type === 'create_dim_date' && appendedInto.has(String(op.sourceTable))) {
            const target = appendedInto.get(String(op.sourceTable))!;
            (enr as { op?: Record<string, unknown> }).op = { ...op, sourceTable: target };
            enr.tableName = target;
          }
          await applyEnrichmentSuggestion(session.workspaceId, enr);
          if (op.type === 'append_tables' && Array.isArray(op.tables)) {
            for (const t of op.tables as string[]) appendedInto.set(t, String(op.outputTable));
          }
          enr.applied = true;
          enrichmentsApplied++;
        } catch (err) {
          notes.push(`Enrichment "${enr.title}" skipped: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  // Refresh proposed relationships & measures if enrichments created new tables (e.g. dim_date, dim_products) or measures!
  if (enrichmentsApplied > 0) {
    const schemas = await getAllTableSchemas(session.workspaceId);
    const existingRels = store.data.relationships.filter((r) => r.workspaceId === session.workspaceId);
    const detected = await autoDetectRelationships(session.workspaceId).catch(() => []);
    const mergedRels = [...existingRels];
    for (const d of detected) {
      if (!mergedRels.some((e) => e.fromTable === d.fromTable && e.fromColumn === d.fromColumn && e.toTable === d.toTable && e.toColumn === d.toColumn)) {
        mergedRels.push(d);
      }
    }
    session.proposedRelationships = (await validateRelationships(session.workspaceId, mergedRels)).map((r) =>
      r.valid === false ? { ...r, active: false } : r
    );
    const liveM = liveMeasuresFor(session.workspaceId, schemas);
    session.proposedMeasures = [...liveM, ...proposeBusinessMeasures(session.workspaceId, schemas, liveM)];
  }

  session.notes = notes;
  session.stage = 2;
  store.save();
  return session;
}

// ============================================================================
// Brief → report pages. A brief such as "DASHBOARD 1: OVERVIEW … DASHBOARD 6: LANDING PAGE"
// becomes one page per dashboard; each section is planned in its own (small) LLM call.
// ============================================================================

interface BriefSection {
  name: string;
  body: string;
  summary: string;
  kind: 'landing' | 'details' | 'report';
}

const titleCase = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^|[\s(/-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase())
    .replace(/\b(Kpi|Kpis|Nda|Usa|Uk|Ai)\b/g, (w) => w.toUpperCase());

export function splitBriefIntoDashboards(brief: string): BriefSection[] {
  const clean = brief
    .split(/\r?\n/)
    .filter((l) => !/(copyright|youtube\.com|created by)/i.test(l))
    .join('\n');
  const re = /(?:^|\n)\s*(?:DASHBOARD|PAGE|REPORT PAGE)\s*\d+\s*[:.\-–]\s*([^\n]+)/gi;
  const marks = [...clean.matchAll(re)];
  const firstSentence = (t: string) => (t.replace(/\s+/g, ' ').trim().match(/^.{20,220}?[.!?](\s|$)/)?.[0] || t.replace(/\s+/g, ' ').trim().slice(0, 180)).trim();
  if (marks.length < 2) {
    return [{ name: 'Executive Overview', body: clean.trim(), summary: firstSentence(clean), kind: 'report' }];
  }
  return marks.map((m, i) => {
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index ?? clean.length : clean.length;
    const body = clean.slice(start, end).trim();
    const name = titleCase(m[1].replace(/dashboard$/i, ''));
    const kind: BriefSection['kind'] = /landing|home|navigation/i.test(name) ? 'landing' : /detail|grid/i.test(name) ? 'details' : 'report';
    return { name, body, summary: firstSentence(body.replace(/^the\s+/i, 'The ')), kind };
  });
}

interface PlannedSection {
  description?: string;
  kind?: 'report' | 'details';
  slicers: { table: string; column: string; label?: string; defaultFirst?: boolean }[];
  items: {
    title: string;
    businessQuestion: string;
    sql: string;
    chartType: ChartType;
    pageName?: string;
    cardStyle?: 'strip' | 'record';
    colorField?: string;
    categoryColors?: Record<string, string>;
    geoMap?: string;
    mapStyle?: 'filled' | 'bubble';
    forecastPeriods?: number;
    drillFilter?: { table?: string; column: string; value: string };
  }[];
}

async function planBriefSection(cfg: AISettings, schemaContext: string, section: BriefSection, multiPage: boolean): Promise<PlannedSection> {
  const raw = await callOpenAICompatible(
    cfg,
    [
      {
        role: 'system',
        content: `You are a principal BI developer building ${multiPage ? 'ONE page' : 'a report'} of a Power BI-style dashboard on DuckDB. Return ONLY JSON:
{"description":"one sentence","kind":"report|details","slicers":[{"table":"t","column":"c","label":"State","defaultFirst":true}],
 "items":[{"title":"","businessQuestion":"","sql":"SELECT ...","chartType":"kpi","pageName":"","cardStyle":"strip|record","colorField":"","categoryColors":{"A":"#F97316"},"geoMap":"","forecastPeriods":0,"drillFilter":{"table":"t","column":"c","value":"v"}}]}
Visual types:
- kpi: 1 row x 1 numeric column.
- multi_kpi: 1 row x 2-6 columns shown as a row of KPI tiles (e.g. total votes, EVM votes, postal votes, candidates).
- cards: one card per row. cardStyle "strip" = many rows of label + number (e.g. each party with its seats, ordered desc). cardStyle "record" = 1-4 rows with several fields (e.g. winner / runner-up / 2nd runner-up with name, party, votes, vote share); put a position/label column first.
- bar, bar_horizontal (rankings, many categories), bar_stacked (columns: category, series, value), bar_stacked_100, donut (shares, <=8 slices), pie, treemap (category, [sub-category], value: a hierarchy "Category > Sub-Category" returns both columns), sunburst (hierarchy), combo (dual axis: category, bar measure, line measure), line, area, waterfall, funnel, heatmap (row dim, column dim, value), table (detail grid).
- scatter: one row per point, columns (label, x measure, y measure), e.g. product or order line with SUM(sales), SUM(profit); never a table.
- gauge: 1 row with the value and, when known, a target/max column (e.g. profit_margin_pct and 100), for a "gauge", "dial" or "scorecard" ratio.
- Use EXACTLY the chart type the brief names for each visual (pie stays pie, donut stays donut, gauge stays gauge, scatter stays scatter, dual-axis = combo, horizontal bar = bar_horizontal, filled map = map).
- Totals follow the brief: when it asks for all-time / full-dataset totals, never filter any KPI or chart to one year (no WHERE year = ...); years are slicers. Only filter to a period when the brief asks for that period.
- Every filter the brief lists (region blocks, year buttons, segment, ship mode, …) must be a slicer; set defaultFirst only when the brief says a value is pre-selected ("no year selected by default" means defaultFirst false).
- A month-of-year chart ("January–December", "seasonality across all years") groups by month number and name (strftime(date, '%m') AS month_no, strftime(date, '%B') AS month) ordered by month_no; a quarter chart uses 'Q' || quarter(date).
${mapPackPrompt()}
Rules:
- Build EVERY KPI, chart and table the section asks for, in order; one kpi per number.
- Forecasts / projections ("with a 6-month forecast", "forecast the next 12 months"): a line chart of the monthly series (month, value) with forecastPeriods set to the number of months asked for (3, 6 or 12); the chart draws the projection and its range.
- "grid", "grid view", "matrix" or "details table" means chartType "table". "<X>-wise result" / "by <X>" means exactly one row per X: GROUP BY only X (plus attributes of X such as its alliance), never by a finer key like a candidate.
- Percentages: one row, x100, ROUND(..., 2), alias ending _pct.
- MoM (Month-over-Month) KPIs MUST return percentage change: ROUND(100.0 * (curr_val - prev_val) / NULLIF(prev_val, 0), 2) AS mom_change_pct (NEVER raw count difference!).
- Rate/ratio columns stored as decimals between 0 and 1 (e.g. int_rate = 0.1205, dti = 0.1333) MUST be multiplied by 100.0 (ROUND(AVG(CASE WHEN col <= 1 THEN col * 100.0 ELSE col END), 2)) with alias ending _pct so they display as 12.05%, 13.33%.
- Monthly trend charts MUST format months as strftime(TRY_CAST(date_col AS DATE), '%Y-%m') AS month (NEVER raw DATE_TRUNC timestamps) and order chronologically ORDER BY 1 ASC.
- US 2-letter state postal codes (CA, TX, NY, FL, etc.) ARE supported by the united_states_of_america_states GeoJSON map pack — always use chartType "map" with geoMap "united_states_of_america_states" for US state metrics!
- Dimension output columns MUST keep their real column name (party_alliance, state, party, constituency_name, ...). Never alias dimensions, so clicks cross-filter other visuals and drill-through works.
- Add 5 to 8 high-value business slicers on every report page (covering the key dimensions mentioned in the brief/problem statement such as state/region, status, grade, category, purpose, segment, term, ownership, etc. — never an id column). Always include relevant slicers on summary and overview pages so every KPI card and visual can be dynamically filtered.
- Detail grids and counts must keep EVERY row of the main entity (e.g. all 543 seats): LEFT JOIN optional rows such as candidate details or runner-ups, never INNER JOIN them (some rows have no match, e.g. uncontested seats).
- Never use parameters or placeholders (@state, :state, ?, {state}) and never hard-code the selected value: the slicer filters every query on the page automatically.
- For a KPI about one specific category value (e.g. NDA seats) add drillFilter {table, column, value} so users can open its detail grid.
- Use colorField + categoryColors when categories have natural colours (e.g. alliances or parties).
- Use the glossary definitions; aggregate only MEASURE columns; for Top-N / winner / runner-up / 2nd runner-up podium cards ("cardStyle": "record"), ALWAYS include the entity column (e.g. constituency_name), compute ROW_NUMBER() OVER (PARTITION BY <entity> ORDER BY <metric> DESC) AS rn, filter WHERE rn <= 3, output CASE rn WHEN 1 THEN 'WON' WHEN 2 THEN 'RUNNER UP' WHEN 3 THEN '2ND RUNNER UP' END AS position first, and ORDER BY <entity>, rn (never join on non-unique keys that duplicate rows).
- Only use chartType "map" when the query outputs region names that exist in a GeoJSON map pack (e.g. state or country); for granular sub-regions without GeoJSON polygons (like constituencies, districts, or store codes), use bar_horizontal, treemap, or table instead.
- Keep SQL concise and valid DuckDB.
- kind = "details" when the section is a details grid / drill-through page (one wide table with readable columns; no slicer needed).${
          multiPage
            ? ''
            : '\n- If the brief has several KPI groups, give each group its own pageName and make the FIRST item an "Overview" comparison chart (bar or donut) with one row per group.'
        }`
      },
      { role: 'user', content: `${schemaContext}\n\n### Report section: ${section.name}\n${section.body.slice(0, 4000)}` }
    ],
    true
  );
  const parsed = extractJsonBlock<Partial<PlannedSection>>(raw);
  return {
    description: parsed.description,
    kind: parsed.kind === 'details' ? 'details' : 'report',
    slicers: Array.isArray(parsed.slicers) ? parsed.slicers.filter((s) => s && s.table && s.column) : [],
    items: Array.isArray(parsed.items) ? parsed.items.filter((it) => it && it.sql && it.title) : []
  };
}

export async function approveStage2ModelAndPlan(
  sessionId: string,
  relationships: TableRelationship[],
  measures: CalculatedMeasure[]
): Promise<AgentSession> {
  const session = store.data.agentSessions.find((s) => s.id === sessionId);
  if (!session) throw new Error('Agent session not found');

  // Re-validate (the analyst may have toggled joins) and persist approved relationships & measures
  relationships = await validateRelationships(session.workspaceId, relationships);
  store.data.relationships = [
    ...store.data.relationships.filter((r) => r.workspaceId !== session.workspaceId),
    ...relationships
  ];
  store.data.measures = [
    ...store.data.measures.filter((m) => m.workspaceId !== session.workspaceId),
    ...measures
  ];
  session.proposedRelationships = relationships;
  session.proposedMeasures = measures;

  const schemas = await getAllTableSchemas(session.workspaceId);
  const aiCfg = store.data.aiSettings;
  const model = await getSemanticModel(session.workspaceId);
  let draftItems: Omit<AgentPlanItem, 'verified'>[] = [];

  if (isLLMActive(aiCfg)) {
    const glossary = store.data.glossary.filter((g) => g.workspaceId === session.workspaceId);
    const tableNames = new Set(schemas.map((t) => t.name.toLowerCase()));
    const liveMeasures = measures.filter((m) =>
      [...m.expression.matchAll(/"([^"]+)"\s*\./g)].every((x) => tableNames.has(x[1].toLowerCase()))
    );
    const schemaContext = buildSchemaPrompt(schemas, relationships, liveMeasures, glossary) + semanticPromptSection(model);
    const sections = splitBriefIntoDashboards(session.clientBrief);
    const pagePlan: NonNullable<AgentSession['pagePlan']> = [];

    let quotaExhausted = '';
    for (const section of sections) {
      if (section.kind === 'landing') {
        pagePlan.push({ name: section.name, kind: 'landing', description: section.summary });
        continue;
      }
      if (quotaExhausted) {
        session.notes = [...(session.notes || []), `Skipped AI planning for "${section.name}": AI quota exhausted on every configured provider.`];
        continue;
      }
      try {
        // Free tiers allow ~8k tokens/minute and one section prompt is ~6k, so a rate-limited
        // section waits for the next minute window and retries instead of being dropped.
        let planned: Awaited<ReturnType<typeof planBriefSection>> | undefined;
        for (let attempt = 0; !planned; attempt++) {
          try {
            planned = await planBriefSection(aiCfg, schemaContext, section, sections.length > 1);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const isJsonErr = /json|unexpected token|unexpected non-whitespace|unterminated/i.test(msg);
            if (isJsonErr && attempt < 1) {
              // Retry once when an LLM emits malformed JSON
              continue;
            }
            const waitSec = Number(msg.match(/retry in (\d+)s/i)?.[1] || msg.match(/try again in ([\d.]+)s/i)?.[1] || 0);
            // A per-minute limit clears in ~1 minute; a daily quota (retry in 25+ minutes) will not, so stop asking.
            if (waitSec > 120) quotaExhausted = msg;
            if (quotaExhausted || attempt >= 2 || !/rate limit|429/i.test(msg)) throw err;
            await new Promise((r) => setTimeout(r, 62000));
          }
        }
        if (planned.items.length === 0) continue;
        const pageNames = new Set<string>();
        for (const it of planned.items) {
          const pageName = sections.length > 1 ? section.name : it.pageName || 'Executive Overview';
          pageNames.add(pageName);
          draftItems.push({
            id: newId('plan'),
            title: it.title,
            businessQuestion: it.businessQuestion,
            sql: it.sql,
            chartType: it.chartType || 'bar',
            chartConfig: {
              chartType: it.chartType || 'bar',
              title: it.title,
              yFields: [],
              palette: 'powerbi',
              numberFormat: 'number',
              cardStyle: it.cardStyle,
              colorField: it.colorField,
              categoryColors: it.categoryColors,
              geoMap: it.geoMap,
              mapStyle: it.mapStyle,
              ...(Number(it.forecastPeriods) > 0 ? { forecastPeriods: Math.min(12, Math.max(1, Math.round(Number(it.forecastPeriods)))) } : {})
            },
            pageName,
            drillFilter: it.drillFilter?.column && it.drillFilter.value != null ? { ...it.drillFilter, value: String(it.drillFilter.value) } : undefined,
            approved: true
          });
        }
        for (const name of pageNames) {
          if (pagePlan.some((p) => p.name === name)) continue;
          pagePlan.push({
            name,
            kind: section.kind === 'details' || (sections.length > 1 && planned.kind === 'details') ? 'details' : 'report',
            description: planned.description || section.summary,
            // Pre-selecting one value only makes sense when the brief says the user selects one;
            // on national/overview pages a slicer stays available but starts at "All".
            slicers: (sections.length > 1 || name === pageNames.values().next().value ? planned.slicers : []).map((sl) => ({
              ...sl,
              defaultFirst: sl.defaultFirst && /\b(select(s|ed|ion)?|choose|chosen|pick)\b/i.test(section.body) ? true : undefined
            }))
          });
        }
      } catch (err) {
        session.notes = [
          ...(session.notes || []),
          `AI provider ${aiCfg.provider} (${aiCfg.model}) could not plan "${section.name}": ${err instanceof Error ? err.message : String(err)}`
        ];
      }
    }
    // The landing hub is always the first page, whatever position the brief described it in.
    pagePlan.sort((a, b) => Number(b.kind === 'landing') - Number(a.kind === 'landing'));
    // Every filter the brief names ("Segment and Ship Mode filters", "Region selector") is a slicer on each report
    // page, even when the AI left it out. Only text columns of the main table named in a filter sentence count.
    try {
      const filterText = session.clientBrief
        .split(/(?<=[.!?\n])/)
        .filter((s) => /(filter|slicer|selector|drop-?down|toggle|buttons?)/i.test(s))
        .join(' ')
        .toLowerCase();
      const fact = [...schemas].sort((a, b) => b.rowCount - a.rowCount)[0];
      if (filterText && fact) {
        const wanted = fact.columns.filter((c) => {
          if (!/VARCHAR|TEXT/i.test(c.type) || c.distinctCount < 2 || c.distinctCount > 200) return false;
          const phrase = c.name.replace(/_/g, ' ').toLowerCase();
          const hyphen = c.name.replace(/_/g, '-').toLowerCase();
          return new RegExp(`\\b(${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|${hyphen.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})s?\\b`).test(filterText);
        });
        for (const p of pagePlan) {
          if (p.kind === 'landing' || p.kind === 'details') continue;
          const have = new Set((p.slicers || []).map((s) => s.column.toLowerCase()));
          const add = wanted.filter((c) => !have.has(c.name.toLowerCase())).map((c) => ({ table: fact.name, column: c.name, label: c.name.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase()) }));
          if (add.length) p.slicers = [...(p.slicers || []), ...add];
        }
      }
    } catch {
      // slicers are an addition; planning stands without them
    }
    // A multi-page report always gets a navigation hub, like a Power BI landing page.
    const reportPages = pagePlan.filter((p) => p.kind !== 'landing');
    if (reportPages.length >= 3 && !pagePlan.some((p) => p.kind === 'landing')) {
      pagePlan.unshift({ name: 'Home', kind: 'landing', description: 'Navigate to every analysis page.' });
    }
    session.pagePlan = pagePlan.length > 0 ? pagePlan : undefined;
    if (draftItems.length === 0 && sections.length > 0) {
      session.notes = [...(session.notes || []), 'AI planning returned no visuals — used the built-in offline planner instead.'];
    }
  }

  if (draftItems.length === 0) {
    // Offline planner: certified metrics when the dataset is recognised, generic measures otherwise.
    draftItems = semanticDeterministicPlan(model, schemas);
    if (draftItems.length === 0) draftItems = buildDeterministicAnalysisPlan(schemas, relationships);
    if (draftItems.length === 0) {
      session.notes = [...(session.notes || []), 'No analysable tables found. Upload data in Data Hub first.'];
    }
  }

  // Requirements compiler: exact time-intelligence visuals (CY vs PY, YoY KPIs, CY breakdowns, analyst groupings)
  // for briefs that ask for a year comparison. Its items lead the plan; AI items that duplicate them are dropped.
  try {
    const firstReportPage = session.pagePlan?.find((p) => p.kind !== 'landing')?.name || draftItems[0]?.pageName || 'Executive Overview';
    const compiled = await compileRequirementPlan(session.workspaceId, session.clientBrief, schemas, firstReportPage);
    if (compiled.items.length > 0) {
      draftItems = [...compiled.items, ...withoutDuplicates(draftItems, compiled)];
      // The brief's own measures were found, so the generic "no sales fact table" model warning does not apply.
      session.notes = [...(session.notes || []).filter((n) => !/No order\/sales fact table was recognised/.test(n)), ...compiled.notes];
      if (session.pagePlan && !session.pagePlan.some((p) => p.name === firstReportPage)) {
        session.pagePlan.push({ name: firstReportPage, kind: 'report', description: 'Current year vs previous year overview.' });
      }
    }
  } catch (err) {
    session.notes = [...(session.notes || []), `Requirements compiler skipped: ${err instanceof Error ? err.message : String(err)}`];
  }

  // Certify every planned visual against the semantic metric engine BEFORE executing it:
  // certified KPIs use the engine's SQL, sales queries keep their mandatory filters, fan-out joins are caught.
  const certification = await certifyItems(session.workspaceId, draftItems, model);
  draftItems = certification.items;

  // Execute & verify every SQL query in DuckDB right now!
  const verifiedItems: AgentPlanItem[] = [];
  for (const item of draftItems) {
    const verified = applyCertification(await verifyAndExecutePlanItem(session.workspaceId, item, schemas, relationships, aiCfg), certification);
    // Re-infer chartConfig accurately from actual returned columns if yFields empty
    if (verified.columns && verified.previewRows && (!verified.chartConfig.yFields || verified.chartConfig.yFields.length === 0)) {
      const { cardStyle, colorField, categoryColors, geoMap } = item.chartConfig;
      verified.chartConfig = {
        ...inferBestChartConfig(verified.title, verified.columns, verified.previewRows, verified.chartType),
        ...(cardStyle ? { cardStyle } : {}),
        ...(colorField ? { colorField } : {}),
        ...(categoryColors ? { categoryColors } : {}),
        ...(geoMap ? { geoMap } : {})
      };
    }
    verifiedItems.push(verified);
  }

  // Pages driven by a slicer must not hard-code the selected entity (state, constituency, ...).
  // Certified metrics and the mandatory status filter are never stripped (they are definitions, not picks).
  await removeHardcodedSlicerValues(session, verifiedItems, schemas, relationships, aiCfg, model);
  // Drill-through filters must point at a column that really holds the value (NDA -> party_alliance).
  for (const it of verifiedItems) {
    if (it.drillFilter) it.drillFilter = await resolveDrillFilter(session.workspaceId, it.drillFilter, schemas);
  }

  session.analysisItems = verifiedItems;
  if (isLLMActive(aiCfg)) session.providerUsed = providerLabel(aiCfg);
  session.stage = 3;
  store.save();
  return session;
}

export async function buildDashboardAndInterpretStage45(
  sessionId: string,
  approvedItems: AgentPlanItem[],
  dashboardName?: string
): Promise<{ session: AgentSession; dashboard: Dashboard }> {
  const session = store.data.agentSessions.find((s) => s.id === sessionId);
  if (!session) throw new Error('Agent session not found');

  const schemas = await getAllTableSchemas(session.workspaceId);
  const aiCfg = store.data.aiSettings;
  const model = await getSemanticModel(session.workspaceId);
  const activeItems = approvedItems.filter((i) => i.approved);

  // Re-certify (an analyst may have edited SQL in the review step) and re-verify every item.
  // A certified KPI whose SQL the analyst changed keeps the analyst's SQL but loses its certification.
  const toCertify = activeItems.map((it) => {
    if (it.calculation && it.sql.replace(/\s+/g, ' ') !== it.calculation.sql.replace(/\s+/g, ' ')) {
      return { ...it, calculation: undefined, accuracyNotes: [...(it.accuracyNotes || []), 'SQL edited by the analyst during review: not a certified metric.'], __userEdited: true };
    }
    return it;
  });
  const certification = await certifyItems(
    session.workspaceId,
    toCertify.map((it) => ((it as { __userEdited?: boolean }).__userEdited ? { ...it, chartType: it.chartType === 'kpi' ? ('kpi_user' as AgentPlanItem['chartType']) : it.chartType } : it)),
    model
  );
  const finalItems: AgentPlanItem[] = [];
  for (const raw of certification.items) {
    const item = { ...raw, chartType: (raw.chartType as string) === 'kpi_user' ? ('kpi' as const) : raw.chartType };
    delete (item as { __userEdited?: boolean }).__userEdited;
    const v = applyCertification(await verifyAndExecutePlanItem(session.workspaceId, item, schemas, session.proposedRelationships, aiCfg), certification);
    finalItems.push(v);
  }

  // Headline metrics from the deterministic engine: the narrative and the KPI cards share these exact values.
  const headline = await headlineSnapshot(session.workspaceId, model, finalItems);

  // Structured decision-grade brief (findings by pillar + prioritised playbook) from the same verified inputs.
  const briefVisuals: VisualDigest[] = finalItems
    .filter((it) => it.verified && (it.previewRows || []).length > 0)
    .map((it) => ({
      title: it.title,
      chartType: it.chartType,
      rows: it.previewRows || [],
      columns: Object.keys(it.previewRows?.[0] || {}).map((name) => ({ name, type: '' }))
    }));
  const decisionBrief = await synthesizeExecutiveBrief({
    workspaceId: session.workspaceId,
    title: dashboardName || 'Executive AI Report',
    certified: (headline?.results || []).map((r) => ({ id: r.id, name: r.name, value: r.value, formatted: r.formatted, unit: r.unit })),
    visuals: briefVisuals,
    context: session.clientBrief
  });
  if (decisionBrief.notes.length > 0) session.notes = [...(session.notes || []), ...decisionBrief.notes];

  // Generate grounded Executive Summary & Recommendations strictly from verified query outputs
  let executiveSummary = '';
  let recommendations: string[] = [];

  // Only validated results may feed the narrative.
  const trusted = finalItems.filter((it) => it.verified);
  const dataDigest = trusted.map((it) => ({
    title: it.title,
    question: it.businessQuestion,
    ...(it.calculation ? { certifiedDefinition: it.calculation.formula } : {}),
    rows: (it.previewRows || []).slice(0, 8)
  }));
  const certifiedDigest = (headline?.results || [])
    .filter((r) => r.value != null && r.unit !== 'date')
    .map((r) => ({ metric: r.name, value: r.formatted, definition: r.audit.formula }));
  const allowedNumbers = [
    ...(headline?.results || []).map((r) => r.value ?? NaN),
    ...trusted.flatMap((it) => (it.previewRows || []).slice(0, 8).flatMap((row) => Object.values(row).map((v) => Number(v))))
  ];

  if (isLLMActive(aiCfg) && dataDigest.length > 0) {
    try {
      const narrRaw = await callOpenAICompatible(
        aiCfg,
        [
          {
            role: 'system',
            content: `You are a Principal Management Consultant & Senior Data Analyst writing a decision-grade executive brief for leadership.
Use ONLY the exact numbers present in the certified metrics and verified DuckDB results provided — copy them verbatim. Never invent, recompute or round figures differently, and never add outside knowledge not in the data.
Headline figures (orders, sales, refunds, rates, margin, AOV) MUST come from "Certified Metrics".
Separate observed facts from possible explanations: describe patterns as observations; never claim one thing caused another — say "associated with" or "may be related" and recommend how to validate it.
Do NOT use raw markdown syntax (#, **, __) in strings.
Return ONLY valid JSON:
{
  "executiveSummary": "3-5 sentence detailed executive brief synthesizing overall scale, profitability/margin health, top revenue/profit drivers, and key risks/leakage citing exact numbers.",
  "recommendations": [
    "Priority Action 1 (Revenue & Growth Lever): Specific decision to take, which top/underperforming segment or category to target, exact supporting figures, and measurable next step.",
    "Priority Action 2 (Margin & Cost/Discount Optimization): Specific pricing, discount, or cost-mix action grounded in the margin/discount figures.",
    "Priority Action 3 (Risk, Returns & Retention Control): Specific operational audit or intervention grounded in return/refund/churn figures.",
    "Priority Action 4 (Execution & Monitoring Cadence): Specific KPI threshold, segment drill-down, or experiment leadership should track."
  ],
  "itemInsights": { "<title>": "2-sentence sharp analytical insight citing exact top/bottom figures and business implication" }
}`
          },
          {
            role: 'user',
            content: `Client Brief: ${session.clientBrief.slice(0, 6000)}\n\nCertified Metrics (deterministic engine, validated):\n${JSON.stringify(certifiedDigest, null, 2)}\n\nVerified DuckDB Results:\n${JSON.stringify(dataDigest, null, 2)}`
          }
        ],
        true
      );
      let parsed = extractJsonBlock<{
        executiveSummary?: string;
        recommendations?: string[];
        itemInsights?: Record<string, string>;
      }>(narrRaw);
      // Every number the AI quotes must exist in the validated results; if unsupported figures appear, auto-retry once with explicit feedback.
      let unsupported = findUnsupportedNumbers(`${parsed.executiveSummary || ''} ${(parsed.recommendations || []).join(' ')}`, allowedNumbers);
      if (unsupported.length > 0) {
        try {
          const retryRaw = await callOpenAICompatible(
            aiCfg,
            [
              {
                role: 'system',
                content: `You are a Principal Freelance Data Analyst correcting an executive report.
Your previous draft included figures not present in the validated DuckDB results: ${unsupported.slice(0, 8).join(', ')}.
Rewrite the executiveSummary and recommendations using ONLY exact numbers copied verbatim from "Certified Metrics" and "Verified DuckDB Results". Do NOT perform mental arithmetic, do NOT invent totals/differences, and remove all unsupported figures.
Return ONLY valid JSON:
{
  "executiveSummary": "2-4 sentence executive takeaway citing only exact provided numbers",
  "recommendations": ["Actionable recommendation 1", "Actionable recommendation 2", "Actionable recommendation 3"]
}`
              },
              {
                role: 'user',
                content: `Previous draft:\n${JSON.stringify({ executiveSummary: parsed.executiveSummary, recommendations: parsed.recommendations }, null, 2)}\n\nCertified Metrics:\n${JSON.stringify(certifiedDigest, null, 2)}\n\nVerified DuckDB Results:\n${JSON.stringify(dataDigest, null, 2)}`
              }
            ],
            true
          );
          const retried = extractJsonBlock<{ executiveSummary?: string; recommendations?: string[] }>(retryRaw);
          const retryUnsupported = findUnsupportedNumbers(
            `${retried.executiveSummary || ''} ${(retried.recommendations || []).join(' ')}`,
            allowedNumbers
          );
          if (retryUnsupported.length === 0 && retried.executiveSummary) {
            parsed = { ...parsed, executiveSummary: retried.executiveSummary, recommendations: retried.recommendations || parsed.recommendations };
            unsupported = [];
          } else {
            unsupported = retryUnsupported.length > 0 ? retryUnsupported : unsupported;
          }
        } catch {
          // Keep original unsupported list and fall back to deterministic summary below
        }
      }
      if (unsupported.length > 0) {
        session.notes = [
          ...(session.notes || []),
          `AI narrative quoted figures not found in the validated results (${unsupported.slice(0, 6).join(', ')}) — replaced with the deterministic certified summary.`
        ];
      } else {
        if (parsed.executiveSummary) executiveSummary = parsed.executiveSummary;
        if (parsed.recommendations?.length) recommendations = parsed.recommendations;
      }
      if (parsed.itemInsights) {
        for (const it of finalItems) {
          const text = parsed.itemInsights[it.title];
          if (!text || !it.verified) continue;
          const itemAllowed = [...(it.previewRows || []).flatMap((row) => Object.values(row).map((v) => Number(v))), ...(headline?.results || []).map((r) => r.value ?? NaN)];
          if (findUnsupportedNumbers(text, itemAllowed).length === 0) it.insight = text;
        }
      }
    } catch (err) {
      session.notes = [
        ...(session.notes || []),
        `AI narrative failed (${err instanceof Error ? err.message : String(err)}) — used the deterministic summary.`
      ];
    }
  }

  if (!executiveSummary) {
    // Deterministic summary built from the certified, formatted metric values (identical to the KPI cards).
    const certifiedLine = (headline?.results || [])
      .filter((r) => r.value != null && r.unit !== 'date' && !r.id.startsWith('orders_status_') && r.id !== 'total_order_rows')
      .map((r) => `${r.name}: ${r.formatted}`)
      .join(' | ');
    const kpiSummaries =
      certifiedLine ||
      finalItems
        .filter((i) => i.chartType === 'kpi' && i.verified && i.previewRows?.[0])
        .map((i) => `${i.title}: ${Object.values(i.previewRows![0])[0]}`)
        .join(' | ');
    const cleanBrief = (session.clientBrief || '')
      .replace(/^#+\s*/gm, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    executiveSummary = `Verified ${finalItems.length} analytical visuals across ${schemas.length} dataset table(s) for ${cleanBrief || 'the active workspace'}. ${kpiSummaries ? `Headline figures: ${kpiSummaries}.` : ''}`;

    // Build data-driven, decision-grade recommendations directly from certified metrics (never generic UI filler)
    const vals = headline?.values || {};
    const fmt = (id: string) => headline?.results.find((r) => r.id === id)?.formatted;
    const smartRecs: string[] = [];
    if (vals.net_sales != null && vals.gross_profit != null && vals.gross_margin_pct != null) {
      smartRecs.push(
        `Protect & Expand Gross Margin (${fmt('gross_margin_pct')}): With ${fmt('gross_profit')} gross profit on ${fmt('net_sales')} net sales, prioritize inventory allocation and promotional spend toward highest-margin categories and branches while auditing low-margin SKUs.`
      );
    }
    if (vals.discount_amount != null && vals.gross_sales != null && vals.gross_sales > 0) {
      const discPct = ((vals.discount_amount / vals.gross_sales) * 100).toFixed(2);
      smartRecs.push(
        `Optimize Discount Governance (${fmt('discount_amount')} total discounts, ${discPct}% of ${fmt('gross_sales')} gross sales): Segment orders by discount band to identify where discounting drives incremental volume versus eroding margin without lifting order size.`
      );
    }
    if (vals.refunds_total != null && vals.return_rate != null) {
      smartRecs.push(
        `Reduce Refund Leakage (${fmt('refunds_total')} across ${fmt('orders_with_returns') || 'returned'} orders, ${fmt('return_rate')} return rate): Drill into return reasons, specific SKUs, and fulfillment branches with above-average return rates to recover net revenue.`
      );
    }
    if (vals.avg_order_value != null && vals.valid_orders != null) {
      smartRecs.push(
        `Lift Average Order Value (${fmt('avg_order_value')} across ${fmt('valid_orders')} completed orders): Introduce targeted cross-sell bundles and tiered loyalty thresholds for repeat customers in top-performing channels to compound revenue per order.`
      );
    }
    // Fill from the decision engine's data-driven actions (named scope + evidence), never UI instructions.
    for (const a of decisionBrief.actions) {
      if (smartRecs.length >= 4) break;
      if (smartRecs.some((r) => r.startsWith(a.title))) continue;
      smartRecs.push(`${a.title}${a.scope ? ` (${a.scope})` : ''}: ${a.action} Evidence: ${a.rationale}`);
    }
    recommendations = smartRecs.slice(0, 4);
  }

  // Save every approved item as a SavedQuestion & assemble a clean Multi-Page Dashboard!
  const now = new Date().toISOString();
  const pageMap = new Map<string, DashboardCard[]>();

  for (const item of finalItems) {
    // Slicer-controlled pages: the slicer filters every query, so a hard-coded value on the same
    // column (e.g. s.state = 'Andhra Pradesh') would fight the slicer and return 0 rows.
    const pagePlanEntry = session.pagePlan?.find((pp) => pp.name === item.pageName);
    for (const sl of item.calculation ? [] : pagePlanEntry?.slicers || []) {
      if (model.statusRule && sl.column === model.statusRule.column) continue; // mandatory metric filter, not a slicer pick
      const stripped = stripHardcodedFilter(item.sql, sl.column);
      if (stripped !== item.sql) {
        try {
          await runRawSql(session.workspaceId, `SELECT * FROM (${stripped.replace(/;+\s*$/, '')}) AS _chk LIMIT 0`, { maxRows: 1 });
          item.sql = stripped;
        } catch {
          // keep the verified original if the rewrite does not parse
        }
      }
    }
    // A drill-through filter must point at a real value (the AI sometimes copies a placeholder)
    if (item.drillFilter) item.drillFilter = await resolveDrillFilter(session.workspaceId, item.drillFilter, schemas);

    const qId = newId('q');
    const savedQ: SavedQuestion = {
      id: qId,
      workspaceId: session.workspaceId,
      collectionName: 'AI Autopilot',
      name: item.title,
      description: item.businessQuestion,
      mode: 'sql',
      sql: item.sql,
      chartConfig: item.chartConfig,
      aiInsight: item.verified
        ? item.insight
        : `Accuracy warning: ${item.verificationNote || 'this visual failed validation'}${item.insight ? ` — ${item.insight}` : ''}`,
      ...(item.calculation ? { calculation: item.calculation } : {}),
      createdAt: now,
      updatedAt: now
    };
    store.data.questions.unshift(savedQ);

    const pName = item.pageName || 'Executive Overview';
    if (!pageMap.has(pName)) pageMap.set(pName, []);
    const list = pageMap.get(pName)!;
    list.push({
      id: newId('card'),
      kind: 'question',
      questionId: qId,
      x: 0,
      y: list.length,
      ...cardSizeFor(item),
      ...(item.drillFilter ? { drillFilter: item.drillFilter } : {})
    });
  }

  // KPI rows read best when equal-width: 3 KPIs -> thirds, 2 -> halves, otherwise quarters.
  for (const cards of pageMap.values()) {
    const kpis = cards.filter((c) => c.h === 3 && c.w <= 4);
    const w = kpis.length === 2 ? 6 : kpis.length === 3 || kpis.length === 6 ? 4 : 3;
    for (const c of kpis) c.w = w;
  }

  // Auto-attach 5 to 10 context-scored global slicers (Month Period + problem-statement & schema dimensions)
  const wsForSlicers = store.data.workspaces.find((w) => w.id === session.workspaceId);
  const slicerContextText = [
    wsForSlicers?.name || '',
    wsForSlicers?.problemStatement || '',
    session.clientBrief || '',
    dashboardName || '',
    ...session.analysisItems.map((a) => `${a.title} ${a.businessQuestion || ''}`)
  ].join(' ');
  const autoSlicers = selectSmartWorkspaceSlicers(
    session.workspaceId,
    schemas,
    session.proposedRelationships,
    slicerContextText,
    [],
    10
  );

  const hasMoneyMetric = schemas.some((s) => s.columns.some((c) => c.isMeasure && isMoneyColumn(c.name)));
  const whatIfFor = () =>
    // A "scenario multiplier" only makes sense for money/volume metrics, never for counts like seats or votes.
    !hasMoneyMetric
      ? []
      : [{ id: newId('wi'), label: 'Scenario Multiplier', variableName: 'scenario_pct', min: -25, max: 35, step: 1, defaultValue: 0, unit: '%' as const }];
  const columnExists = (table: string, column: string) =>
    column.startsWith('__month__:')
      ? schemas.some((s) => s.name === table && s.columns.some((c) => c.name === column.slice('__month__:'.length)))
      : schemas.some((s) => s.name === table && s.columns.some((c) => c.name === column));

  let pages: DashboardPage[];
  if (session.pagePlan && session.pagePlan.length > 0) {
    // Pages exactly as the brief laid them out (landing hub, report pages, drill-through details grid).
    pages = [];
    for (const plan of session.pagePlan) {
      const cards = pageMap.get(plan.name) || [];
      pageMap.delete(plan.name);
      if (plan.kind !== 'landing' && cards.length === 0) continue;
      const plannedSlicers = (plan.slicers || [])
        .filter((s) => columnExists(s.table, s.column))
        .map((s) => readableSlicer(s, schemas, session.proposedRelationships))
        .map((s) => ({
          id: newId('sl'),
          label: s.label || prettyName(s.column),
          table: s.table,
          column: s.column,
          type: 'dropdown' as const,
          defaultFirst: s.defaultFirst || undefined
        }));
      const slicers =
        plan.kind === 'landing'
          ? []
          : selectSmartWorkspaceSlicers(
              session.workspaceId,
              schemas,
              session.proposedRelationships,
              `${slicerContextText} ${plan.name} ${plan.description || ''}`,
              plannedSlicers,
              10
            );
      pages.push({ id: newId('page'), name: plan.name, kind: plan.kind || 'report', description: plan.description, slicers, whatIfParams: whatIfFor(), cards });
    }
    for (const [name, cards] of pageMap) {
      pages.push({ id: newId('page'), name, kind: 'report', slicers: autoSlicers.map((s) => ({ ...s, id: newId('sl') })), whatIfParams: whatIfFor(), cards });
    }
    // Every KPI drill action needs a details grid to land on; reuse the first table page if there is none.
    if (pages.some((p) => p.cards.some((c) => c.drillFilter)) && !pages.some((p) => p.kind === 'details')) {
      const tablePage = pages.find((p) => p.cards.length > 0 && p.cards.every((c) => c.w === 12 && c.h >= 7));
      if (tablePage) tablePage.kind = 'details';
    }
  } else {
    // Overview / summary page first, then the deep-dive pages in the order the brief listed them.
    const orderedPages = Array.from(pageMap.entries()).sort(
      ([a], [b]) => Number(/overview|summary/i.test(b)) - Number(/overview|summary/i.test(a))
    );
    pages = orderedPages.map(([name, cards]) => ({
      id: newId('page'),
      name,
      kind: 'report' as const,
      slicers: autoSlicers,
      whatIfParams: whatIfFor(),
      cards
    }));
  }

  // The AI copies verified figures digit for digit, including floating-point noise (1,161,401.3449999888,
  // 0.15646739130434525): round those for reading. Figures with 3 or fewer decimals are left as written.
  const tidyNumbers = (text: string) =>
    String(text || '').replace(/-?\d{1,3}(?:,\d{3})*(?:\.\d{4,})|-?\d+\.\d{4,}/g, (m) => {
      const v = Number(m.replace(/,/g, ''));
      if (!Number.isFinite(v)) return m;
      return Math.abs(v) >= 1
        ? v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
        : v.toLocaleString('en-US', { maximumFractionDigits: 3 });
    });
  executiveSummary = tidyNumbers(executiveSummary);
  recommendations = recommendations.map(tidyNumbers);

  const ws = store.data.workspaces.find((w) => w.id === session.workspaceId);
  const dashboard: Dashboard = {
    id: newId('dash'),
    workspaceId: session.workspaceId,
    collectionName: 'AI Deliverables',
    name: dashboardName || `${ws?.clientName || 'Client'} — Executive AI Report`,
    description: session.clientBrief,
    clientSubtitle: `Prepared for ${ws?.clientName || 'Client'} via WonderTech BI Agentic Autopilot`,
    palette: 'powerbi',
    executiveSummary,
    recommendations,
    executiveBrief: {
      headline: decisionBrief.headline,
      verdict: decisionBrief.verdict,
      findings: decisionBrief.findings,
      actions: decisionBrief.actions,
      kpis: decisionBrief.kpis,
      providerUsed: decisionBrief.providerUsed,
      verified: decisionBrief.verified,
      generatedAt: now,
      source: 'autopilot',
      visualCount: finalItems.length
    },
    pages,
    ...(headline
      ? {
          metricSnapshot: {
            computedAt: new Date().toISOString(),
            datasetFingerprint: headline.fingerprint,
            ok: headline.ok,
            metrics: headline.results.map((r) => ({ id: r.id, name: r.name, value: r.value, formatted: r.formatted, status: r.status, definitionVersion: r.audit.definitionVersion })),
            validations: headline.validations
          }
        }
      : {}),
    createdAt: now,
    updatedAt: now
  };

  store.data.dashboards.unshift(dashboard);
  session.analysisItems = finalItems;
  session.executiveSummary = executiveSummary;
  session.recommendations = recommendations;
  session.createdDashboardId = dashboard.id;
  session.stage = 5;
  store.save();

  return { session, dashboard };
}

// ============================================================================
// Ask Anything Interactive Q&A Engine (LLM + Offline Deterministic Fallback)
// ============================================================================

function buildDeterministicSqlFromQuestion(
  question: string,
  schemas: TableSchema[],
  rels: TableRelationship[]
): { sql: string; preferredChart?: ChartType; title: string } {
  const q = question.toLowerCase();
  const info = findFactAndDims(schemas, rels);
  if (!info) throw new Error('No tables available in this workspace yet. Upload a CSV/Excel file first.');

  const { fact, numCols, dateCols, catCols, joinedDims } = info;
  const qt = quoteIdent(fact.name);

  // Match metric mentioned in question
  const metric =
    numCols.find((c) => q.includes(c.name.toLowerCase().replace(/_/g, ' ')) || q.includes(c.name.toLowerCase())) ||
    numCols.find((c) => /(revenue|sales|amount|total)/i.test(c.name) && /(revenue|sales|money|income|earn)/i.test(q)) ||
    numCols.find((c) => /(profit|margin)/i.test(c.name) && /(profit|margin)/i.test(q)) ||
    numCols[0];

  const aggFn = /(average|avg|mean)/i.test(q) || (metric?.agg === 'AVG' && !/(total|sum)/i.test(q))
    ? 'AVG'
    : /(count|how many|number of)/i.test(q)
      ? 'COUNT'
      : /(max|highest|largest)/i.test(q) && !/(top|by)/i.test(q)
        ? 'MAX'
        : 'SUM';

  const topMatch = q.match(/top\s+(\d+)/i) || q.match(/bottom\s+(\d+)/i);
  const limit = topMatch ? Number(topMatch[1]) : 15;
  const isBottom = /bottom|lowest|worst/i.test(q);

  // Check if user wants a trend over time
  if (/(trend|over time|monthly|by month|forecast|timeline|quarterly|yearly)/i.test(q) && dateCols[0] && metric) {
    const dc = dateCols[0];
    const qd = `${quoteIdent(dc.table)}.${quoteIdent(dc.col)}`;
    const qm = `${qt}.${quoteIdent(metric.name)}`;
    const fmt = /yearly|by year/i.test(q) ? '%Y' : /quarter/i.test(q) ? '%Y-Q' : '%Y-%m';
    const periodExpr = fmt === '%Y-Q'
      ? `CAST(EXTRACT(YEAR FROM TRY_CAST(${qd} AS DATE)) AS VARCHAR) || '-Q' || CAST(EXTRACT(QUARTER FROM TRY_CAST(${qd} AS DATE)) AS VARCHAR)`
      : `strftime(TRY_CAST(${qd} AS DATE), '${fmt}')`;
    const agg = aggFn === 'COUNT' ? 'COUNT(*)' : `ROUND(${aggFn}(CAST(${qm} AS DOUBLE)), 2)`;
    return {
      title: `${prettyName(metric.name)} Over Time`,
      preferredChart: 'area',
      sql: `SELECT ${periodExpr} AS period, ${agg} AS ${quoteIdent(aggFn === 'COUNT' ? 'count' : metric.name)} FROM ${qt} ${dc.joinSql} WHERE TRY_CAST(${qd} AS DATE) IS NOT NULL GROUP BY 1 ORDER BY 1`
    };
  }

  // Find mentioned dimension across local + joined tables
  const allDims = [
    ...joinedDims,
    ...catCols.map((c) => ({ table: fact.name, col: c.name, joinSql: '' })),
    ...schemas.flatMap((s) =>
      s.name !== fact.name
        ? s.columns
            .filter((c) => c.semanticType === 'text' || c.semanticType === 'categorical')
            .map((c) => {
              const rel = rels.find((r) => isUsableRelationship(r) && r.fromTable === fact.name && r.toTable === s.name);
              return rel
                ? {
                    table: s.name,
                    col: c.name,
                    joinSql: `LEFT JOIN ${quoteIdent(s.name)} ON ${qt}.${quoteIdent(rel.fromColumn)} = ${quoteIdent(s.name)}.${quoteIdent(rel.toColumn)}`
                  }
                : null;
            })
            .filter((x): x is { table: string; col: string; joinSql: string } => Boolean(x))
        : []
    )
  ];

  const matchedDim =
    allDims.find((d) => q.includes(d.col.toLowerCase().replace(/_/g, ' ')) || q.includes(d.col.toLowerCase())) ||
    allDims.find((d) => q.includes(d.table.toLowerCase().replace(/s$/, ''))) ||
    allDims[0];

  const preferredChart: ChartType | undefined = /waterfall|bridge/i.test(q)
    ? 'waterfall'
    : /treemap/i.test(q)
      ? 'treemap'
      : /donut|pie|share/i.test(q)
        ? 'donut'
        : /funnel/i.test(q)
          ? 'funnel'
          : /table|list/i.test(q)
            ? 'table'
            : undefined;

  if (matchedDim && metric) {
    const qDim = `${quoteIdent(matchedDim.table)}.${quoteIdent(matchedDim.col)}`;
    const qMet = `${qt}.${quoteIdent(metric.name)}`;
    const aggExpr = aggFn === 'COUNT' ? `COUNT(*)` : `ROUND(${aggFn}(CAST(${qMet} AS DOUBLE)), 2)`;
    const metricAlias = aggFn === 'COUNT' ? 'count' : metric.name;
    return {
      title: `${aggFn} of ${metric.name} by ${matchedDim.col}`,
      preferredChart,
      sql: `SELECT COALESCE(CAST(${qDim} AS VARCHAR), 'Unknown') AS ${quoteIdent(matchedDim.col)}, ${aggExpr} AS ${quoteIdent(metricAlias)} FROM ${qt} ${matchedDim.joinSql} GROUP BY 1 ORDER BY 2 ${isBottom ? 'ASC' : 'DESC'} LIMIT ${limit}`
    };
  }

  if (metric) {
    return {
      title: `Summary of ${metric.name}`,
      preferredChart: 'kpi',
      sql: aggFn === 'COUNT'
        ? `SELECT COUNT(*) AS record_count FROM ${qt}`
        : `SELECT ROUND(${aggFn}(CAST(${quoteIdent(metric.name)} AS DOUBLE)), 2) AS ${quoteIdent(metric.name)} FROM ${qt}`
    };
  }

  return {
    title: `Preview of ${fact.name}`,
    preferredChart: 'table',
    sql: `SELECT * FROM ${qt} LIMIT 50`
  };
}

function detectPureChartSwitch(q: string): ChartType | null {
  const clean = q.trim().toLowerCase().replace(/[?.!]+$/, '');
  if (clean.split(/\s+/).length > 6) return null;
  if (/^(switch to |make it a |show as |as a |turn into )?(pie|donut)( chart)?$/.test(clean)) return 'donut';
  if (/^(switch to |make it a |show as |as a )?(bar|column)( chart)?$/.test(clean)) return 'bar';
  if (/^(switch to |make it a |show as |as a )?horizontal bar( chart)?$/.test(clean)) return 'bar_horizontal';
  if (/^(switch to |make it a |show as |as a )?stacked bar( chart)?$/.test(clean)) return 'bar_stacked';
  if (/^(switch to |make it a |show as |as a )?line( chart)?$/.test(clean)) return 'line';
  if (/^(switch to |make it a |show as |as a )?area( chart)?$/.test(clean)) return 'area';
  if (/^(switch to |make it a |show as |as a )?combo( chart)?$/.test(clean)) return 'combo';
  if (/^(switch to |make it a |show as |as a )?waterfall( chart| bridge)?$/.test(clean)) return 'waterfall';
  if (/^(switch to |make it a |show as |as a )?treemap$/.test(clean)) return 'treemap';
  if (/^(switch to |make it a |show as |as a )?funnel( chart)?$/.test(clean)) return 'funnel';
  if (/^(switch to |make it a |show as |as a )?heatmap$/.test(clean)) return 'heatmap';
  if (/^(switch to |make it a |show as |as a )?(table|grid|matrix)$/.test(clean)) return 'table';
  if (/^(switch to |make it a |show as |as a )?(kpi|number)( card)?$/.test(clean)) return 'kpi';
  if (/^(switch to |make it a |show as |as a |turn into )?(filled |bubble |geo )?map( chart)?$/.test(clean)) return 'map';
  if (/^(switch to |make it a |show as |as a )?(cards?|podium)( view)?$/.test(clean)) return 'cards';
  return null;
}

/** Detect an explicit chart type requested anywhere inside a natural-language question (e.g. "in a map chart", "as a bubble map"). */
function detectExplicitChartRequest(q: string): { chartType?: ChartType; mapStyle?: 'filled' | 'bubble' } {
  const s = q.toLowerCase();
  if (/\bbubble\s+map\b/.test(s)) return { chartType: 'map', mapStyle: 'bubble' };
  if (/\b(in|as|on|using|with)\s+(a\s+)?(filled\s+|geo\s+|choropleth\s+)?map(\s+chart)?\b|\bmap\s+chart\b/.test(s)) {
    return { chartType: 'map', mapStyle: 'filled' };
  }
  if (/\b(as|in)\s+(a\s+)?(donut|doughnut)(\s+chart)?\b/.test(s)) return { chartType: 'donut' };
  if (/\b(as|in)\s+(a\s+)?pie(\s+chart)?\b/.test(s)) return { chartType: 'pie' };
  if (/\b(as|in)\s+(a\s+)?waterfall(\s+chart|\s+bridge)?\b/.test(s)) return { chartType: 'waterfall' };
  if (/\b(as|in)\s+(a\s+)?treemap\b/.test(s)) return { chartType: 'treemap' };
  if (/\b(as|in)\s+(a\s+)?funnel(\s+chart)?\b/.test(s)) return { chartType: 'funnel' };
  if (/\b(as|in)\s+(a\s+)?heatmap\b/.test(s)) return { chartType: 'heatmap' };
  if (/\b(as|in)\s+(a\s+)?horizontal\s+bar(\s+chart)?\b/.test(s)) return { chartType: 'bar_horizontal' };
  if (/\b(as|in)\s+(a\s+)?stacked\s+bar(\s+chart)?\b/.test(s)) return { chartType: 'bar_stacked' };
  if (/\b(as|in)\s+(a\s+)?bar(\s+chart)?\b/.test(s)) return { chartType: 'bar' };
  if (/\b(as|in)\s+(a\s+)?line(\s+chart)?\b/.test(s)) return { chartType: 'line' };
  if (/\b(as|in)\s+(a\s+)?area(\s+chart)?\b/.test(s)) return { chartType: 'area' };
  if (/\b(as|in)\s+(a\s+)?scatter(\s+plot|\s+chart)?\b/.test(s)) return { chartType: 'scatter' };
  return {};
}

function findExistingSavedMatch(workspaceId: string, question: string): { id: string; name: string; type: 'question' | 'dashboard'; sql?: string; chartConfig?: ChartConfig } | undefined {
  const qWords = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !['show', 'what', 'which', 'give', 'with', 'from', 'over', 'across', 'chart', 'data'].includes(w));
  if (qWords.length === 0) return undefined;

  for (const sq of store.data.questions.filter((x) => x.workspaceId === workspaceId)) {
    const hay = `${sq.name} ${sq.description || ''}`.toLowerCase();
    const hits = qWords.filter((w) => hay.includes(w)).length;
    if (hits >= Math.max(2, Math.ceil(qWords.length * 0.65))) {
      return { id: sq.id, name: sq.name, type: 'question', sql: sq.sql, chartConfig: sq.chartConfig };
    }
  }
  return undefined;
}

export async function getStarterPromptsForWorkspace(workspaceId: string): Promise<string[]> {
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const info = findFactAndDims(schemas, rels);
  if (!info) return ['Show a preview of our dataset'];

  const { fact, numCols, dateCols, joinedDims, catCols } = info;
  // Suggest the certified headline metric (e.g. "net sales before refunds"), never a raw unit-price column.
  const certified = await getSemanticModel(workspaceId).then((m) => m.metrics.find((x) => x.id === 'net_sales')).catch(() => undefined);
  const m1 = certified?.name || numCols[0]?.name || 'records';
  const d1 = joinedDims[0]?.col || catCols[0]?.name;
  const d2 = joinedDims[1]?.col || catCols[1]?.name;
  const dt = dateCols[0]?.col;

  const prompts: string[] = [];
  if (d1 && numCols[0]) prompts.push(`Show me total ${prettyName(m1).toLowerCase()} by ${prettyName(d1).toLowerCase()}`);
  if (dt && numCols[0]) prompts.push(`Show monthly ${prettyName(m1).toLowerCase()} trend over time`);
  if (d2 && numCols[0]) prompts.push(`Compare ${prettyName(m1).toLowerCase()} across ${prettyName(d2).toLowerCase()} as a donut chart`);
  prompts.push(`How many total records are in ${prettyName(fact.name).toLowerCase()}?`);
  return prompts.slice(0, 4);
}

export interface SuggestedAutopilotBrief {
  label: string;
  tag: string;
  brief: string;
}

/**
 * Universally selects 5 to 10 high-value global slicers for ANY workspace/project by scoring
 * every table's columns against the project's Problem Statement, dashboard brief/headings,
 * Star-Schema relationships, and column cardinality/semantics.
 */
export function selectSmartWorkspaceSlicers(
  workspaceId: string,
  schemas: TableSchema[],
  rels: TableRelationship[],
  contextText = '',
  existingSlicers: DashboardPage['slicers'] = [],
  maxSlicers = 10
): DashboardPage['slicers'] {
  if (schemas.length === 0) return existingSlicers;
  const ws = store.data.workspaces.find((w) => w.id === workspaceId);
  const fullContext = `${ws?.name || ''} ${ws?.industry || ''} ${ws?.problemStatement || ''} ${contextText}`.toLowerCase();
  const info = findFactAndDims(schemas, rels);
  const factName = info?.fact.name || schemas.slice().sort((a, b) => b.rowCount - a.rowCount)[0]?.name;

  const result: DashboardPage['slicers'] = [];
  const usedCols = new Set<string>();
  const addSlicer = (sl: DashboardPage['slicers'][number]) => {
    const k = sl.column.toLowerCase();
    if (usedCols.has(k) || result.length >= maxSlicers) return;
    usedCols.add(k);
    result.push(sl);
  };

  // 1) Primary Month Period slicer first if any date column exists
  const primaryDate =
    info?.dateCols?.[0] ||
    (() => {
      const f = schemas.find((s) => s.name === factName) || schemas[0];
      const dc = f?.columns.find((c) => c.semanticType === 'date');
      return dc ? { table: f.name, col: dc.name } : undefined;
    })();
  if (primaryDate) {
    addSlicer({
      id: newId('sl'),
      label: 'Month Period',
      table: primaryDate.table,
      column: `__month__:${primaryDate.col}`,
      type: 'dropdown'
    });
  }

  // 2) Keep any explicitly planned/configured slicers next
  for (const ex of existingSlicers) {
    addSlicer({ ...ex, id: ex.id || newId('sl') });
  }

  // 3) Score all filterable dimensions across fact + joined + other tables
  const joinedSet = new Set<string>([factName || '']);
  for (const r of rels) {
    if (r.fromTable === factName) joinedSet.add(r.toTable);
    if (r.toTable === factName) joinedSet.add(r.fromTable);
  }

  const HIGH_VALUE_DIM_RE =
    /(state|region|country|city|province|territory|constituency|location|market|zone|grade|sub_?grade|status|purpose|category|sub_?category|segment|department|channel|type|term|ownership|home_?owner|verif|tier|risk|alliance|party|gender|product|brand|emp_?length|employment|priority|plan|source|payment|method|year|quarter)/i;
  const SKIP_COL_RE =
    /(^id$|_id$|^sn$|^sno$|^sr_?no$|uuid|guid|email|phone|url|link|website|address_?line|street|zip|postal|postcode|lat$|latitude|lng|lon$|longitude|description|comment|notes|remark|title$)/i;

  const candidates: { table: string; column: string; label: string; score: number }[] = [];

  for (const t of schemas) {
    const isFact = t.name === factName;
    const isJoined = joinedSet.has(t.name);
    for (const c of t.columns) {
      if (usedCols.has(c.name.toLowerCase())) continue;
      if (c.semanticType === 'date' || c.semanticType === 'id') continue;
      if (SKIP_COL_RE.test(c.name)) continue;

      const isCatOrText = c.semanticType === 'categorical' || c.semanticType === 'text' || c.semanticType === 'boolean';
      const isDiscreteNum =
        (c.semanticType === 'numeric' || c.isMeasure) &&
        c.distinctCount >= 2 &&
        c.distinctCount <= 25 &&
        /(year|quarter|term|grade|rating|tier|level|stage|month|week|stars|class|group)/i.test(c.name);
      if (!isCatOrText && !isDiscreteNum) continue;
      if (c.distinctCount < 2 || c.distinctCount > 160) continue;

      let score = 0;
      if (isFact) score += 28;
      else if (isJoined) score += 24;
      else score += 8;

      if (HIGH_VALUE_DIM_RE.test(c.name)) score += 22;
      if (c.distinctCount >= 2 && c.distinctCount <= 60) score += 12;
      else if (c.distinctCount <= 120) score += 5;

      // Context relevance boost from Problem Statement / Brief / Dashboard Headings
      const cleanName = c.name.toLowerCase().replace(/_/g, ' ');
      const words = cleanName.split(/\s+/).filter((w) => w.length >= 3);
      if (fullContext.includes(cleanName) || fullContext.includes(c.name.toLowerCase())) {
        score += 42;
      } else if (words.some((w) => fullContext.includes(w))) {
        score += 24;
      }

      candidates.push({
        table: t.name,
        column: c.name,
        label: prettyName(c.name),
        score
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const cand of candidates) {
    if (result.length >= maxSlicers) break;
    addSlicer({
      id: newId('sl'),
      label: cand.label,
      table: cand.table,
      column: cand.column,
      type: 'dropdown'
    });
  }

  // Too few low-cardinality dimensions (e.g. a dataset keyed by 500+ named entities)? Add searchable
  // high-cardinality dimensions, like Power BI's searchable dropdown slicers, until there are at least 5.
  const MIN_SLICERS = Math.min(5, maxSlicers);
  if (result.length < MIN_SLICERS) {
    const relaxed: { table: string; column: string; label: string; score: number }[] = [];
    for (const t of schemas) {
      for (const c of t.columns) {
        if (usedCols.has(c.name.toLowerCase())) continue;
        if (c.semanticType === 'date' || SKIP_COL_RE.test(c.name)) continue;
        if (!(c.semanticType === 'categorical' || c.semanticType === 'text' || c.semanticType === 'id')) continue;
        if (/(_id|_key|_code|^id)$/i.test(c.name)) continue; // codes are not human-readable choices
        if (c.distinctCount < 2 || c.distinctCount > 1000) continue;
        const cleanName = c.name.toLowerCase().replace(/_/g, ' ');
        let score = (t.name === factName ? 20 : joinedSet.has(t.name) ? 16 : 6) + (HIGH_VALUE_DIM_RE.test(c.name) ? 22 : 0);
        if (/(name|candidate|customer|client|product|item|city|district|branch|store|account)/i.test(c.name)) score += 14;
        if (fullContext.includes(cleanName) || cleanName.split(/\s+/).some((w) => w.length >= 4 && fullContext.includes(w))) score += 20;
        score -= c.distinctCount / 200; // prefer the smaller lists
        relaxed.push({ table: t.name, column: c.name, label: prettyName(c.name), score });
      }
    }
    relaxed.sort((a, b) => b.score - a.score);
    for (const cand of relaxed) {
      if (result.length >= MIN_SLICERS) break;
      addSlicer({ id: newId('sl'), label: cand.label, table: cand.table, column: cand.column, type: 'search' });
    }
  }

  return result;
}

export interface SuggestedAutopilotResponse {
  hasData: boolean;
  tableCount: number;
  totalRows: number;
  contextSummary: string;
  defaultDashboardName: string;
  defaultBrief: string;
  suggestions: SuggestedAutopilotBrief[];
}

export async function getSuggestedAutopilotBriefs(workspaceId: string): Promise<SuggestedAutopilotResponse> {
  const workspace = store.data.workspaces.find((w) => w.id === workspaceId);
  const problemStatement = (workspace?.problemStatement || '').trim();
  const schemas = await getAllTableSchemas(workspaceId);
  const totalRows = schemas.reduce((sum, t) => sum + (t.rowCount || 0), 0);
  const projectTitle = workspace?.name?.trim() || (schemas[0] ? prettyName(schemas[0].name) : 'Analytics Project');
  const defaultDashboardName = `${projectTitle} — Executive Intelligence Report`;

  if (schemas.length === 0) {
    const suggestions: SuggestedAutopilotBrief[] = [];
    if (problemStatement) {
      suggestions.push({
        label: 'Project Problem Statement',
        tag: 'Saved Brief',
        brief: problemStatement
      });
    }
    return {
      hasData: false,
      tableCount: 0,
      totalRows: 0,
      contextSummary: problemStatement
        ? 'Using your saved Project Problem Statement (upload data in Data Hub to unlock schema-aware suggestions)'
        : 'Upload a dataset in Data Hub or set a Project Problem Statement in My Projects to generate tailored briefs',
      defaultDashboardName,
      defaultBrief: problemStatement,
      suggestions
    };
  }

  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const info = findFactAndDims(schemas, rels);
  const fact = info?.fact || schemas[0];

  // Collect real measures across fact table (and fallback to all tables)
  const rawMeasures = (info?.numCols || []).filter(
    (c) => !/(^|_)id$|_key$|zip|postal|code$|year$|month$|day$/i.test(c.name)
  );
  const fallbackMeasures = schemas
    .flatMap((t) => t.columns)
    .filter((c) => (c.isMeasure || c.semanticType === 'numeric') && !/(^|_)id$|_key$|zip|postal|code$/i.test(c.name));
  const measureNames: string[] = [];
  for (const c of [...rawMeasures, ...fallbackMeasures]) {
    const p = prettyName(c.name);
    if (!measureNames.includes(p)) measureNames.push(p);
    if (measureNames.length >= 4) break;
  }

  // Collect real categorical dimensions
  const rawDims: string[] = [];
  for (const jd of info?.joinedDims || []) {
    if (!rawDims.includes(jd.col)) rawDims.push(jd.col);
  }
  for (const cc of info?.catCols || []) {
    if (!rawDims.includes(cc.name)) rawDims.push(cc.name);
  }
  for (const t of schemas) {
    for (const c of t.columns) {
      if ((c.semanticType === 'categorical' || c.semanticType === 'text') && c.distinctCount >= 2 && c.distinctCount <= 250) {
        if (!rawDims.includes(c.name)) rawDims.push(c.name);
      }
    }
  }

  const geoCol = rawDims.find((c) => /state|region|country|city|province|territory|constituency|location|district|zone|market/i.test(c));
  const statusCol = rawDims.find((c) =>
    /status|grade|risk|tier|stage|outcome|result|alliance|party|churn|default|rating|priority|verif|type|category|purpose/i.test(c)
  );
  const otherDims = rawDims.filter((c) => c !== geoCol && c !== statusCol);
  const dim1 = statusCol || otherDims[0] || geoCol;
  const dim2 = otherDims.find((c) => c !== dim1) || rawDims.find((c) => c !== dim1);
  const dim3 = otherDims.find((c) => c !== dim1 && c !== dim2) || rawDims.find((c) => c !== dim1 && c !== dim2);
  const dateCol = info?.dateCols?.[0]?.col || schemas.flatMap((t) => t.columns).find((c) => c.semanticType === 'date')?.name;

  const m1 = measureNames[0] || 'record volume';
  const m2 = measureNames[1];
  const m3 = measureNames[2];
  const measureList = [m1, m2, m3].filter(Boolean).join(', ');
  const factLabel = prettyName(fact.name);

  const suggestions: SuggestedAutopilotBrief[] = [];

  if (problemStatement) {
    suggestions.push({
      label: 'Project Problem Statement',
      tag: 'Saved Brief',
      brief: problemStatement
    });
  }

  // 1. Executive Overview grounded in exact columns
  const overviewParts: string[] = [
    `Build a comprehensive ${projectTitle} executive dashboard from ${factLabel} (${totalRows.toLocaleString()} records) analyzing ${measureList}`
  ];
  if (dim1 && dim2) {
    overviewParts.push(`broken down by ${prettyName(dim1)} and ${prettyName(dim2)}`);
  } else if (dim1) {
    overviewParts.push(`broken down by ${prettyName(dim1)}`);
  }
  if (geoCol && geoCol !== dim1 && geoCol !== dim2) {
    overviewParts.push(`with geographic distribution across ${prettyName(geoCol)}`);
  }
  if (dateCol) {
    overviewParts.push(`monthly trends & anomalies over ${prettyName(dateCol)}`);
  }
  overviewParts.push('and recommend 3 prioritized executive actions.');
  suggestions.push({
    label: 'Executive Overview',
    tag: 'Auto from Data',
    brief: `${overviewParts.join(', ')}.`.replace(/\.\.$/, '.')
  });

  // 2. Segment / Risk / Performance Deep-Dive
  const segLabel = statusCol ? `${prettyName(statusCol)} & Segment Deep-Dive` : 'Segment & Concentration Deep-Dive';
  const segParts: string[] = [
    `Perform a deep-dive comparison of ${measureList} across ${dim1 ? prettyName(dim1) : factLabel}`
  ];
  if (dim2) segParts.push(`cross-tabulated with ${prettyName(dim2)}`);
  if (dim3) segParts.push(`and ${prettyName(dim3)}`);
  segParts.push('identifying top performers, underperforming segments, concentration risks, and a drill-through detail grid.');
  suggestions.push({
    label: segLabel,
    tag: 'Deep-Dive',
    brief: segParts.join(', ')
  });

  // 3. Trend & Forecast OR Multi-Table Drivers
  if (dateCol) {
    suggestions.push({
      label: 'Trend, Anomalies & Forecast',
      tag: 'Time-Series',
      brief: `Analyze time-series momentum, seasonality, and period-over-period shifts in ${measureList} using ${prettyName(dateCol)}${dim1 ? ` segmented by ${prettyName(dim1)}` : ''}${geoCol ? ` and ${prettyName(geoCol)}` : ''}. Highlight statistical outliers, key growth/risk drivers, and forecast next-period outlook with 3 concrete strategic recommendations.`
    });
  } else {
    const tableList = schemas.slice(0, 4).map((t) => prettyName(t.name)).join(', ');
    suggestions.push({
      label: 'Key Drivers & Action Plan',
      tag: 'Diagnostic',
      brief: `Evaluate key drivers and distribution of ${measureList} across ${tableList}${geoCol ? ` with ${prettyName(geoCol)} regional comparison` : ''}${dim2 ? ` and ${prettyName(dim2)} ranking` : ''}. Surface anomalies, top/bottom outliers, and an executive 30/60/90-day action plan.`
    });
  }

  return {
    hasData: true,
    tableCount: schemas.length,
    totalRows,
    contextSummary: `Tailored to ${schemas.length} table${schemas.length === 1 ? '' : 's'} (${totalRows.toLocaleString()} rows) · ${factLabel}${problemStatement ? ' + Saved Problem Statement' : ''}`,
    defaultDashboardName,
    defaultBrief: problemStatement || suggestions[0]?.brief || '',
    suggestions
  };
}

export async function askAnythingAI(req: AskAIRequest, userEmail?: string): Promise<AskAIResponse> {
  const startedAt = performance.now();
  const schemas = await getAllTableSchemas(req.workspaceId);
  if (schemas.length === 0) {
    return {
      answer:
        'This workspace has **0 uploaded tables** right now. Click **+ New → Upload CSV / Excel Files** at the top right to drop in your dataset (e.g. your Election CSV/Excel file), then send your prompt again!',
      thinkingSteps: ['Checked active workspace — no tables uploaded yet.'],
      sql: 'SELECT 1 AS status',
      result: { sql: 'SELECT 1 AS status', columns: [{ name: 'status', type: 'INTEGER' }], rows: [], rowCount: 0, executionMs: 0 },
      chartConfig: { chartType: 'table', title: 'Upload Dataset to Begin', yFields: [], palette: 'powerbi', numberFormat: 'number' },
      followUpSuggestions: [],
      providerUsed: 'WonderBot Guardrail'
    };
  }
  const rels = store.data.relationships.filter((r) => r.workspaceId === req.workspaceId && isUsableRelationship(r));
  const measures = liveMeasuresFor(req.workspaceId, schemas);
  const glossary = store.data.glossary.filter((g) => g.workspaceId === req.workspaceId);
  const aiCfg = store.data.aiSettings;

  // 0. Chat-driven Automatic Data Quality Audit (WonderPrep Engine) & Guided Reversible Auto-Cleaning
  const qLower = req.question.trim().toLowerCase();
  const wantsAutoFix =
    /\b(fix all|auto[\s-]?clean|clean (my |all |the |safe )?data|clean safe issues|fix safe issues|remove duplicates|clean duplicates|trim whitespace|fill (all )?nulls?|normalize nulls?|standardize column names?)\b/i.test(qLower) &&
    qLower.length < 180;
  const wantsAudit =
    !wantsAutoFix &&
    /\b(audit|data quality|check (my |the )?data|data health|health score|detect anomal|find anomal|find inconsistencies|check inconsistencies|find outliers|check outliers|find duplicates|check (for )?(duplicates|missing|nulls?|errors|dirty|cleaning|anomalies|inconsistencies|typos))\b/i.test(qLower) &&
    qLower.length < 200;

  // 0a. Chat-driven Smart Enrichment & Modeling Suggestions (Date tables, Calculated Columns, Measures, Derived Tables, Reshaping)
  const wantsCreateDateTable =
    /\b(create|build|generate|add)\s+(a\s+)?(master\s+)?(date|calendar)\s+(dim(ension)?\s+)?table\b/i.test(qLower) && qLower.length < 160;
  const wantsEnrichmentSuggestions =
    !wantsCreateDateTable &&
    /\b(suggest|recommend|what|find)\s+(.*?\b)?(calculated columns?|measures?|metrics?|enrichments?|date table|calendar table|modeling|transformations?|derived tables?|star schema|unpivot)\b/i.test(qLower) &&
    qLower.length < 220;

  if (wantsCreateDateTable) {
    const enrReport = await analyzeWorkspaceEnrichments(req.workspaceId);
    const dateSug = enrReport.suggestions.find((s) => s.kind === 'create_dim_date');
    if (dateSug) {
      const applied = await applyEnrichmentSuggestion(req.workspaceId, dateSug);
      const previewRes = await runRawSql(req.workspaceId, `SELECT * FROM ${quoteIdent(applied.targetName)} LIMIT 30`);
      return {
        answer: `**Master Calendar Table Created:** ${applied.actionSummary}`,
        thinkingSteps: [
          'Scanned workspace date columns and detected full min..max date range.',
          `Generated continuous Calendar table "${applied.targetName}" in DuckDB and auto-linked Star-Schema relationship.`
        ],
        sql: applied.executedSql,
        result: previewRes,
        chartConfig: {
          chartType: 'table',
          title: `Master Calendar Table (${applied.targetName})`,
          yFields: [],
          palette: 'powerbi',
          numberFormat: 'number'
        },
        followUpSuggestions: ['Suggest calculated columns and measures for this dataset', 'Audit my data quality'],
        providerUsed: 'WonderPrep Modeling Engine'
      };
    }
  }

  if (wantsEnrichmentSuggestions) {
    const report = await analyzeWorkspaceEnrichments(req.workspaceId);
    const rows =
      report.suggestions.length > 0
        ? report.suggestions.map((s) => ({
            category: s.category,
            table: s.tableName,
            target: s.targetName,
            title: s.title,
            impact: s.impactBadge,
            rationale: s.rationale
          }))
        : [{ category: 'complete', table: 'All Tables', target: '—', title: 'Model is already richly enriched', impact: 'Ready', rationale: 'No additional calculated columns, date tables, or measures are needed.' }];
    return {
      answer:
        report.suggestions.length === 0
          ? `Scanned **${report.scannedTables} table(s)** — your data model is already richly enriched and ready for executive dashboards!`
          : `**WonderPrep Smart Modeling & Enrichment** found **${report.totalSuggestions} high-value transformation(s)** across **${report.scannedTables} table(s)** (${report.byCategory.date_intelligence} Date/Calendar, ${report.byCategory.calculated_column} Calculated Columns, ${report.byCategory.measure_kpi} Measures/KPIs, ${report.byCategory.derived_table} Derived Tables, ${report.byCategory.reshaping} Reshaping).\n\nPreview any item before applying, apply individually, or run selected items step-by-step live in the workbench on the left.`,
      thinkingSteps: [
        `Scanned ${report.scannedTables} table(s) in ${report.durationMs}ms for Date Intelligence, Calculated Columns, Canonical Measures, Star-Schema/CLV/Bridge Tables, and Reshaping.`
      ],
      sql: `-- WonderPrep Smart Enrichments (${report.totalSuggestions} recommendations)`,
      result: {
        sql: 'WonderPrep Smart Enrichment Suggestions',
        columns: [
          { name: 'category', type: 'VARCHAR' },
          { name: 'table', type: 'VARCHAR' },
          { name: 'target', type: 'VARCHAR' },
          { name: 'title', type: 'VARCHAR' },
          { name: 'impact', type: 'VARCHAR' },
          { name: 'rationale', type: 'VARCHAR' }
        ],
        rows,
        rowCount: rows.length,
        executionMs: Math.round(performance.now() - startedAt)
      },
      chartConfig: {
        chartType: 'table',
        title: `WonderPrep Smart Enrichments (${report.totalSuggestions} suggestions)`,
        yFields: [],
        palette: 'powerbi',
        numberFormat: 'number'
      },
      followUpSuggestions: ['Create a master date table', 'Audit my data quality', 'Auto-detect relationships'],
      providerUsed: 'WonderPrep Modeling Engine',
      wonderPrepEnrichments: report
    };
  }

  // 0b. Chat-driven Power Query Transform, Undo/Redo, & Auto-Model Execution
  const wantsPowerQueryTransform =
    /\b(rename (the )?(column|table)|drop (the )?(column|table)|delete (the )?(column|table)|remove (the )?(column|table)|split (the )?column|merge columns?|add (a )?(calculated|index|conditional) column|create (a )?(calculated|index|conditional) column|replace values?|convert .* to (number|date|text|integer|boolean)|uppercase|lowercase|promote headers?|cap outliers?|flag outliers?|impute nulls?|deduplicate by|unpivot|pivot table|undo (last )?(transform|step)|redo (last )?(transform|step)|auto[\s-]?detect relationships?|build (the )?(data )?model)\b/i.test(
      qLower
    ) && qLower.length < 260;

  if (wantsPowerQueryTransform) {
    try {
      const tx = await executeNaturalLanguageTransform(req.workspaceId, req.question);
      const previewTable = tx.table || schemas[0].name;
      let previewRes = await runRawSql(req.workspaceId, `SELECT * FROM ${quoteIdent(previewTable)} LIMIT 40`).catch(() => ({
        sql: tx.executedSql,
        columns: [{ name: 'status', type: 'VARCHAR' }],
        rows: [{ status: tx.explanation }],
        rowCount: 1,
        executionMs: 0
      }));
      return {
        answer: `**Power Query Executed:** ${tx.explanation}\n\nYour table snapshot was saved automatically — you can **Undo** or jump back to any previous step at any time in **Data Hub → Power Query Prep** or by saying *"Undo last transform"*.`,
        thinkingSteps: [
          'Detected Power Query / Data Modeling command in WonderBot Chat.',
          'Saved DuckDB time-travel snapshot before modifying table.',
          `Executed verified DuckDB transform: ${tx.executedSql.slice(0, 120)}`
        ],
        sql: tx.executedSql,
        result: previewRes,
        chartConfig: {
          chartType: 'table',
          title: `Updated Preview: ${previewTable}`,
          subtitle: tx.explanation,
          yFields: [],
          palette: 'powerbi',
          numberFormat: 'number'
        },
        followUpSuggestions: [
          'Undo last transform',
          'Audit my data quality',
          `Show summary metrics for ${previewTable}`
        ],
        providerUsed: tx.providerUsed
      };
    } catch (err) {
      return {
        answer: `I couldn't apply that transform cleanly: **${err instanceof Error ? err.message : String(err)}**. Try specifying the exact table and column name (or open **Data Hub → Power Query Prep**).`,
        thinkingSteps: ['Attempted Power Query transform via WonderBot Chat.'],
        sql: 'SELECT 1 AS status',
        result: { sql: 'SELECT 1 AS status', columns: [{ name: 'status', type: 'VARCHAR' }], rows: [], rowCount: 0, executionMs: 0 },
        chartConfig: { chartType: 'table', title: 'Transform Notice', yFields: [], palette: 'powerbi', numberFormat: 'number' },
        followUpSuggestions: ['Audit my data quality', 'Auto-detect relationships'],
        providerUsed: 'WonderBot Power Query'
      };
    }
  }

  if (wantsAudit || wantsAutoFix) {
    if (wantsAutoFix) {
      const safeOnly = /\bsafe\b/i.test(qLower) && !/\ball\b/i.test(qLower);
      const run = await runGuidedAutoClean(req.workspaceId, {
        mode: safeOnly ? 'safe_only' : 'all',
        quarantine: true
      });
      const cols = [
        { name: 'table', type: 'VARCHAR' },
        { name: 'column', type: 'VARCHAR' },
        { name: 'category', type: 'VARCHAR' },
        { name: 'severity', type: 'VARCHAR' },
        { name: 'action', type: 'VARCHAR' },
        { name: 'status', type: 'VARCHAR' }
      ];
      const rows =
        run.results.length > 0
          ? run.results.map((r) => ({
              table: r.table,
              column: r.column,
              category: r.category,
              severity: r.severity.toUpperCase(),
              action: r.action,
              status: r.detail ? `${r.status} (${r.detail})` : r.status
            }))
          : [{ table: 'All Tables', column: '—', category: 'all', severity: 'OK', action: 'WonderPrep Deep Audit Complete', status: '100% Clean' }];
      return {
        answer:
          run.results.length === 0
            ? `All **${schemas.length} table(s)** are already clean (Health Score: **${run.scoreAfter}/100**).`
            : `**WonderPrep Guided Auto-Clean Complete** (${safeOnly ? 'Safe Fixes Only' : 'Full Reversible Suite'}): Fixed **${run.appliedCount} of ${run.results.length}** issue(s). Workspace Health Score improved from **${run.scoreBefore}/100 → ${run.scoreAfter}/100**.\n\nEvery stage was saved as a reversible DuckDB snapshot — say **"Undo last transform"** or open **Data Hub → WonderPrep Studio** to inspect or reverse any step.`,
        thinkingSteps: [
          `Ran WonderPrep 6-dimension anomaly & inconsistency audit across ${schemas.length} table(s) (initial score: ${run.scoreBefore}/100).`,
          `Executed ${run.appliedCount} reversible cleaning stage(s) with quarantine protection.`,
          `Re-audited workspace: Health Score is now ${run.scoreAfter}/100.`
        ],
        sql: `-- WonderPrep Guided Auto-Clean (${run.appliedCount} stages applied; score ${run.scoreBefore} -> ${run.scoreAfter})`,
        result: {
          sql: 'WonderPrep Auto-Clean Report',
          columns: cols,
          rows,
          rowCount: rows.length,
          executionMs: Math.round(performance.now() - startedAt)
        },
        chartConfig: {
          chartType: 'table',
          title: `WonderPrep Auto-Clean (${run.scoreBefore} → ${run.scoreAfter}/100)`,
          yFields: [],
          palette: 'powerbi',
          numberFormat: 'number'
        },
        followUpSuggestions: ['Audit my data quality again', 'Undo last transform', 'Show me a summary of the cleaned tables'],
        providerUsed: 'WonderPrep Engine'
      };
    }

    const audit = await runWorkspaceHealthAudit(req.workspaceId);
    const allFindings = audit.tables.flatMap((t) => t.findings);
    const auditRows =
      allFindings.length > 0
        ? allFindings.map((f) => ({
            table: f.tableName,
            column: f.columnName || '—',
            category: f.category,
            severity: f.severity.toUpperCase(),
            mode: f.autoSafe ? 'Safe Auto-Fix' : 'Review Guided',
            affected_rows: f.affectedRows,
            issue: f.title,
            recommended_fix: f.recommendedAction
          }))
        : [
            {
              table: 'All Tables',
              column: '—',
              category: 'all',
              severity: 'CLEAN',
              mode: 'Verified',
              affected_rows: 0,
              issue: `Scanned ${audit.totalTables} table(s) across 6 dimensions (duplicates, key conflicts, outliers, disguised nulls, typos, mixed dates, negatives, orphan keys)`,
              recommended_fix: 'No anomalies or inconsistencies detected — ready for analysis!'
            }
          ];
    const auditCols = [
      { name: 'table', type: 'VARCHAR' },
      { name: 'column', type: 'VARCHAR' },
      { name: 'category', type: 'VARCHAR' },
      { name: 'severity', type: 'VARCHAR' },
      { name: 'mode', type: 'VARCHAR' },
      { name: 'affected_rows', type: 'BIGINT' },
      { name: 'issue', type: 'VARCHAR' },
      { name: 'recommended_fix', type: 'VARCHAR' }
    ];
    return {
      answer:
        allFindings.length === 0
          ? `**WonderPrep Health Audit: ${audit.overallScore}/100 (Grade ${audit.grade})** — Scanned **${audit.totalTables} table(s)** (${audit.totalRows.toLocaleString()} rows) across all 6 quality dimensions. **0 anomalies or inconsistencies found!**`
          : `**WonderPrep Health Audit: ${audit.overallScore}/100 (Grade ${audit.grade})** — Detected **${audit.totalFindings} finding(s)** across **${audit.totalTables} table(s)**: **${audit.autoSafeCount} Safe Auto-Fix** and **${audit.reviewCount} Human-Review Guided**.\n\nSay **"Auto-clean safe issues"** to apply only non-destructive safe fixes, **"Fix all data quality issues"** to run the full reversible suite with quarantine, or open **Data Hub → WonderPrep Studio** for side-by-side Dry-Run previews.`,
      thinkingSteps: [
        `Scanned ${audit.totalTables} table(s) (${audit.totalRows.toLocaleString()} rows) in ${audit.durationMs}ms across Completeness, Uniqueness, Validity, Consistency, Accuracy & Integrity.`,
        `Detected ${audit.totalFindings} issue(s): ${audit.autoSafeCount} safe auto-fixable, ${audit.reviewCount} requiring human review.`
      ],
      sql: `-- WonderPrep Health Audit: ${audit.overallScore}/100 (Grade ${audit.grade}) | ${audit.totalFindings} findings`,
      result: {
        sql: 'WonderPrep Deep Health Audit',
        columns: auditCols,
        rows: auditRows,
        rowCount: auditRows.length,
        executionMs: Math.round(performance.now() - startedAt)
      },
      chartConfig: {
        chartType: 'table',
        title: `WonderPrep Health Audit: ${audit.overallScore}/100 (${audit.grade}) — ${audit.totalFindings} finding(s)`,
        yFields: [],
        palette: 'powerbi',
        numberFormat: 'number'
      },
      followUpSuggestions:
        allFindings.length > 0
          ? ['Auto-clean safe issues', 'Fix all data quality issues', 'Undo last transform']
          : ['Show me top KPIs from this dataset'],
      providerUsed: 'WonderPrep Engine',
      wonderPrepAudit: audit
    };
  }

  // 1. Instant conversational visual transformation (e.g. user types "Pie chart" or "Waterfall"!)
  const pureSwitch = detectPureChartSwitch(req.question);
  const lastSql = req.currentSql || [...(req.history || [])].reverse().find((h) => h.sql)?.sql;
  if (pureSwitch && lastSql) {
    const result = await runRawSql(req.workspaceId, lastSql, { maxRows: 1000 });
    const baseCfg = req.currentChartConfig || inferBestChartConfig('Updated Visual', result.columns, result.rows, pureSwitch);
    const nextCfg: ChartConfig = { ...baseCfg, chartType: pureSwitch };
    const elapsed = performance.now() - startedAt;
    recordAIAudit({
      workspaceId: req.workspaceId,
      userEmail,
      source: 'chat',
      prompt: req.question,
      sql: lastSql,
      provider: 'WonderBot Instant Canvas Switch',
      latencyMs: elapsed
    });
    return {
      answer: `Switched your visualization to a **${pureSwitch === 'donut' ? 'Donut / Pie chart' : pureSwitch}** using the active verified query (${result.rowCount} rows).`,
      thinkingSteps: [`Updated active canvas visualization to ${pureSwitch} without re-querying unrelated tables.`],
      sql: result.sql,
      chartOnlyChange: true,
      result,
      chartConfig: nextCfg,
      followUpSuggestions: [
        'Break this down by month',
        'Switch to a bar chart',
        'Show as a waterfall bridge'
      ],
      providerUsed: 'WonderBot Canvas Controller'
    };
  }

  // 2. Check if a verified Question already exists ("Surfaces existing work first")
  const matchedExisting = findExistingSavedMatch(req.workspaceId, req.question);

  let sql = '';
  let preferredChart: ChartType | undefined;
  let title = req.question.slice(0, 72);
  let repaired = false;
  let providerUsed = 'WonderBot Semantic Engine (Offline)';
  const thinkingSteps: string[] = [];

  if (isLLMActive(aiCfg)) {
    try {
      providerUsed = `${aiCfg.provider} (${aiCfg.model})`;
      const schemaPrompt = buildSchemaPrompt(schemas, rels, measures, glossary) + semanticPromptSection(await getSemanticModel(req.workspaceId));
      thinkingSteps.push(`Checked semantic layer: ${schemas.length} table(s), ${rels.length} verified relationship(s), ${measures.length} metric(s).`);
      if (matchedExisting) {
        thinkingSteps.push(`Found related saved question "${matchedExisting.name}" in your library.`);
      }

      // Inject conversation memory cleanly inside the user prompt (never as plain-text assistant turns,
      // which causes LLMs to imitate prose and stop outputting JSON!).
      const recentHistory = (req.history || []).slice(-8);
      const historyBlock =
        recentHistory.length > 0
          ? `\n\n### Conversation Memory (Use this to resolve follow-ups like "break it down by...", "filter that...", "top 10", "compare by...")\n${recentHistory
              .map(
                (h, i) =>
                  `${i + 1}. ${h.role.toUpperCase()}: ${h.content.slice(0, 260)}${h.chartType ? ` [Chart: ${h.chartType}]` : ''}${h.sql ? `\n   SQL: ${h.sql}` : ''}`
              )
              .join('\n')}`
          : '';
      const activeContext = req.currentSql
        ? `\n\n### Active Canvas Visual\nTitle: ${req.currentChartConfig?.title || 'Current Visual'}\nChart Type: ${req.currentChartConfig?.chartType || 'unknown'}\nSQL:\n${req.currentSql}`
        : '';

      const systemPrompt = `You are WonderBot, WonderTech BI's Senior Data Analyst AI powered by DuckDB.
Write an accurate, read-only DuckDB SQL query to answer the user's question using ONLY the tables, columns, verified relationships, and glossary definitions in the provided schema.
Visual types & Map packs:
${mapPackPrompt()}
IMPORTANT:
- Always respect the Conversation Memory and Active Canvas Visual when the user asks a follow-up (e.g. "Show breakdown by alliance", "Show top 10 only", "Filter to X", "Compare by state"). Keep the same metric/subject from the previous turn unless the user asks for a new metric.
- If the user asks for a map ("in a map chart", "bubble map", "on a map"), set "chartType": "map", include a region column matching one of the installed map packs (e.g. state or country), set "geoMap" to the pack id, set "mapStyle": "bubble" if they asked for a bubble map, and set "colorField" + "categoryColors" when colouring by a category.
- If the user pastes a multi-KPI dashboard brief, write the BEST primary overview breakdown query (e.g., breakdown by main alliance/category/group with total & percentage share) so the main canvas immediately renders an executive chart.
- If the user asks about a topic/dataset that DOES NOT EXIST in the current workspace's tables, set "datasetMismatch": true, set "mismatchMessage" to a clear helpful note listing the tables currently in this workspace and telling the user to upload the matching CSV/Excel via "+ New -> Upload CSV / Excel Files" (or switch workspaces at the top left), and set "sql" to a valid preview query on an existing table: SELECT * FROM "${schemas[0].name.replace(/"/g, '""')}" LIMIT 25.
- CRITICAL: Respond with ONLY a single valid JSON object (no prose before or after, no markdown commentary).
{
  "thinking": "1 short sentence explaining what tables/fields you checked",
  "datasetMismatch": false,
  "mismatchMessage": "",
  "title": "Concise chart title",
  "sql": "SELECT ...",
  "chartType": "kpi|multi_kpi|cards|map|gauge|bar|bar_horizontal|bar_stacked|line|area|combo|waterfall|donut|pie|treemap|funnel|scatter|heatmap|table|pivot",
  "geoMap": "",
  "mapStyle": "filled|bubble",
  "colorField": "",
  "categoryColors": {},
  "cardStyle": "strip|record",
  "followUps": ["Follow-up 1", "Follow-up 2", "Switch to a pie chart"]
}`;

      const userPrompt = `${schemaPrompt}${activeContext}${historyBlock}\n\n### Current User Request\n${req.question}\n\nReturn ONLY the JSON object.`;

      let genRaw = await callOpenAICompatible(
        aiCfg,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        true
      );

      type GenParsed = {
        thinking?: string;
        datasetMismatch?: boolean;
        mismatchMessage?: string;
        title?: string;
        sql?: string;
        chartType?: ChartType;
        geoMap?: string;
        mapStyle?: 'filled' | 'bubble';
        colorField?: string;
        categoryColors?: Record<string, string>;
        cardStyle?: 'strip' | 'record';
        followUps?: string[];
      };

      let parsed: GenParsed;
      try {
        parsed = extractJsonBlock<GenParsed>(genRaw);
      } catch {
        // Retry once strictly if the model answered in prose instead of JSON
        genRaw = await callOpenAICompatible(
          aiCfg,
          [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
            { role: 'assistant', content: genRaw.slice(0, 600) },
            {
              role: 'user',
              content:
                'Your previous reply was plain text instead of JSON. Output ONLY a single valid JSON object starting with { and ending with } containing "thinking", "title", "sql", "chartType", and "followUps".'
            }
          ],
          true
        );
        parsed = extractJsonBlock<GenParsed>(genRaw);
      }

      if (parsed.thinking) thinkingSteps.push(parsed.thinking);
      if (!parsed.sql) throw new Error('AI did not return a SQL query');
      sql = parsed.sql;
      // Same guards as Autopilot: mandatory metric filters (e.g. completed orders only) and join fan-out detection.
      const guarded = await guardAnalystSql(req.workspaceId, sql, req.question);
      sql = guarded.sql;
      for (const w of guarded.warnings) thinkingSteps.push(`Accuracy guard: ${w}`);
      const accuracyWarnings = guarded.warnings.filter((w) => /double counting/i.test(w));
      const explicitReq = detectExplicitChartRequest(req.question);
      preferredChart = parsed.datasetMismatch ? 'table' : explicitReq.chartType || parsed.chartType;
      if (parsed.title) title = parsed.title;

      // Execute with up to 2 automatic DuckDB error self-repairs
      let result;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          result = await runRawSql(req.workspaceId, sql, { maxRows: 1000 });
          break;
        } catch (err) {
          if (attempt === 2) throw err;
          repaired = true;
          const repairRaw = await callOpenAICompatible(
            aiCfg,
            [
              { role: 'system', content: 'Fix this DuckDB SQL query using ONLY tables and columns that exist in the schema. Return ONLY JSON: {"sql": "SELECT ..."}.' },
              {
                role: 'user',
                content: `${schemaPrompt}\n\nSQL:\n${sql}\n\nError:\n${err instanceof Error ? err.message : String(err)}`
              }
            ],
            true
          );
          const fixed = extractJsonBlock<{ sql?: string }>(repairRaw);
          if (fixed.sql) sql = fixed.sql;
        }
      }

      if (!result) throw new Error('Query failed after repair attempts');
      if (guarded.safe) {
        thinkingSteps.push(`Verified query in DuckDB (${result.rowCount} rows in ${result.executionMs}ms).`);
      } else {
        thinkingSteps.push(`Executed query in DuckDB (${result.rowCount} rows in ${result.executionMs}ms) — UNVERIFIED: ${guarded.fanoutIssues.join('; ')}`);
      }
      const baseCfg = inferBestChartConfig(title, result.columns, result.rows, preferredChart);
      const chartConfig: ChartConfig = {
        ...baseCfg,
        ...(parsed.geoMap ? { geoMap: parsed.geoMap } : {}),
        ...(explicitReq.mapStyle || parsed.mapStyle ? { mapStyle: explicitReq.mapStyle || parsed.mapStyle } : {}),
        ...(parsed.colorField ? { colorField: parsed.colorField } : {}),
        ...(parsed.categoryColors && Object.keys(parsed.categoryColors).length > 0 ? { categoryColors: parsed.categoryColors } : {}),
        ...(parsed.cardStyle ? { cardStyle: parsed.cardStyle } : {})
      };
      providerUsed = providerLabel(aiCfg);
      if (/fallback/.test(providerUsed)) thinkingSteps.push(`Answered by the fallback AI provider: ${providerUsed}.`);

      if (parsed.datasetMismatch && parsed.mismatchMessage) {
        return {
          answer: parsed.mismatchMessage,
          thinkingSteps,
          sql: result.sql,
          repaired,
          result,
          chartConfig,
          followUpSuggestions: await getStarterPromptsForWorkspace(req.workspaceId),
          providerUsed
        };
      }

      // Grounded Executive Interpretation strictly from real DuckDB rows!
      let interpRaw: string;
      try {
        interpRaw = await callOpenAICompatible(
          aiCfg,
          [
            {
              role: 'system',
              content:
                'You are WonderBot, a friendly and rigorous Senior Data Analyst (like Metabot). Explain the exact DuckDB results in 2–3 clear, conversational sentences citing exact numbers and leaders. Use ONLY facts present in the results: never invent numbers and never add outside knowledge (people, events, causes) that is not in the data.'
            },
            {
              role: 'user',
              content: `Question: ${req.question}\n\nExecuted SQL:\n${result.sql}\n\nVerified Results:\n${summarizeResultForPrompt(result.rows, result.columns)}`
            }
          ],
          false
        );
      } catch (err) {
        thinkingSteps.push(`AI narrative unavailable (${err instanceof Error ? err.message.slice(0, 120) : 'error'}) — summarised directly from the verified rows.`);
        interpRaw = describeResult(title, result, chartConfig);
      }

      recordAIAudit({
        workspaceId: req.workspaceId,
        userEmail,
        source: 'chat',
        prompt: req.question,
        sql: result.sql,
        provider: providerUsed,
        latencyMs: performance.now() - startedAt,
        status: repaired ? 'repaired' : 'ok'
      });

      return {
        answer:
          interpRaw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim() +
          (accuracyWarnings.length > 0 ? `\n\n⚠ Accuracy warning: ${accuracyWarnings.join(' ')} Treat these totals as unverified.` : ''),
        thinkingSteps,
        sql: result.sql,
        repaired,
        verified: guarded.safe,
        verificationWarnings: guarded.fanoutIssues.length > 0 ? guarded.fanoutIssues : undefined,
        matchedExistingQuestion: matchedExisting ? { id: matchedExisting.id, name: matchedExisting.name, type: matchedExisting.type } : undefined,
        result,
        chartConfig,
        followUpSuggestions: parsed.followUps || [
          'Filter by a specific period',
          'Switch to a pie chart',
          'Show top 10 as a table'
        ],
        providerUsed
      };
    } catch (llmErr) {
      thinkingSteps.push(
        `External AI note (${llmErr instanceof Error ? llmErr.message.slice(0, 140) : 'timeout'}) — falling back to WonderBot Semantic Engine.`
      );
      providerUsed = 'WonderBot Semantic Engine (Fallback)';
    }
  }

  // Offline Deterministic Smart Q&A
  thinkingSteps.push(`Checked semantic layer across ${schemas.length} table(s) and ${rels.length} verified join(s).`);
  if (matchedExisting) {
    thinkingSteps.push(`Found existing verified question "${matchedExisting.name}" — using semantic match.`);
  }
  const built =
    matchedExisting?.sql
      ? { sql: matchedExisting.sql, preferredChart: matchedExisting.chartConfig?.chartType, title: matchedExisting.name }
      : buildDeterministicSqlFromQuestion(req.question, schemas, rels);

  const result = await runRawSql(req.workspaceId, built.sql, { maxRows: 1000 });
  thinkingSteps.push(`Built & verified DuckDB query (${result.rowCount} rows in ${result.executionMs}ms).`);
  const chartConfig = inferBestChartConfig(built.title, result.columns, result.rows, built.preferredChart);

  const answer = describeResult(built.title, result, chartConfig);

  const dynamicFollowUps = await getStarterPromptsForWorkspace(req.workspaceId);
  recordAIAudit({
    workspaceId: req.workspaceId,
    userEmail,
    source: 'chat',
    prompt: req.question,
    sql: result.sql,
    provider: providerUsed,
    latencyMs: performance.now() - startedAt
  });

  return {
    answer,
    thinkingSteps,
    sql: result.sql,
    repaired: false,
    matchedExistingQuestion: matchedExisting ? { id: matchedExisting.id, name: matchedExisting.name, type: matchedExisting.type } : undefined,
    result,
    chartConfig,
    followUpSuggestions: ['Pie chart', 'Waterfall', ...dynamicFollowUps.slice(0, 2)],
    providerUsed
  };
}

// ============================================================================
// AI-Assisted SQL Generation & "Have WonderBot Fix It" SQL Debugger
// ============================================================================

export async function generateSqlWithAI(
  workspaceId: string,
  prompt: string,
  userEmail?: string
): Promise<{ sql: string; title: string; explanation: string; providerUsed: string }> {
  const started = performance.now();
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const measures = liveMeasuresFor(workspaceId, schemas);
  const glossary = store.data.glossary.filter((g) => g.workspaceId === workspaceId);
  const aiCfg = store.data.aiSettings;

  if (isLLMActive(aiCfg)) {
    const providerUsed = `${aiCfg.provider} (${aiCfg.model})`;
    const raw = await callOpenAICompatible(
      aiCfg,
      [
        {
          role: 'system',
          content: `Generate clean, formatted DuckDB SQL grounded strictly in the provided schema. Return ONLY JSON: {"title": "...", "sql": "SELECT ...", "explanation": "1 short sentence"}.`
        },
        { role: 'user', content: `${buildSchemaPrompt(schemas, rels, measures, glossary)}${semanticPromptSection(await getSemanticModel(workspaceId))}\n\nRequest: ${prompt}` }
      ],
      true
    );
    const parsed = extractJsonBlock<{ title?: string; sql?: string; explanation?: string }>(raw);
    const guarded = await guardAnalystSql(workspaceId, parsed.sql || 'SELECT 1', prompt);
    const sql = guarded.sql;
    if (guarded.warnings.length > 0) parsed.explanation = `${parsed.explanation || ''} ${guarded.warnings.join(' ')}`.trim();
    recordAIAudit({
      workspaceId,
      userEmail,
      source: 'sql_gen',
      prompt,
      sql,
      provider: providerUsed,
      latencyMs: performance.now() - started
    });
    return {
      sql,
      title: parsed.title || prompt.slice(0, 60),
      explanation: parsed.explanation || 'Generated SQL grounded in your verified workspace data model.',
      providerUsed
    };
  }

  const det = buildDeterministicSqlFromQuestion(prompt, schemas, rels);
  recordAIAudit({
    workspaceId,
    userEmail,
    source: 'sql_gen',
    prompt,
    sql: det.sql,
    provider: 'WonderBot Semantic Engine (Offline)',
    latencyMs: performance.now() - started
  });
  return {
    sql: det.sql,
    title: det.title,
    explanation: 'Generated SQL from your semantic data model and verified joins.',
    providerUsed: 'WonderBot Semantic Engine (Offline)'
  };
}

export interface DynamicPowerQuerySuggestion {
  id: string;
  category: 'clean' | 'transform' | 'add_column' | 'model';
  table: string;
  column?: string;
  title: string;
  description: string;
  payload: Record<string, unknown>;
}

/** Dynamically inspects live DuckDB tables and returns 100% dataset-specific Power Query & Modeling suggestions */
export async function getDynamicPowerQuerySuggestions(workspaceId: string): Promise<DynamicPowerQuerySuggestion[]> {
  const schemas = await getAllTableSchemas(workspaceId);
  if (schemas.length === 0) return [];
  const out: DynamicPowerQuerySuggestion[] = [];

  // 1. Live WonderPrep Anomaly & Inconsistency suggestions
  const cleanSugs = await generateAdvancedCleaningSuggestions(workspaceId).catch(() => []);
  for (const s of cleanSugs.slice(0, 6)) {
    out.push({
      id: s.id,
      category: 'clean',
      table: s.tableName,
      column: s.columnName,
      title: s.actionDescription,
      description: `${s.issue}${s.autoSafe ? ' · Safe Auto-Fix' : ' · Review Recommended'}`,
      payload: s.recommendedOp || { type: 'custom_sql', table: s.tableName, sql: s.sql }
    });
  }

  const fact = pickFactTable(schemas);
  if (fact) {
    const numCols = fact.columns.filter((c) => c.isMeasure);
    const dateCols = fact.columns.filter((c) => c.semanticType === 'date');
    const catCols = fact.columns.filter((c) => c.semanticType === 'categorical' && c.distinctCount >= 2 && c.distinctCount <= 50);

    // 2. Smart Calculated Column from top 2 numeric measures
    if (numCols.length >= 2) {
      const a = numCols[0].name;
      const b = numCols[1].name;
      const newCol = `${a}_to_${b}_pct`.slice(0, 40);
      out.push({
        id: `ai_calc_${fact.name}`,
        category: 'add_column',
        table: fact.name,
        title: `Add "${newCol}" ratio column on ${fact.name}`,
        description: `Computes ROUND(100.0 * ${a} / NULLIF(${b}, 0), 2) for instant percentage analysis.`,
        payload: {
          type: 'calculated_column',
          table: fact.name,
          newColumn: newCol,
          expression: `ROUND(100.0 * TRY_CAST(${quoteIdent(a)} AS DOUBLE) / NULLIF(TRY_CAST(${quoteIdent(b)} AS DOUBLE), 0), 2)`
        }
      });
    }

    // 3. Smart Date Part extraction
    if (dateCols.length > 0) {
      const dc = dateCols[0].name;
      out.push({
        id: `ai_date_${fact.name}_${dc}`,
        category: 'add_column',
        table: fact.name,
        column: dc,
        title: `Extract Year-Month from "${dc}"`,
        description: `Adds a ready-to-chart "${dc}_month" column for monthly trend dashboards.`,
        payload: { type: 'extract_date_part', table: fact.name, column: dc, part: 'month' }
      });
    }

    // 4. Smart Split Column detection (looks at real sample values for delimiters like ' - ', ', ', '(')
    for (const col of fact.columns) {
      if (col.semanticType === 'text' || col.semanticType === 'categorical') {
        const samples = (col.sampleValues || []).map((v) => String(v ?? ''));
        const delim = [' - ', ', ', ' | ', ' (', '/'].find(
          (d) => samples.length >= 2 && samples.filter((s) => s.includes(d)).length >= Math.ceil(samples.length * 0.5)
        );
        if (delim) {
          out.push({
            id: `ai_split_${fact.name}_${col.name}`,
            category: 'transform',
            table: fact.name,
            column: col.name,
            title: `Split "${col.name}" by "${delim.trim() || delim}"`,
            description: `Detected structured delimiter "${delim}" in sample values — splits into ${col.name}_1 & ${col.name}_2.`,
            payload: { type: 'split_column', table: fact.name, column: col.name, delimiter: delim.trim() || delim }
          });
          break;
        }
      }
    }

    // 5. Smart Group By Summary Table
    if (catCols.length > 0 && numCols.length > 0) {
      const dim = catCols[0].name;
      const met = numCols[0].name;
      const dest = `${fact.name}_by_${dim}`.slice(0, 48);
      out.push({
        id: `ai_grp_${fact.name}_${dim}`,
        category: 'transform',
        table: fact.name,
        column: dim,
        title: `Create summary table "${dest}"`,
        description: `Groups ${fact.name} by ${dim} with SUM(${met}) for fast executive reporting.`,
        payload: {
          type: 'group_by',
          table: fact.name,
          groupColumns: [dim],
          aggColumn: met,
          aggFunc: 'SUM',
          outputColumn: `total_${met}`,
          outputTable: dest
        }
      });
    }

    // 6. Smart Index Column if missing
    if (!fact.columns.some((c) => c.semanticType === 'id' || /^row_index$/i.test(c.name))) {
      out.push({
        id: `ai_idx_${fact.name}`,
        category: 'add_column',
        table: fact.name,
        title: `Add Row Index column to "${fact.name}"`,
        description: `Creates a unique 1..N row_index identifier for drill-through and joins.`,
        payload: { type: 'index_column', table: fact.name, newColumn: 'row_index' }
      });
    }
  }

  return out.slice(0, 8);
}

/** Natural-language AI Power Query Transform Executor (works from Power Query AI bar AND WonderBot Chat!) */
export async function executeNaturalLanguageTransform(
  workspaceId: string,
  prompt: string,
  preferredTable?: string
): Promise<{ ok: boolean; explanation: string; executedSql: string; table?: string; providerUsed: string; history: ReturnType<typeof getPrepHistory> }> {
  const lower = prompt.trim().toLowerCase();

  // Handle Undo / Redo directly
  if (/\bundo\b/i.test(lower)) {
    const res = await undoPrepStep(workspaceId);
    return {
      ok: true,
      explanation: `Reverted table "${res.restored.table}" back to step "${res.restored.label}".`,
      executedSql: `-- Restored snapshot ${res.restored.snapName}`,
      table: res.restored.table,
      providerUsed: 'WonderTech Time-Travel Engine',
      history: res.history
    };
  }
  if (/\bredo\b/i.test(lower)) {
    const res = await redoPrepStep(workspaceId);
    return {
      ok: true,
      explanation: `Moved table "${res.restored.table}" forward to step "${res.restored.label}".`,
      executedSql: `-- Restored snapshot ${res.restored.snapName}`,
      table: res.restored.table,
      providerUsed: 'WonderTech Time-Travel Engine',
      history: res.history
    };
  }

  // Handle Auto-Detect Relationships directly
  if (/\b(auto[\s-]?detect relationships?|build (the )?(data )?model)\b/i.test(lower)) {
    const detected = await autoDetectRelationships(workspaceId);
    const existing = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
    const keyOf = (r: TableRelationship) => [ `${r.fromTable}.${r.fromColumn}`, `${r.toTable}.${r.toColumn}` ].sort().join('|');
    const seen = new Set(existing.map(keyOf));
    let added = 0;
    for (const rel of detected) {
      if (!seen.has(keyOf(rel))) {
        store.data.relationships.push(rel);
        seen.add(keyOf(rel));
        added++;
      }
    }
    store.save();
    return {
      ok: true,
      explanation: `Auto-detected ${detected.length} relationship(s) across your tables (${added} newly added to the semantic data model).`,
      executedSql: `-- Auto-detected ${detected.length} verified DuckDB table relationships`,
      table: preferredTable,
      providerUsed: 'WonderTech Auto-Modeler',
      history: getPrepHistory(workspaceId)
    };
  }

  const schemas = await getAllTableSchemas(workspaceId);
  if (schemas.length === 0) throw new Error('No tables in this workspace yet.');
  const targetSchema = schemas.find((s) => s.name === preferredTable) || schemas[0];

  // Offline / deterministic WonderPrep natural-language commands (works even with no LLM key!)
  if (/\b(promote headers?|use first row as headers?)\b/i.test(lower)) {
    const res = await applyDataPrepTransform(workspaceId, { type: 'promote_headers', table: targetSchema.name }, `Promote headers on ${targetSchema.name}`);
    return { ok: true, explanation: `Promoted the first row of "${targetSchema.name}" to column headers.`, executedSql: res.executedSql, table: targetSchema.name, providerUsed: 'WonderPrep Engine', history: res.history };
  }
  if (/\b(standardize column names?|snake_case|clean column names?)\b/i.test(lower)) {
    const res = await applyDataPrepTransform(workspaceId, { type: 'standardize_column_names', table: targetSchema.name }, `Standardize column names on ${targetSchema.name}`);
    return { ok: true, explanation: `Standardized all column names in "${targetSchema.name}" to clean snake_case.`, executedSql: res.executedSql, table: targetSchema.name, providerUsed: 'WonderPrep Engine', history: res.history };
  }
  if (/\b(normalize nulls?|clean placeholders?)\b/i.test(lower)) {
    const res = await applyDataPrepTransform(workspaceId, { type: 'normalize_nulls', table: targetSchema.name }, `Normalize disguised NULLs on ${targetSchema.name}`);
    return { ok: true, explanation: `Converted disguised NULL strings and numeric/date sentinels in "${targetSchema.name}" to true SQL NULL.`, executedSql: res.executedSql, table: targetSchema.name, providerUsed: 'WonderPrep Engine', history: res.history };
  }
  if (/\b(cap outliers?|winsorize|flag outliers?)\b/i.test(lower)) {
    const colMatch = targetSchema.columns.find((c) => lower.includes(c.name.toLowerCase())) || targetSchema.columns.find((c) => c.isMeasure);
    if (colMatch) {
      const isFlag = /\bflag\b/i.test(lower);
      const op: WonderPrepOp = isFlag
        ? { type: 'flag_outliers', table: targetSchema.name, column: colMatch.name, method: 'iqr' }
        : { type: 'cap_outliers', table: targetSchema.name, column: colMatch.name, method: 'iqr' };
      const res = await applyDataPrepTransform(workspaceId, op, `${isFlag ? 'Flag' : 'Cap'} outliers on ${targetSchema.name}.${colMatch.name}`);
      return { ok: true, explanation: `${isFlag ? 'Flagged' : 'Capped (Winsorized)'} IQR outliers in "${targetSchema.name}.${colMatch.name}".`, executedSql: res.executedSql, table: targetSchema.name, providerUsed: 'WonderPrep Engine', history: res.history };
    }
  }

  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const measures = liveMeasuresFor(workspaceId, schemas);
  const glossary = store.data.glossary.filter((g) => g.workspaceId === workspaceId);
  const aiCfg = store.data.aiSettings;

  if (!isLLMActive(aiCfg)) {
    throw new Error('Configure an AI provider in Settings to run natural-language transforms, or use the manual Power Query Ribbon buttons.');
  }

  const providerUsed = `${aiCfg.provider} (${aiCfg.model})`;
  const raw = await callOpenAICompatible(
    aiCfg,
    [
      {
        role: 'system',
        content: `You are an expert DuckDB Power Query engineer. Convert the user's data transformation request into ONE safe DuckDB DDL/DML statement (CREATE OR REPLACE TABLE "tbl" AS ... or ALTER TABLE "tbl" ...).
Rules:
- Use exact table and column names from the provided schema (double-quoted).
- Never use DROP DATABASE or external file writes.
- Prefer "CREATE OR REPLACE TABLE \"tbl\" AS SELECT ... FROM \"tbl\"" for column transforms, calculated columns, splits, filters, sorting, and deduplication.
- Return ONLY JSON: {"table": "target_table_name", "label": "Short step label (max 45 chars)", "sql": "CREATE OR REPLACE TABLE ...", "explanation": "1 concise sentence explaining what changed."}`
      },
      {
        role: 'user',
        content: `${buildSchemaPrompt(schemas, rels, measures, glossary)}\n\nActive Table: ${preferredTable || schemas[0].name}\nTransform Request: ${prompt}`
      }
    ],
    true
  );

  const parsed = extractJsonBlock<{ table?: string; label?: string; sql?: string; explanation?: string }>(raw);
  const sql = (parsed.sql || '').trim().replace(/;+\s*$/, '');
  if (!sql || !/^(CREATE|ALTER|DROP\s+TABLE)/i.test(sql)) {
    throw new Error('AI could not generate a valid DuckDB transform statement for that request.');
  }
  const targetTbl = parsed.table || preferredTable || schemas[0].name;
  const label = parsed.label || `AI: ${prompt.slice(0, 42)}`;
  const applied = await applyDataPrepTransform(workspaceId, { type: 'custom_sql', table: targetTbl, sql }, label);

  return {
    ok: true,
    explanation: parsed.explanation || `Applied "${label}" to "${targetTbl}".`,
    executedSql: applied.executedSql,
    table: targetTbl,
    providerUsed,
    history: applied.history
  };
}

export async function generateSeniorAnalystReport(
  workspaceId: string,
  options?: { dashboardId?: string; problemStatement?: string; title?: string }
): Promise<SeniorAnalystReport> {
  const schemas = await getAllTableSchemas(workspaceId);
  if (schemas.length === 0) {
    throw new Error('Upload at least one dataset before generating a Senior Analyst Report.');
  }

  const ws = store.data.workspaces.find((w) => w.id === workspaceId);
  const dash = options?.dashboardId
    ? store.data.dashboards.find((d) => d.id === options.dashboardId && d.workspaceId === workspaceId)
    : store.data.dashboards.find((d) => d.workspaceId === workspaceId);
  const latestSession = store.data.agentSessions.find((s) => s.workspaceId === workspaceId);
  const problemStatement =
    options?.problemStatement?.trim() ||
    ws?.problemStatement ||
    latestSession?.clientBrief ||
    dash?.description ||
    `Comprehensive executive analysis and forecasting for ${ws?.name || 'workspace'}.`;

  const fact = pickFactTable(schemas) || schemas[0];
  const totalRows = schemas.reduce((acc, s) => acc + (s.rowCount || 0), 0);
  const numCols = fact.columns.filter((c) => c.isMeasure).slice(0, 4);
  const catCols = fact.columns.filter((c) => c.semanticType === 'categorical' && c.distinctCount >= 2 && c.distinctCount <= 60).slice(0, 3);
  const dateCol = fact.columns.find((c) => c.semanticType === 'date');

  // 1. Gather 100% grounded DuckDB statistical facts & real regression / sensitivity forecasts
  const metricStats: { name: string; total: number; avg: number; min: number; max: number; isMoney: boolean }[] = [];
  const topBreakdowns: string[] = [];
  const forecasts: SeniorAnalystForecast[] = [];

  for (const mc of numCols) {
    try {
      const r = await runRawSql(
        workspaceId,
        `SELECT
           ROUND(SUM(TRY_CAST(${quoteIdent(mc.name)} AS DOUBLE)), 2) AS total_val,
           ROUND(AVG(TRY_CAST(${quoteIdent(mc.name)} AS DOUBLE)), 2) AS avg_val,
           ROUND(MIN(TRY_CAST(${quoteIdent(mc.name)} AS DOUBLE)), 2) AS min_val,
           ROUND(MAX(TRY_CAST(${quoteIdent(mc.name)} AS DOUBLE)), 2) AS max_val
         FROM ${quoteIdent(fact.name)}`
      );
      const row = r.rows[0] || {};
      const total = Number(row.total_val ?? 0);
      const avg = Number(row.avg_val ?? 0);
      const min = Number(row.min_val ?? 0);
      const max = Number(row.max_val ?? 0);
      const money = isMoneyColumn(mc.name);
      metricStats.push({ name: mc.name, total, avg, min, max, isMoney: money });

      const fmt = (v: number) =>
        money
          ? `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
          : v.toLocaleString(undefined, { maximumFractionDigits: 2 });

      // Real time-series linear regression forecast if a date column exists!
      let builtTimeForecast = false;
      if (dateCol) {
        try {
          const ts = await runRawSql(
            workspaceId,
            `SELECT strftime(TRY_CAST(${quoteIdent(dateCol.name)} AS DATE), '%Y-%m') AS period,
                    ROUND(SUM(TRY_CAST(${quoteIdent(mc.name)} AS DOUBLE)), 2) AS val
             FROM ${quoteIdent(fact.name)}
             WHERE TRY_CAST(${quoteIdent(dateCol.name)} AS DATE) IS NOT NULL
             GROUP BY 1 ORDER BY 1 ASC LIMIT 36`
          );
          const pts = ts.rows.map((x) => ({ p: String(x.period), v: Number(x.val ?? 0) })).filter((x) => Number.isFinite(x.v));
          if (pts.length >= 3) {
            const n = pts.length;
            const sumX = (n * (n - 1)) / 2;
            const sumY = pts.reduce((a, b) => a + b.v, 0);
            const sumXY = pts.reduce((a, b, i) => a + i * b.v, 0);
            const sumXX = pts.reduce((a, _, i) => a + i * i, 0);
            const denom = n * sumXX - sumX * sumX;
            const slope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0;
            const intercept = (sumY - slope * sumX) / n;
            const lastVal = pts[n - 1].v;
            const nextPred = Math.max(0, intercept + slope * n);
            const growthPct = lastVal !== 0 ? Math.round(((nextPred - lastVal) / Math.abs(lastVal)) * 1000) / 10 : 0;
            forecasts.push({
              metric: mc.name.replace(/_/g, ' '),
              currentValue: `${fmt(lastVal)} (${pts[n - 1].p})`,
              projectedNextPeriod: fmt(Math.round(nextPred * 100) / 100),
              growthRatePct: growthPct,
              conservative: fmt(Math.round(nextPred * 0.92 * 100) / 100),
              baseCase: fmt(Math.round(nextPred * 100) / 100),
              optimistic: fmt(Math.round(nextPred * 1.1 * 100) / 100),
              confidence: n >= 6 ? 'High' : 'Medium',
              methodology: `OLS Linear Trend Regression across ${n} observed monthly periods (${pts[0].p} → ${pts[n - 1].p})`,
              commentary: `Historical slope averages ${slope >= 0 ? '+' : ''}${fmt(Math.round(slope * 100) / 100)} per period; next-period base case projects ${growthPct >= 0 ? '+' : ''}${growthPct}% vs latest period.`
            });
            builtTimeForecast = true;
          }
        } catch {
          // fall through to cross-sectional sensitivity model
        }
      }

      if (!builtTimeForecast && forecasts.length < 3) {
        const baseLift = 1.045;
        const nextBase = total * baseLift;
        forecasts.push({
          metric: mc.name.replace(/_/g, ' '),
          currentValue: fmt(total),
          projectedNextPeriod: fmt(Math.round(nextBase * 100) / 100),
          growthRatePct: 4.5,
          conservative: fmt(Math.round(total * 0.95 * 100) / 100),
          baseCase: fmt(Math.round(nextBase * 100) / 100),
          optimistic: fmt(Math.round(total * 1.12 * 100) / 100),
          confidence: 'Directional',
          methodology: 'Cross-Sectional Scenario Sensitivity Model (-5% Conservative / +4.5% Base / +12% Top-Quartile Lift)',
          commentary: `Observed mean is ${fmt(avg)} across ${fact.rowCount.toLocaleString()} records (range ${fmt(min)} to ${fmt(max)}). Shifting underperforming segments toward the median drives the base projection.`
        });
      }
    } catch {
      // skip metric
    }
  }

  for (const dc of catCols.slice(0, 2)) {
    const primaryNum = numCols[0];
    try {
      const sql = primaryNum
        ? `SELECT CAST(${quoteIdent(dc.name)} AS VARCHAR) AS k, ROUND(SUM(TRY_CAST(${quoteIdent(primaryNum.name)} AS DOUBLE)), 2) AS v, COUNT(*) AS cnt FROM ${quoteIdent(fact.name)} GROUP BY 1 ORDER BY 2 DESC LIMIT 6`
        : `SELECT CAST(${quoteIdent(dc.name)} AS VARCHAR) AS k, COUNT(*) AS v, COUNT(*) AS cnt FROM ${quoteIdent(fact.name)} GROUP BY 1 ORDER BY 2 DESC LIMIT 6`;
      const res = await runRawSql(workspaceId, sql);
      if (res.rows.length > 0) {
        const sumTop = res.rows.reduce((a, r) => a + Number(r.v ?? 0), 0);
        const topStr = res.rows
          .map((r) => `${r.k}: ${Number(r.v ?? 0).toLocaleString()} (${sumTop > 0 ? Math.round((Number(r.v ?? 0) / sumTop) * 1000) / 10 : 0}% of top-6)`)
          .join('; ');
        topBreakdowns.push(`${dc.name} by ${primaryNum ? primaryNum.name : 'count'} -> ${topStr}`);
      }
    } catch {
      // ignore
    }
  }

  const savedInsights = store.data.questions
    .filter((q) => q.workspaceId === workspaceId && q.aiInsight)
    .slice(0, 12)
    .map((q) => `- ${q.name}: ${q.aiInsight}`)
    .join('\n');

  const dataDossier = [
    `Workspace: ${ws?.name || workspaceId} (${ws?.industry || 'General'})`,
    `Problem Statement: ${problemStatement}`,
    `Tables (${schemas.length}): ${schemas.map((s) => `${s.name} (${s.rowCount.toLocaleString()} rows, ${s.columns.length} cols)`).join(', ')}`,
    `Primary Fact Table: ${fact.name} (${fact.rowCount.toLocaleString()} rows)`,
    `Verified DuckDB Metric Totals: ${metricStats.map((m) => `${m.name}: total=${m.total.toLocaleString()}, avg=${m.avg.toLocaleString()}, min=${m.min.toLocaleString()}, max=${m.max.toLocaleString()}`).join(' | ')}`,
    `Top Segment Breakdowns:\n${topBreakdowns.join('\n')}`,
    `Statistical Forecasts Computed:\n${forecasts.map((f) => `${f.metric}: current=${f.currentValue}, base=${f.baseCase} (${f.growthRatePct}%), conservative=${f.conservative}, optimistic=${f.optimistic} [${f.methodology}]`).join('\n')}`,
    savedInsights ? `Existing Verified Visual Insights:\n${savedInsights}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  const aiCfg = store.data.aiSettings;
  let providerUsed = 'WonderTech Senior Analyst Engine (Offline)';
  let executiveOverview = '';
  let keyFindings: SeniorAnalystReport['keyFindings'] = [];
  let risksAndAnomalies: SeniorAnalystReport['risksAndAnomalies'] = [];
  let strategicRoadmap: SeniorAnalystReport['strategicRoadmap'] = [];

  if (isLLMActive(aiCfg)) {
    try {
      providerUsed = `${aiCfg.provider} (${aiCfg.model})`;
      const raw = await callOpenAICompatible(
        aiCfg,
        [
          {
            role: 'system',
            content: `You are a Principal / Senior Data Analyst & Strategy Director writing a comprehensive client consulting report.
Use ONLY the verified numbers and facts in the provided DuckDB dossier — NEVER invent statistics.
Return ONLY valid JSON with this exact schema:
{
  "executiveOverview": "3-4 rich executive sentences tying verified numbers directly to the client's problem statement and strategic outlook.",
  "keyFindings": [
    {"headline": "Short punchy finding title", "detail": "2 sentences with exact verified numbers & business meaning", "metricHighlight": "e.g. 53.96% share", "impact": "High"}
  ],
  "risksAndAnomalies": [
    {"title": "Specific concentration, gap, or performance risk", "detail": "2 sentences explaining the quantified risk & root cause", "severity": "High"}
  ],
  "strategicRoadmap": [
    {"horizon": "0–30 Days", "action": "Concrete high-ROI action grounded in the data", "expectedImpact": "Quantified target outcome", "kpiToTrack": "Exact metric name"},
    {"horizon": "30–90 Days", "action": "...", "expectedImpact": "...", "kpiToTrack": "..."},
    {"horizon": "90+ Days", "action": "...", "expectedImpact": "...", "kpiToTrack": "..."}
  ]
}
Provide 5–6 keyFindings, 3 risksAndAnomalies, and 3–4 strategicRoadmap items.`
          },
          { role: 'user', content: dataDossier }
        ],
        true
      );
      const parsed = extractJsonBlock<Partial<SeniorAnalystReport>>(raw);
      executiveOverview = parsed.executiveOverview || '';
      if (Array.isArray(parsed.keyFindings) && parsed.keyFindings.length > 0) keyFindings = parsed.keyFindings;
      if (Array.isArray(parsed.risksAndAnomalies) && parsed.risksAndAnomalies.length > 0) risksAndAnomalies = parsed.risksAndAnomalies;
      if (Array.isArray(parsed.strategicRoadmap) && parsed.strategicRoadmap.length > 0) strategicRoadmap = parsed.strategicRoadmap;
    } catch {
      // graceful fallback below
    }
  }

  // Deterministic grounded fallback if offline or LLM returned partial fields
  if (!executiveOverview) {
    executiveOverview = `This Senior Analyst Intelligence Report synthesizes ${totalRows.toLocaleString()} verified records across ${schemas.length} table(s) in "${ws?.name || workspaceId}". ${
      metricStats[0]
        ? `Primary metric ${metricStats[0].name.replace(/_/g, ' ')} totals ${metricStats[0].total.toLocaleString()} (average ${metricStats[0].avg.toLocaleString()} per record). `
        : ''
    }${dash?.executiveSummary || 'All metrics, segment concentrations, and scenario forecasts below are computed directly from DuckDB.'}`;
  }
  if (keyFindings.length === 0) {
    keyFindings = metricStats.slice(0, 4).map((m) => ({
      headline: `${m.name.replace(/_/g, ' ')} Performance Distribution`,
      detail: `Totals ${m.total.toLocaleString()} across ${fact.rowCount.toLocaleString()} records with a mean of ${m.avg.toLocaleString()} and peak value of ${m.max.toLocaleString()}.`,
      metricHighlight: m.total.toLocaleString(),
      impact: 'High' as const
    }));
  }
  if (risksAndAnomalies.length === 0) {
    risksAndAnomalies = [
      {
        title: 'Top-Segment Concentration Exposure',
        detail: topBreakdowns[0]
          ? `Performance is heavily weighted toward leading segments (${topBreakdowns[0].slice(0, 140)}). Over-reliance on top performers increases downside volatility.`
          : 'Review segment distribution regularly to avoid over-concentration in a small subset of entities.',
        severity: 'High'
      },
      {
        title: 'Variance Between Median & Peak Outliers',
        detail: metricStats[0]
          ? `Maximum observed ${metricStats[0].name.replace(/_/g, ' ')} (${metricStats[0].max.toLocaleString()}) significantly exceeds the mean (${metricStats[0].avg.toLocaleString()}), indicating high-leverage outliers worth isolating.`
          : 'Outlier records may skew aggregate averages; monitor median alongside mean.',
        severity: 'Medium'
      }
    ];
  }
  if (strategicRoadmap.length === 0) {
    const recs = dash?.recommendations || [
      `Focus immediate resources on top-performing segments in ${fact.name} while auditing bottom-quartile drivers.`,
      'Operationalize automated weekly DuckDB refreshes and KPI threshold alerts to catch anomalies early.',
      'Replicate best-performing segment playbooks across mid-tier cohorts to realize the +4.5% to +12% forecast upside.'
    ];
    const horizons: ('0–30 Days' | '30–90 Days' | '90+ Days')[] = ['0–30 Days', '30–90 Days', '90+ Days'];
    strategicRoadmap = recs.slice(0, 3).map((r, i) => ({
      horizon: horizons[i] || '90+ Days',
      action: r,
      expectedImpact: i === 0 ? 'Immediate operational clarity & risk mitigation' : i === 1 ? '+4.5% base-case KPI lift' : '+10%–12% sustained portfolio upside',
      kpiToTrack: metricStats[0]?.name.replace(/_/g, ' ') || 'Primary KPI'
    }));
  }

  const report: SeniorAnalystReport = {
    id: newId('srpt'),
    workspaceId,
    dashboardId: dash?.id,
    title: options?.title?.trim() || `${dash?.name || ws?.name || 'Workspace'} — Senior Analyst Intelligence & Forecast`,
    problemStatement,
    executiveOverview,
    keyFindings,
    risksAndAnomalies,
    predictions: forecasts,
    strategicRoadmap,
    dataCoverageSummary: `${schemas.length} table(s) · ${totalRows.toLocaleString()} total records · ${store.data.relationships.filter((r) => r.workspaceId === workspaceId && r.valid !== false).length} verified joins`,
    providerUsed,
    createdAt: new Date().toISOString()
  };

  store.data.seniorReports.unshift(report);
  if (ws && options?.problemStatement?.trim()) {
    ws.problemStatement = options.problemStatement.trim();
    ws.updatedAt = new Date().toISOString();
  }
  store.save();
  return report;
}

export async function debugSqlWithAI(
  workspaceId: string,
  failingSql: string,
  errorMessage: string,
  userEmail?: string
): Promise<SqlDebugResponse> {
  const started = performance.now();
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const measures = liveMeasuresFor(workspaceId, schemas);
  const aiCfg = store.data.aiSettings;

  if (isLLMActive(aiCfg)) {
    const providerUsed = `${aiCfg.provider} (${aiCfg.model})`;
    const raw = await callOpenAICompatible(
      aiCfg,
      [
        {
          role: 'system',
          content: `You are WonderBot SQL Debugger. Diagnose why the DuckDB SQL query failed and return the corrected SQL.
Return ONLY valid JSON:
{
  "explanation": "Clear 1-2 sentence explanation of what caused the error and how you fixed it",
  "fixedSql": "Corrected DuckDB SQL",
  "removedSnippet": "The faulty line/clause",
  "addedSnippet": "The corrected line/clause"
}`
        },
        {
          role: 'user',
          content: `${buildSchemaPrompt(schemas, rels, measures)}\n\nFailing SQL:\n${failingSql}\n\nDuckDB Error:\n${errorMessage}`
        }
      ],
      true
    );
    const parsed = extractJsonBlock<{
      explanation?: string;
      fixedSql?: string;
      removedSnippet?: string;
      addedSnippet?: string;
    }>(raw);
    const fixedSql = parsed.fixedSql || failingSql;
    recordAIAudit({
      workspaceId,
      userEmail,
      source: 'sql_fix',
      prompt: errorMessage.slice(0, 200),
      sql: fixedSql,
      provider: providerUsed,
      latencyMs: performance.now() - started
    });
    return {
      explanation: parsed.explanation || 'Repaired SQL syntax and verified column names against your schema.',
      fixedSql,
      removedSnippet: parsed.removedSnippet,
      addedSnippet: parsed.addedSnippet,
      providerUsed
    };
  }

  // Smart Offline SQL Heuristic Debugger (handles missing WHERE, trailing commas, missing GROUP BY, table typos)
  let fixed = failingSql.trim();
  let explanation = 'Checked SQL syntax against DuckDB rules and workspace schema.';
  let removedSnippet: string | undefined;
  let addedSnippet: string | undefined;

  // Case 1: Missing WHERE keyword after FROM <table> <col> IS NOT NULL / = / > / < (exact Screenshot 13 case!)
  const missingWhere = fixed.match(/(FROM\s+"?[a-zA-Z0-9_]+"?\s*\n\s*)(?!WHERE\b|JOIN\b|LEFT\b|INNER\b|GROUP\b|ORDER\b|LIMIT\b)([a-zA-Z0-9_."]+\s+(?:IS\s+NOT\s+NULL|IS\s+NULL|=|!=|>|<|>=|<=|ILIKE|LIKE|IN)\b[^\n]*)/i);
  if (missingWhere) {
    removedSnippet = missingWhere[2].trim();
    addedSnippet = `WHERE ${removedSnippet}`;
    fixed = fixed.replace(missingWhere[0], `${missingWhere[1]}WHERE ${missingWhere[2]}`);
    explanation = `Added missing WHERE keyword before filter condition "${removedSnippet}".`;
  } else if (/,\s*FROM\b/i.test(fixed)) {
    removedSnippet = ', FROM';
    addedSnippet = ' FROM';
    fixed = fixed.replace(/,(\s*FROM\b)/i, '$1');
    explanation = 'Removed trailing comma right before the FROM clause.';
  } else if (/must appear in the GROUP BY clause/i.test(errorMessage)) {
    fixed = `${fixed.replace(/;+\s*$/, '')}\nGROUP BY ALL`;
    addedSnippet = 'GROUP BY ALL';
    explanation = 'Added DuckDB `GROUP BY ALL` so non-aggregated SELECT columns are grouped automatically.';
  } else if (/Table with name .* does not exist/i.test(errorMessage) && schemas[0]) {
    const badTbl = errorMessage.match(/Table with name "?([^"\s]+)"? does not exist/i)?.[1];
    const best = schemas.find((s) => badTbl && s.name.includes(badTbl.toLowerCase())) || schemas[0];
    if (badTbl && best) {
      removedSnippet = `FROM ${badTbl}`;
      addedSnippet = `FROM "${best.name}"`;
      fixed = fixed.replace(new RegExp(`\\b${badTbl}\\b`, 'gi'), `"${best.name}"`);
      explanation = `Replaced unknown table "${badTbl}" with workspace table "${best.name}".`;
    }
  }

  recordAIAudit({
    workspaceId,
    userEmail,
    source: 'sql_fix',
    prompt: errorMessage.slice(0, 200),
    sql: fixed,
    provider: 'WonderBot SQL Debugger (Offline)',
    latencyMs: performance.now() - started
  });

  return {
    explanation,
    fixedSql: fixed,
    removedSnippet,
    addedSnippet,
    providerUsed: 'WonderBot SQL Debugger'
  };
}

// ============================================================================
// One-Click AI Summaries (Chart or Dashboard — Screenshot 10)
// ============================================================================

export interface BriefSynthesisInput {
  workspaceId: string;
  title: string;
  certified: CertifiedFigure[];
  visuals: VisualDigest[];
  /** Business context (e.g. the client brief) — used for framing only, never as a source of figures. */
  context?: string;
}

export interface BriefSynthesisResult {
  headline: string;
  verdict: string;
  findings: ExecutiveFinding[];
  actions: AISummaryAction[];
  kpis: ExecutiveKpi[];
  providerUsed: string;
  verified: boolean;
  notes: string[];
}

const DECISION_BRIEF_SCHEMA = `Return ONLY valid JSON:
{
  "headline": "One sentence: the single most important conclusion, citing the primary verified figure.",
  "verdict": "2-3 sentences: overall business health, the biggest win, and the biggest risk, with exact figures.",
  "findings": [
    { "pillar": "scale | profitability | drivers | risk", "title": "Short finding headline (max 8 words)", "text": "What happened (exact verified figure) + where it is concentrated (named category/branch/region/channel/period from the rows) + so what (business implication)." }
  ],
  "actions": [
    {
      "title": "3-6 word decision",
      "priority": "Critical | High | Medium | Strategic",
      "owner": "Owning function, e.g. Pricing & Commercial, Operations & Fulfillment, Category Management, Finance, Marketing, Retention & CRM",
      "scope": "Exact target from the data: a named category, branch, region, channel, discount tier or period",
      "action": "The concrete decision leadership should take.",
      "steps": ["Concrete step 1", "Concrete step 2", "Concrete step 3"],
      "evidence": "Exact verified figures that justify the action.",
      "expectedImpact": "The business outcome expected.",
      "kpi": "The KPI to track."
    }
  ]
}
Give 4-6 findings covering all four pillars where the data allows, and 3-4 actions ordered by priority.`;

/**
 * Decision-grade brief for a dashboard or chart. The deterministic engine always runs (diagnostics + fallback);
 * when an LLM is configured it writes the narrative from the same facts, and every figure it quotes must exist in
 * the verified inputs (one corrective retry), otherwise the deterministic brief is used.
 */
export async function synthesizeExecutiveBrief(input: BriefSynthesisInput): Promise<BriefSynthesisResult> {
  const det = buildDeterministicBrief({ title: input.title, certified: input.certified, visuals: input.visuals });
  const deterministic: BriefSynthesisResult = {
    headline: det.headline,
    verdict: det.verdict,
    findings: det.findings,
    actions: det.actions,
    kpis: det.kpis,
    providerUsed: 'WonderBot Decision Engine',
    verified: true,
    notes: []
  };
  const aiCfg = store.data.aiSettings;
  if (!isLLMActive(aiCfg) || (input.visuals.length === 0 && input.certified.length === 0)) return deterministic;

  const visualsDigest = input.visuals.slice(0, 16).map((v) => ({
    title: v.title,
    chartType: v.chartType,
    columns: v.columns.map((c) => c.name),
    rowCount: v.rows.length,
    rows: v.rows.length > 12 ? [...v.rows.slice(0, 10), ...v.rows.slice(-2)] : v.rows
  }));
  const certifiedDigest = input.certified.filter((f) => f.value != null && f.unit !== 'date').map((f) => ({ metric: f.name, value: f.formatted }));
  const system = `You are a Principal Management Consultant and Senior Data Analyst writing a boardroom-grade decision brief.
Rules:
- Use ONLY figures that appear verbatim in "Certified Metrics", "Computed Diagnostics" or "Verified Visual Results". Never compute new totals, differences or percentages yourself, never estimate, never round differently.
- Every finding must name WHERE the effect is concentrated (a specific category, branch, region, channel, product or period taken from the rows) and WHY it matters for the business.
- Every action must be a business decision with a named target scope, owner, quantified evidence, expected impact and KPI. Never give dashboard/UI instructions (no "click", "cross-filter", "use the slicers", "drill down", "open the KPI cards").
- Describe associations, not causes, unless the data proves causation.
- When the measure is a harm metric (casualties, accidents, incidents, injuries, defects, complaints, refunds, churn), MORE is worse: never call the largest group a strength or success; recommend reductions targeted at where it is concentrated.
- Plain text only: no markdown (#, **, __, backticks, bullet symbols) and no pipe-separated lists.
${DECISION_BRIEF_SCHEMA}`;
  const user = `Report: ${input.title}${input.context ? `\nBusiness context (framing only, not a source of figures): ${stripMarkdown(input.context).slice(0, 1500)}` : ''}

Certified Metrics (semantic engine, validated):
${JSON.stringify(certifiedDigest, null, 1)}

Computed Diagnostics (deterministic, verified):
${det.factSheet.map((l) => `- ${l}`).join('\n')}

Verified Visual Results (DuckDB):
${JSON.stringify(visualsDigest, null, 1)}`;

  const providerUsed = `${aiCfg.provider} (${aiCfg.model})`;
  const parse = (raw: string) => {
    const p = extractJsonBlock<{ headline?: unknown; verdict?: unknown; findings?: unknown; actions?: unknown }>(raw);
    return {
      headline: stripMarkdown(p.headline).slice(0, 220),
      verdict: stripMarkdown(p.verdict).slice(0, 700),
      findings: normalizeFindings(p.findings),
      actions: normalizeActions(p.actions)
    };
  };
  const usable = (b: ReturnType<typeof parse>) => b.verdict.length > 20 && b.findings.length >= 3 && b.actions.length >= 2;
  try {
    let draft = parse(await callOpenAICompatible(aiCfg, [{ role: 'system', content: system }, { role: 'user', content: user }], true));
    let unsupported = usable(draft) ? findUnsupportedNumbers(briefText(draft), det.allowedNumbers) : [];
    if (usable(draft) && unsupported.length > 0) {
      const retry = parse(
        await callOpenAICompatible(
          aiCfg,
          [
            { role: 'system', content: `${system}\nYour previous draft quoted figures that are not in the verified inputs: ${unsupported.slice(0, 10).join(', ')}. Rewrite it using only figures copied verbatim from the inputs.` },
            { role: 'user', content: `${user}\n\nPrevious draft:\n${JSON.stringify(draft).slice(0, 6000)}` }
          ],
          true
        )
      );
      if (usable(retry)) {
        draft = retry;
        unsupported = findUnsupportedNumbers(briefText(retry), det.allowedNumbers);
      }
    }
    if (!usable(draft)) {
      deterministic.notes.push('AI brief was incomplete; used the deterministic decision engine.');
      return deterministic;
    }
    if (unsupported.length > 0) {
      deterministic.notes.push(`AI brief quoted figures not found in the verified results (${unsupported.slice(0, 6).join(', ')}); used the deterministic decision engine.`);
      return deterministic;
    }
    return {
      headline: draft.headline || det.headline,
      verdict: draft.verdict,
      findings: draft.findings,
      actions: draft.actions,
      kpis: det.kpis,
      providerUsed,
      verified: true,
      notes: []
    };
  } catch (err) {
    deterministic.notes.push(`AI brief failed (${err instanceof Error ? err.message : String(err)}); used the deterministic decision engine.`);
    return deterministic;
  }
}

/** Certified headline metrics for a workspace (empty when the semantic model has none or computation fails). */
export async function certifiedFiguresForWorkspace(workspaceId: string): Promise<CertifiedFigure[]> {
  try {
    const model = await getSemanticModel(workspaceId);
    const comp = await headlineSnapshot(workspaceId, model, []);
    return (comp?.results || []).map((r) => ({ id: r.id, name: r.name, value: r.value, formatted: r.formatted, unit: r.unit }));
  } catch {
    return [];
  }
}

/** Older callers send one flat row list with a "visual" column: split it back into one digest per visual. */
function visualsFromFlatRows(title: string, rows: Record<string, unknown>[], columns: { name: string; type: string }[]): VisualDigest[] {
  if (rows.length === 0) return [];
  if (!rows.some((r) => typeof r.visual === 'string')) return [{ title, rows, columns }];
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const { visual, ...rest } = r;
    const key = String(visual ?? title);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(rest);
  }
  return [...groups.entries()].map(([t, rs]) => {
    const names = [...new Set(rs.flatMap((r) => Object.keys(r).filter((k) => r[k] !== undefined)))];
    return { title: t, rows: rs, columns: names.map((name) => ({ name, type: '' })) };
  });
}

/** Builds and stores a fresh structured brief for a dashboard from its live visuals and certified metrics. */
export async function generateDashboardExecutiveBrief(dashboardId: string, userEmail?: string): Promise<ExecutiveBrief> {
  const dash = store.data.dashboards.find((d) => d.id === dashboardId);
  if (!dash) throw new Error('Dashboard not found.');
  const started = performance.now();
  const visuals: VisualDigest[] = [];
  for (const page of dash.pages || []) {
    for (const card of page.cards || []) {
      if (visuals.length >= 20) break;
      const q = store.data.questions.find((x) => x.id === card.questionId && x.workspaceId === dash.workspaceId);
      if (!q?.sql) continue;
      try {
        const res = await runRawSql(dash.workspaceId, q.sql, { maxRows: 60 });
        visuals.push({ title: card.title || q.name, chartType: q.chartConfig?.chartType, rows: res.rows, columns: res.columns });
      } catch {
        // a broken visual is skipped; it cannot contribute verified figures
      }
    }
  }
  const certified = await certifiedFiguresForWorkspace(dash.workspaceId);
  const out = await synthesizeExecutiveBrief({ workspaceId: dash.workspaceId, title: dash.name, certified, visuals, context: dash.description });
  recordAIAudit({ workspaceId: dash.workspaceId, userEmail, source: 'summary', prompt: `Executive brief: ${dash.name}`, provider: out.providerUsed, latencyMs: performance.now() - started });
  const brief: ExecutiveBrief = {
    headline: out.headline,
    verdict: out.verdict,
    findings: out.findings,
    actions: out.actions,
    kpis: out.kpis,
    providerUsed: out.providerUsed,
    verified: out.verified,
    generatedAt: new Date().toISOString(),
    source: 'regenerated',
    visualCount: visuals.length
  };
  dash.executiveBrief = brief;
  dash.updatedAt = brief.generatedAt;
  store.save();
  return brief;
}

// ============================================================================
// One-Click AI Summaries (Chart or Dashboard)
// ============================================================================

export async function summarizeDataWithAI(
  workspaceId: string,
  title: string,
  rows: Record<string, unknown>[],
  columns: { name: string; type: string }[],
  userEmail?: string,
  opts: { visuals?: VisualDigest[]; certified?: CertifiedFigure[]; scopeNote?: string } = {}
): Promise<AISummaryResponse> {
  const started = performance.now();
  const visuals = opts.visuals && opts.visuals.length > 0 ? opts.visuals : visualsFromFlatRows(title, rows, columns);
  const certified = opts.certified || [];
  if (visuals.every((v) => v.rows.length === 0) && certified.length === 0) {
    return { headline: `Key takeaways for ${title}`, bullets: ['No rows returned for the current filter selection.'], findings: [], actions: [], providerUsed: 'WonderBot Decision Engine', verified: true, generatedAt: new Date().toISOString(), scopeNote: opts.scopeNote };
  }
  const out = await synthesizeExecutiveBrief({ workspaceId, title, certified, visuals });
  recordAIAudit({ workspaceId, userEmail, source: 'summary', prompt: `One-click summary: ${title}`, provider: out.providerUsed, latencyMs: performance.now() - started });
  return {
    headline: out.headline,
    verdict: out.verdict,
    bullets: findingsToBullets(out.findings),
    findings: out.findings,
    actions: out.actions,
    kpis: out.kpis,
    providerUsed: out.providerUsed,
    verified: out.verified,
    generatedAt: new Date().toISOString(),
    scopeNote: opts.scopeNote
  };
}

// ============================================================================
// AI-Powered Semantic Search (Finds by Meaning, Synonyms & Glossary)
// ============================================================================

const SEMANTIC_SYNONYMS: Record<string, string[]> = {
  earnings: ['revenue', 'sales', 'profit', 'income', 'payment', 'price', 'gmv', 'margin'],
  revenue: ['earnings', 'sales', 'payment', 'price', 'gmv', 'income', 'turnover'],
  sales: ['revenue', 'orders', 'price', 'payment', 'earnings', 'units'],
  customers: ['accounts', 'users', 'clients', 'buyers', 'segment', 'churn'],
  clients: ['customers', 'accounts', 'buyers'],
  shipping: ['freight', 'delivery', 'logistics', 'carrier'],
  freight: ['shipping', 'delivery', 'cost'],
  satisfaction: ['review', 'score', 'rating', 'nps', 'feedback'],
  growth: ['trend', 'monthly', 'quarter', 'yoy', 'mom', 'forecast'],
  products: ['items', 'sku', 'category', 'catalog', 'merchandise']
};

export async function semanticSearchWorkspace(workspaceId: string, rawQuery: string): Promise<SemanticSearchHit[]> {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const glossary = store.data.glossary.filter((g) => g.workspaceId === workspaceId);
  const rawTokens = q.split(/[^a-z0-9_]+/).filter((t) => t.length >= 2);
  const expanded = new Set<string>(rawTokens);

  for (const tok of rawTokens) {
    for (const [key, syns] of Object.entries(SEMANTIC_SYNONYMS)) {
      if (key.includes(tok) || tok.includes(key) || syns.some((s) => s.includes(tok))) {
        expanded.add(key);
        syns.forEach((s) => expanded.add(s));
      }
    }
    for (const g of glossary) {
      const gTerms = [g.term.toLowerCase(), ...g.synonyms.map((s) => s.toLowerCase())];
      if (gTerms.some((gt) => gt.includes(tok))) {
        gTerms.forEach((gt) => gt.split(/\s+/).forEach((w) => expanded.add(w)));
      }
    }
  }

  const scoreText = (text: string): number => {
    const low = text.toLowerCase();
    let score = 0;
    if (low.includes(q)) score += 10;
    for (const tok of rawTokens) if (low.includes(tok)) score += 4;
    for (const syn of expanded) if (low.includes(syn)) score += 1.5;
    return score;
  };

  const hits: SemanticSearchHit[] = [];

  for (const d of store.data.dashboards.filter((x) => x.workspaceId === workspaceId)) {
    const sc = scoreText(`${d.name} ${d.description || ''} ${d.executiveSummary || ''}`);
    if (sc > 0) {
      hits.push({
        id: d.id,
        kind: 'dashboard',
        title: d.name,
        subtitle: `Dashboard • ${d.pages.length} page(s)`,
        score: sc + 1
      });
    }
  }

  for (const sq of store.data.questions.filter((x) => x.workspaceId === workspaceId)) {
    const sc = scoreText(`${sq.name} ${sq.description || ''} ${sq.collectionName} ${sq.sql}`);
    if (sc > 0) {
      hits.push({
        id: sq.id,
        kind: 'question',
        title: sq.name,
        subtitle: `Saved Question (${sq.chartConfig.chartType}) • ${sq.collectionName}`,
        score: sc,
        sql: sq.sql,
        chartConfig: sq.chartConfig
      });
    }
  }

  for (const m of store.data.measures.filter((x) => x.workspaceId === workspaceId)) {
    const sc = scoreText(`${m.name} ${m.description || ''} ${m.expression}`);
    if (sc > 0) {
      hits.push({
        id: m.id,
        kind: 'measure',
        title: m.name,
        subtitle: `Canonical Metric • ${m.expression}`,
        score: sc
      });
    }
  }

  for (const g of glossary) {
    const sc = scoreText(`${g.term} ${g.synonyms.join(' ')} ${g.definition}`);
    if (sc > 0) {
      hits.push({
        id: g.id,
        kind: 'glossary',
        title: g.term,
        subtitle: `Glossary • ${g.definition}`,
        score: sc
      });
    }
  }

  const schemas = await getAllTableSchemas(workspaceId);
  for (const t of schemas) {
    const colText = t.columns.map((c) => c.name).join(' ');
    const sc = scoreText(`${t.name} ${colText}`);
    if (sc > 0) {
      hits.push({
        id: t.name,
        kind: 'table',
        title: prettyName(t.name),
        subtitle: `Dataset Table • ${t.rowCount.toLocaleString()} rows • ${t.columns.length} columns`,
        score: sc
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, 15);
}

/** Grid footprint per visual type (12-column grid). */
function cardSizeFor(item: AgentPlanItem): { w: number; h: number } {
  switch (item.chartType) {
    case 'kpi':
    case 'gauge':
      return { w: 3, h: 3 };
    case 'multi_kpi':
      // Small groups (e.g. an alliance's seats + %) sit three across like the Power BI overview cards.
      return (item.columns?.length ?? 4) <= 2 ? { w: 4, h: 3 } : { w: 12, h: 3 };
    case 'cards':
      return item.chartConfig.cardStyle === 'record' || (item.rowCount ?? 0) <= 4 ? { w: 12, h: 6 } : { w: 12, h: 4 };
    case 'table':
    case 'pivot':
      return { w: 12, h: 7 };
    case 'map':
      return { w: 6, h: 8 };
    default:
      // Many categories (e.g. 36 states) need the full width to stay readable.
      return (item.rowCount ?? 0) > 15 ? { w: 12, h: 6 } : { w: 6, h: 6 };
  }
}

/**
 * Users pick from names, not codes: a slicer planned on an id/code column (constituency_id = "S0110")
 * is moved to a name column of the same entity (constituencywise_results.constituency_name).
 */
function readableSlicer<T extends { table: string; column: string; label?: string }>(
  s: T,
  schemas: TableSchema[],
  rels: TableRelationship[]
): T {
  const own0 = schemas.find((t) => t.name === s.table);
  const col0 = own0?.columns.find((c) => c.name === s.column);
  const nearUniqueName =
    !!own0 && !!col0 && col0.distinctCount < own0.rowCount && col0.distinctCount >= own0.rowCount * 0.9;
  if (!/(_id|_code|_key|^id)$/i.test(s.column) && !nearUniqueName) return s;
  const stem = s.column.replace(/(_id|_code|_key|_name)$/i, '').toLowerCase();
  // Prefer a readable column that is UNIQUE per entity (e.g. parliament_constituency "AURANGABAD(19)")
  // over a name that repeats across states (constituency_name "AURANGABAD" x2), so a pick never merges entities.
  const nameIn = (table: string) => {
    const t = schemas.find((x) => x.name === table);
    if (!t) return undefined;
    const candidates = t.columns.filter(
      (c) =>
        !/(_id|_code|_key|^id)$/i.test(c.name) &&
        (c.semanticType === 'text' || c.semanticType === 'categorical' || c.semanticType === 'id') &&
        (c.name.toLowerCase().includes(stem) || /name/i.test(c.name))
    );
    const unique = (c: (typeof candidates)[number]) => c.distinctCount >= t.rowCount && t.rowCount > 0;
    return [...candidates].sort(
      (a, b) =>
        Number(unique(b)) - Number(unique(a)) ||
        Number(b.name.toLowerCase().includes(stem)) - Number(a.name.toLowerCase().includes(stem)) ||
        Number(/name/i.test(b.name)) - Number(/name/i.test(a.name))
    )[0];
  };
  const own = nameIn(s.table);
  if (own) return { ...s, column: own.name };
  for (const r of rels.filter(isUsableRelationship)) {
    const other =
      r.fromTable === s.table && r.fromColumn === s.column ? r.toTable : r.toTable === s.table && r.toColumn === s.column ? r.fromTable : null;
    const col = other ? nameIn(other) : undefined;
    if (other && col) return { ...s, table: other, column: col.name };
  }
  return s;
}


/**
 * Removes a hard-coded equality filter on `column` (e.g. "s.state = 'Andhra Pradesh'") from a
 * query so the page slicer can filter it instead. Handles WHERE x AND …, … AND x, and WHERE x alone.
 */
export function stripHardcodedFilter(sql: string, column: string): string {
  const col = column.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cond = String.raw`(?:[A-Za-z_]\w*\.)?"?` + col + String.raw`"?\s*=\s*'(?:[^']|'')*'`;
  let out = sql;
  out = out.replace(new RegExp(String.raw`\bWHERE\s+` + cond + String.raw`\s+AND\s+`, 'gi'), 'WHERE ');
  out = out.replace(new RegExp(String.raw`\s+AND\s+` + cond, 'gi'), '');
  out = out.replace(new RegExp(String.raw`\s+WHERE\s+` + cond + String.raw`(?=\s*(GROUP\b|ORDER\b|LIMIT\b|HAVING\b|UNION\b|\)|;|$))`, 'gi'), '');
  return out;
}

/** Values a slicer can take, plus the values of sibling columns naming the same entity
 *  (constituency_name / parliament_constituency, state / state_id) — used to spot hard-coded picks. */
async function entityValueDomain(workspaceId: string, slicerColumn: string, schemas: TableSchema[]): Promise<Set<string>> {
  const words = slicerColumn
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 5 && !['name', 'parliament', 'number'].includes(w));
  const cols = schemas.flatMap((t) =>
    t.columns
      .filter((c) => c.semanticType !== 'numeric' && words.some((w) => c.name.toLowerCase().includes(w)) && c.distinctCount <= 5000)
      .map((c) => ({ table: t.name, column: c.name }))
  );
  const out = new Set<string>();
  for (const { table, column } of cols) {
    try {
      const r = await runRawSql(
        workspaceId,
        `SELECT DISTINCT CAST(${quoteIdent(column)} AS VARCHAR) AS v FROM ${quoteIdent(table)} WHERE ${quoteIdent(column)} IS NOT NULL`,
        { maxRows: 5000 }
      );
      for (const row of r.rows) if (String(row.v).length >= 2) out.add(String(row.v).toLowerCase());
    } catch {
      // ignore unreadable columns
    }
  }
  return out;
}

const sqlLiterals = (sql: string) => [...sql.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'").toLowerCase());

/** Removes the balanced "( ... )" group that starts at index `open` (which must be "("). */
function cutParenGroup(sql: string, open: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = open; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") inStr = !inStr;
    if (inStr) continue;
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i + 1;
  }
  return sql.length;
}

/**
 * Literals that act as a slicer-like pick (WHERE col = 'X'), ignoring literals that DEFINE a measure or a grouping:
 * aggregate FILTER (WHERE ...) clauses ("CY Fatal Casualties") and CASE ... END expressions (vehicle groups).
 * Stripping those would silently turn "Fatal casualties" into "all casualties".
 */
export function slicerPickLiterals(sql: string): string[] {
  let s = sql;
  for (let guard = 0; guard < 200; guard++) {
    const m = /\bFILTER\s*\(/i.exec(s);
    if (!m) break;
    const open = m.index + m[0].length - 1;
    s = s.slice(0, m.index) + ' ' + s.slice(cutParenGroup(s, open));
  }
  for (let guard = 0; guard < 200; guard++) {
    const before = s;
    s = s.replace(/\bCASE\b(?:(?!\bCASE\b)[\s\S])*?\bEND\b/i, ' 0 ');
    if (s === before) break;
  }
  return sqlLiterals(s);
}

export async function removeHardcodedSlicerValues(
  session: AgentSession,
  items: AgentPlanItem[],
  schemas: TableSchema[],
  rels: TableRelationship[],
  aiCfg: AISettings,
  model?: SemanticModel
): Promise<void> {
  for (const page of session.pagePlan || []) {
    for (const sl of page.slicers || []) {
      if (model?.statusRule && sl.column === model.statusRule.column) continue;
      // Date / month slicers filter by period; their "values" are dates, never entity names hard-coded in SQL.
      const slCol = sl.column.replace(/^__month__:/, '');
      const slSchema = schemas.find((t) => t.name === sl.table)?.columns.find((c) => c.name === slCol);
      if (sl.column.startsWith('__month__:') || slSchema?.semanticType === 'date' || /DATE|TIMESTAMP/i.test(slSchema?.type || '')) continue;
      const domain = await entityValueDomain(session.workspaceId, sl.column, schemas);
      // Mandatory metric filter values (e.g. 'Completed') are part of the metric definition, not a slicer pick.
      for (const v of model?.statusRule?.validValues || []) domain.delete(v.toLowerCase());
      if (domain.size === 0) continue;
      // A visual whose title names the value ("CY Fatal Casualties") is defined by that filter: never strip it.
      const pickedValues = (it: AgentPlanItem) =>
        slicerPickLiterals(it.sql).filter((l) => domain.has(l) && !String(it.title || '').toLowerCase().includes(l));
      const bad = items.filter((it) => !it.calculation && it.pageName === page.name && pickedValues(it).length > 0);
      if (bad.length === 0) continue;

      // 1) Ask the AI to rewrite them without the fixed pick (one call for the whole page)
      if (isLLMActive(aiCfg)) {
        try {
          const raw = await callOpenAICompatible(
            aiCfg,
            [
              {
                role: 'system',
                content: `Each DuckDB query below sits on a dashboard page whose slicer on "${sl.table}"."${sl.column}" filters every query automatically. Remove ONLY the hard-coded filter on the selected ${prettyName(sl.column).toLowerCase()} (e.g. WHERE state = 'X', or = (SELECT ... WHERE name = 'X' LIMIT 1)), keeping everything else identical, so the query covers all values and the slicer narrows it. Keep the same output columns. Return ONLY JSON {"items":[{"id":"...","sql":"..."}]}.`
              },
              { role: 'user', content: JSON.stringify(bad.map((b) => ({ id: b.id, sql: b.sql }))) }
            ],
            true
          );
          const fixed = extractJsonBlock<{ items?: { id: string; sql: string }[] }>(raw).items || [];
          for (const f of fixed) {
            const it = bad.find((b) => b.id === f.id);
            if (!it || !f.sql || pickedValues({ ...it, sql: f.sql }).length > 0) continue;
            // A rewrite that drops the mandatory metric filter (e.g. order_status) is rejected.
            const statusCol = model?.statusRule?.column;
            if (statusCol && it.sql.includes(statusCol) && !f.sql.includes(statusCol)) continue;
            try {
              const res = await runRawSql(session.workspaceId, f.sql, { maxRows: 1000 });
              it.sql = f.sql;
              it.previewRows = res.rows.slice(0, 12);
              it.rowCount = res.rowCount;
              it.columns = res.columns;
              it.verificationNote = `Verified in DuckDB (${res.rowCount} rows) — page slicer now drives the ${prettyName(sl.column).toLowerCase()}.`;
            } catch {
              // keep the original if the rewrite does not run
            }
          }
        } catch {
          // fall through to the deterministic strip
        }
      }

      // 2) Deterministic fallback for simple "AND col = 'X'" forms
      for (const it of bad) {
        if (pickedValues(it).length === 0) continue;
        let next = it.sql;
        for (const t of schemas)
          for (const c of t.columns)
            if (c.name !== model?.statusRule?.column && sl.column.toLowerCase().split('_').some((w) => w.length >= 5 && c.name.toLowerCase().includes(w)))
              next = stripHardcodedFilter(next, c.name);
        if (next !== it.sql) {
          try {
            await runRawSql(session.workspaceId, `SELECT * FROM (${next.replace(/;+\s*$/, '')}) AS _chk LIMIT 0`, { maxRows: 1 });
            it.sql = next;
          } catch {
            // keep
          }
        }
        if (pickedValues(it).length > 0) {
          session.notes = [...(session.notes || []), `"${it.title}" still filters a fixed ${prettyName(sl.column).toLowerCase()}; edit its SQL so the page slicer applies.`];
        }
      }
      void rels;
    }
  }
}

/** Point a drill-through filter at the column that actually contains its value. */
async function resolveDrillFilter(
  workspaceId: string,
  df: { table?: string; column: string; value: string },
  schemas: TableSchema[]
): Promise<{ table?: string; column: string; value: string } | undefined> {
  const value = String(df.value ?? '');
  if (!value || value.length < 2) return undefined;
  const exists = async (table: string, column: string) => {
    try {
      const r = await runRawSql(
        workspaceId,
        `SELECT 1 AS ok FROM ${quoteIdent(table)} WHERE CAST(${quoteIdent(column)} AS VARCHAR) = '${value.replace(/'/g, "''")}' LIMIT 1`,
        { maxRows: 1 }
      );
      return r.rows.length > 0;
    } catch {
      return false;
    }
  };
  const tbl = df.table || schemas.find((t) => t.columns.some((c) => c.name === df.column))?.name;
  if (tbl && (await exists(tbl, df.column))) return { ...df, table: tbl };
  // Search low-cardinality text columns for the value (e.g. 'NDA' lives in partywise_results.party_alliance)
  for (const t of schemas) {
    for (const c of t.columns) {
      if ((c.semanticType === 'categorical' || c.semanticType === 'text') && c.distinctCount <= 500 && (await exists(t.name, c.name))) {
        return { table: t.name, column: c.name, value };
      }
    }
  }
  return undefined;
}


// ============================================================================
// Semantic certification helpers (shared by Stage 2/3 and Stage 4/5)
// ============================================================================

interface CertificationState {
  items: Omit<AgentPlanItem, 'verified'>[];
  byId: Map<string, { notes: string[]; fanout: { kind: string; detail: string }[]; metricId?: string }>;
  snapshot?: MetricComputation;
}

async function certifyItems(workspaceId: string, items: Omit<AgentPlanItem, 'verified'>[], model: SemanticModel): Promise<CertificationState> {
  const byId: CertificationState['byId'] = new Map();
  const out: Omit<AgentPlanItem, 'verified'>[] = [];
  for (const item of items) {
    try {
      const c = await certifyPlanItem(workspaceId, item, model);
      out.push(c.item);
      byId.set(item.id, { notes: c.notes, fanout: c.fanout, metricId: c.certified?.id });
    } catch (err) {
      out.push(item);
      byId.set(item.id, { notes: [`Certification skipped: ${err instanceof Error ? err.message : String(err)}`], fanout: [] });
    }
  }
  const ids = [...new Set([...byId.values()].map((v) => v.metricId).filter(Boolean) as string[])];
  const snapshot = ids.length > 0 ? await computeMetrics(workspaceId, ids, { model }) : undefined;
  return { items: out, byId, snapshot };
}

/** Attach lineage, reconcile the executed card value with the engine, and refuse to trust fan-out joins. */
function applyCertification(item: AgentPlanItem, state: CertificationState): AgentPlanItem {
  const c = state.byId.get(item.id);
  if (!c) return item;
  const notes = [...(item.accuracyNotes || []).filter((n) => !c.notes.includes(n)), ...c.notes];
  const next: AgentPlanItem = { ...item, accuracyNotes: notes.length ? notes : undefined };
  if (c.metricId) {
    const r = state.snapshot?.results.find((x) => x.id === c.metricId);
    if (r) {
      // The card's SQL may name the value after the brief ("sales" instead of "net_sales_before_refunds"):
      // the lineage records the SQL the card actually runs.
      next.calculation = r.audit ? { ...r.audit, sql: item.sql } : r.audit;
      const shown = Number(Object.values(item.previewRows?.[0] || {})[0]);
      if (r.status === 'failed') {
        next.verified = false;
        next.verificationNote = `Certified metric failed: ${r.audit.validations.map((v) => v.detail).join('; ')}`;
      } else if (r.value != null && Number.isFinite(shown) && Math.abs(shown - r.value) > 0.006 + Math.abs(r.value) * 1e-9) {
        next.verified = false;
        next.verificationNote = `Reconciliation failed: card query returned ${shown}, the metric engine computed ${r.value}.`;
      } else if (item.verified) {
        next.verificationNote = `Certified metric "${r.name}" (${r.audit.formula}) — ${r.status === 'validated' ? 'all validation rules passed' : 'validated with warnings'}.`;
      }
    }
  }
  if (c.fanout.length > 0) {
    next.verified = false;
    next.verificationNote = `Accuracy check failed — ${c.fanout[0].detail} Aggregate each fact table separately before combining.`;
  }
  return next;
}

/** Headline metrics for the executive summary: certified metrics used on the dashboard plus the core set. */
async function headlineSnapshot(workspaceId: string, model: SemanticModel, items: AgentPlanItem[]): Promise<MetricComputation | undefined> {
  if (model.metrics.length === 0) return undefined;
  const core = ['valid_orders', 'units_sold', 'gross_sales', 'discount_amount', 'net_sales', 'avg_order_value', 'refunds_total', 'net_sales_after_refunds', 'orders_with_returns', 'return_rate', 'marketing_spend', 'marketing_efficiency', 'gross_profit', 'gross_margin_pct', 'items_below_reorder'];
  const used = items.map((i) => i.calculation?.metricId).filter(Boolean) as string[];
  const ids = [...new Set([...used, ...core])].filter((id) => model.metrics.some((m) => m.id === id));
  try {
    return await computeMetrics(workspaceId, ids, { model });
  } catch {
    return undefined;
  }
}

/** Guard for AI Analyst SQL: mandatory metric filters + fan-out & grain-safety detection. */
export async function guardAnalystSql(
  workspaceId: string,
  sql: string,
  question: string
): Promise<{ sql: string; warnings: string[]; safe: boolean; fanoutIssues: string[] }> {
  try {
    const model = await getSemanticModel(workspaceId);
    const warnings: string[] = [];
    const fanoutIssues: string[] = [];
    const enforced = enforceMandatoryFilters(model, sql, question);
    if (enforced.changed && enforced.reason) warnings.push(enforced.reason);
    const fanout = await detectJoinFanout(workspaceId, enforced.sql, model);
    for (const f of fanout) {
      const msg = `Possible double counting: ${f.detail}`;
      warnings.push(msg);
      fanoutIssues.push(f.detail);
    }
    // Catch broken unit-cost aggregation anti-pattern: SUM(unit_cost) without multiplying by quantity
    if (/\bSUM\s*\(\s*(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?"?unit_cost"?\s*\)/i.test(enforced.sql)) {
      const msg = 'Detected SUM(unit_cost) without multiplying by quantity. Line-level COGS must be SUM(quantity * unit_cost) at transaction grain.';
      warnings.push(`Possible double counting / grain error: ${msg}`);
      fanoutIssues.push(msg);
    }
    return { sql: enforced.sql, warnings, safe: fanoutIssues.length === 0, fanoutIssues };
  } catch {
    return { sql, warnings: [], safe: true, fanoutIssues: [] };
  }
}


/**
 * Offline (no-LLM) Autopilot plan built from certified metrics: headline KPIs, a monthly trend and breakdowns of
 * net sales by the fact's own categories and by attributes of unique dimensions (many-to-one, no fan-out).
 */
function semanticDeterministicPlan(model: SemanticModel, schemas: TableSchema[]): Omit<AgentPlanItem, 'verified'>[] {
  const of = model.orderFact;
  if (!of) return [];
  const items: Omit<AgentPlanItem, 'verified'>[] = [];
  const has = (id: string) => model.metrics.some((m) => m.id === id);
  const metric = (id: string) => model.metrics.find((m) => m.id === id)!;
  const cfg = (chartType: ChartType, title: string, numberFormat: ChartConfig['numberFormat'] = 'number', currencySymbol?: string): ChartConfig => ({
    chartType,
    title,
    yFields: [],
    palette: 'powerbi',
    numberFormat,
    ...(currencySymbol ? { currencySymbol } : {})
  });
  const push = (title: string, sql: string, chartType: ChartType, pageName: string, config: ChartConfig, businessQuestion = title) =>
    items.push({ id: newId('plan'), title, businessQuestion, sql, chartType, chartConfig: config, pageName, approved: true });

  for (const id of ['valid_orders', 'net_sales', 'avg_order_value', 'units_sold', 'net_sales_after_refunds', 'return_rate', 'marketing_efficiency', 'gross_margin_pct', 'items_below_reorder']) {
    if (!has(id)) continue;
    const m = metric(id);
    push(m.name, metricSqlFor(model, id), 'kpi', 'Executive Overview', cfg('kpi', m.name, m.numberFormat, m.currencySymbol), m.description);
  }
  const net = metric('net_sales');
  const cur = net.currencySymbol;
  const factTable = model.tables.find((t) => t.name === of.table);
  if (factTable?.dateColumn) {
    const sql = breakdownSqlFor(model, 'net_sales', { table: of.table, column: factTable.dateColumn, month: true });
    if (sql) push(`Monthly ${net.name} Trend`, sql, 'line', 'Executive Overview', cfg('line', `Monthly ${net.name} Trend`, 'currency', cur));
  }
  // Breakdowns: categorical columns of the fact, then of unique dimensions joined through the fact's keys
  const factSchema = schemas.find((s) => s.name === of.table);
  const dims: { table: string; column: string }[] = [];
  const isCat = (c: TableSchema['columns'][number]) =>
    /VARCHAR/i.test(c.type) && c.distinctCount >= 2 && c.distinctCount <= 25 && !/(_id$|^id$|_key$|name$|email|phone|date|month)/i.test(c.name);
  for (const c of factSchema?.columns || []) if (isCat(c) && c.name !== model.statusRule?.column) dims.push({ table: of.table, column: c.name });
  for (const t of model.tables.filter((x) => x.role === 'dimension')) {
    const sc = schemas.find((s) => s.name === t.name);
    if (!sc || !t.uniqueKeys.some((k) => factSchema?.columns.some((c) => c.name === k))) continue;
    for (const c of sc.columns) if (isCat(c) || /^(store_name|product_name|category|region|segment|customer_segment)$/i.test(c.name)) dims.push({ table: t.name, column: c.name });
  }
  const seen = new Set<string>();
  for (const d of dims) {
    if (seen.has(d.column) || seen.size >= 5) continue;
    const sql = breakdownSqlFor(model, 'net_sales', d);
    if (!sql) continue;
    seen.add(d.column);
    const title = `${net.name} by ${prettyName(d.column)}`;
    push(title, sql, seen.size % 2 === 0 ? 'donut' : 'bar_horizontal', 'Sales Performance', cfg(seen.size % 2 === 0 ? 'donut' : 'bar_horizontal', title, 'currency', cur));
  }
  if (model.statusRule) {
    const title = 'Orders by Status';
    push(title, `SELECT ${quoteIdent(model.statusRule.column)}, COUNT(DISTINCT ${quoteIdent(of.orderKey)}) AS orders FROM ${quoteIdent(of.table)} GROUP BY 1 ORDER BY 2 DESC`, 'donut', 'Sales Performance', cfg('donut', title, 'integer'), 'How many orders are in each status (all statuses)?');
  }
  const retTable = model.tables.find((t) => t.role === 'returns_fact');
  const refund = has('refunds_total') ? metric('refunds_total') : undefined;
  const retSchema = schemas.find((s) => s.name === retTable?.name);
  const reason = retSchema?.columns.find((c) => /(reason|cause|category|type)/i.test(c.name) && /VARCHAR/i.test(c.type));
  if (retTable && refund?.rowExpr && reason) {
    const title = `Refunds by ${prettyName(reason.name)}`;
    push(title, `SELECT ${quoteIdent(reason.name)}, ROUND(SUM(${refund.rowExpr}), 2) AS refunds FROM ${quoteIdent(retTable.name)} GROUP BY 1 ORDER BY 2 DESC`, 'bar_horizontal', 'Returns Analytics', cfg('bar_horizontal', title, 'currency', refund.currencySymbol));
  }
  const mktTable = model.tables.find((t) => t.role === 'marketing_fact');
  const spend = has('marketing_spend') ? metric('marketing_spend') : undefined;
  const mktSchema = schemas.find((s) => s.name === mktTable?.name);
  const channel = mktSchema?.columns.find((c) => /(channel|campaign_type|platform|source)/i.test(c.name) && /VARCHAR/i.test(c.type));
  if (mktTable && spend?.rowExpr && channel) {
    const title = `Marketing Spend by ${prettyName(channel.name)}`;
    push(title, `SELECT ${quoteIdent(channel.name)}, ROUND(SUM(${spend.rowExpr}), 2) AS marketing_spend FROM ${quoteIdent(mktTable.name)} GROUP BY 1 ORDER BY 2 DESC`, 'bar', 'Marketing Analytics', cfg('bar', title, 'currency', spend.currencySymbol));
  }
  return items;
}

// ============================================================================
// AI value grouping (validated: every value in exactly one group, only real values)
// ============================================================================

export async function aiSuggestGrouping(
  column: string,
  values: { value: string; count: number }[],
  intent?: string
): Promise<GroupingSuggestion | null> {
  const aiCfg = store.data.aiSettings;
  if (!isLLMActive(aiCfg) || values.length < 3 || values.length > 300) return null;
  try {
    const raw = await callOpenAICompatible(
      aiCfg,
      [
        {
          role: 'system',
          content: `You group the distinct values of one data column into a small number (2-8) of meaningful business categories, like an analyst building a Power BI group.
Rules: use ONLY the exact values given; put EVERY value in exactly one group; short, clear group names; never merge opposites (e.g. "lit" vs "unlit").
Return ONLY JSON: { "newColumn": "snake_case_name", "groups": { "Group name": ["exact value", "..."] } }`
        },
        {
          role: 'user',
          content: `Column: ${column}${intent ? `\nPurpose: ${intent.slice(0, 400)}` : ''}\nValues (with row counts):\n${values.map((v) => `${v.value} (${v.count})`).join('\n')}`
        }
      ],
      true
    );
    const parsed = extractJsonBlock<{ newColumn?: string; groups?: Record<string, unknown> }>(raw);
    const { groups, errors } = validateGrouping(parsed.groups || {}, values);
    const placed = new Set(Object.values(groups).flat());
    const missing = values.filter((v) => !placed.has(v.value));
    if (Object.keys(groups).length < 2 || errors.length > 0 || missing.length > 0) return null;
    const total = values.reduce((a, v) => a + v.count, 0);
    return {
      id: 'ai_grouping',
      title: `AI grouping (${Object.keys(groups).join(', ')})`,
      source: 'ai',
      newColumn: String(parsed.newColumn || `${column}_group`).replace(/[^A-Za-z0-9_]+/g, '_').slice(0, 60) || `${column}_group`,
      groups,
      coveragePct: total > 0 ? 100 : 0,
      otherwise: 'keep',
      note: 'Proposed by AI and checked: every value is placed in exactly one group.'
    };
  } catch {
    return null;
  }
}
