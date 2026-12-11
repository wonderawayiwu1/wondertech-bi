import { buildHeatmapSpec, HEATMAP_INLINE_JS } from './heatmapSpec.js';
import { buildOfflineSqlData, offlineSqlEngineTags } from './offlineSqlExport.js';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import * as XLSXNamespace from 'xlsx';
const XLSX = (XLSXNamespace as unknown as { default?: typeof XLSXNamespace }).default || XLSXNamespace;
import type { Dashboard, DashboardPage, SavedQuestion, BrandingSettings } from '@wondertech/shared';
import { COLOR_PALETTES } from '@wondertech/shared';
import { store, newId, getUploadsDir } from './store.js';
import { runRawSql, getAllTableSchemas, quoteIdent, executeStatement, isUsableRelationship, pickFactTable, measureAggregation } from './duckdb.js';
import { runDashboardFilteredSql } from './queryEngine.js';
import { selectSmartWorkspaceSlicers } from './aiAnalyst.js';
import {
  EXECUTIVE_BRIEF_EXPORT_CSS,
  EXECUTIVE_BRIEF_EXPORT_JS,
  renderExecutiveBriefExportHtml,
  resolveExportBrief
} from './executiveBriefExportHtml.js';
import { briefBundleScriptTag, briefMountData, scriptJson } from './briefStandaloneEmbed.js';
import { dashboardBundleScriptTag, geoManifestFor } from './dashboardStandaloneEmbed.js';

let cachedEchartsBundle: string | null = null;

const __exporterDir = path.dirname(fileURLToPath(import.meta.url));
const EXPORTER_REPO_ROOT = path.resolve(__exporterDir, '../../..');

function getInlineEchartsJs(): string {
  if (cachedEchartsBundle) return cachedEchartsBundle;
  const candidates = [
    path.join(EXPORTER_REPO_ROOT, 'node_modules/echarts/dist/echarts.min.js'),
    path.resolve(process.cwd(), '../../node_modules/echarts/dist/echarts.min.js'),
    path.resolve(process.cwd(), 'node_modules/echarts/dist/echarts.min.js'),
    path.join(EXPORTER_REPO_ROOT, 'apps/web/node_modules/echarts/dist/echarts.min.js')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      cachedEchartsBundle = fs.readFileSync(p, 'utf-8');
      return cachedEchartsBundle;
    }
  }
  return '';
}

function encryptPayloadAES256(plainJson: string, password: string): {
  salt: string;
  iv: string;
  ciphertext: string;
} {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plainJson, 'utf-8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([enc, tag]);
  return {
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ciphertext: combined.toString('base64')
  };
}

interface OfflineCardPayload {
  cardId: string;
  title: string;
  subtitle?: string;
  chartConfig: SavedQuestion['chartConfig'];
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  /** Exact DuckDB-verified rows pre-computed per slicer value (sl.column -> value -> rows) for 100% accurate offline filtering! */
  bySlicer?: Record<string, Record<string, Record<string, unknown>[]>>;
  aiInsight?: string;
  sql: string;
  w: number;
  h: number;
}

interface OfflineDashboardBundle {
  /** Tables + schema for exact offline filtering with the embedded DuckDB-WASM engine. */
  sqlData?: import('./offlineSqlExport.js').OfflineSqlDataPayload;
  exportedAt: string;
  branding: BrandingSettings;
  dashboard: Dashboard;
  totalSourceRows: number;
  cubeMode: 'granular' | 'olap_cube';
  cubeRows: Record<string, unknown>[];
  slicerOptions: Record<string, string[]>;
  cardData: Record<string, OfflineCardPayload>;
  geoMaps: Record<string, unknown>;
  palettes: typeof COLOR_PALETTES;
  /** Saved questions behind the cards (titles, subtitles, calculation lineage) for the React dashboard. */
  questions?: SavedQuestion[];
  /** Manifest entries for the embedded map packs. */
  geoManifest?: { id: string; file: string; regions: string[] }[];
  /** Cities placed on maps (subset of public/geo/cities.json: only the matched ones). */
  geoCities?: { cities: [string, string, string, number, number, number][]; packByCountry: Record<string, string> };
}

type CityRow = [string, string, string, number, number, number];

/**
 * Cities for map visuals in an offline export: for every card with a column of city names (same matching as the
 * app: the country most values belong to, then that country's most populous city of each name), embed only those
 * cities plus the country's map pack id. The full index (public/geo/cities.json, GeoNames CC BY 4.0) stays out.
 */
function collectInlineCities(cardData: Record<string, OfflineCardPayload>): { geoCities?: OfflineDashboardBundle['geoCities']; packIds: string[] } {
  const file = [path.join(EXPORTER_REPO_ROOT, 'apps/web/public/geo/cities.json'), path.join(EXPORTER_REPO_ROOT, 'apps/web/dist/geo/cities.json')].find((f) => fs.existsSync(f));
  if (!file) return { packIds: [] };
  let idx: { cities: CityRow[]; packByCountry: Record<string, string> };
  try {
    idx = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { packIds: [] };
  }
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');
  const byName = new Map<string, CityRow[]>();
  for (const c of idx.cities) {
    for (const n of new Set([c[0], ...(c[1] ? c[1].split('|') : [])].map(norm))) {
      if (!n) continue;
      const list = byName.get(n);
      if (list) list.push(c);
      else byName.set(n, [c]);
    }
  }
  const chosen = new Set<CityRow>();
  const ccs = new Set<string>();
  for (const card of Object.values(cardData)) {
    const textCols = card.columns.filter((col) => !/(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC)/i.test(col.type)).map((col) => col.name);
    for (const tc of textCols) {
      const distinct = [...new Set(card.rows.map((r) => String(r[tc] ?? '').trim()).filter(Boolean))];
      if (distinct.length < 2) continue;
      const votes = new Map<string, number>();
      for (const v of distinct) for (const cc of new Set((byName.get(norm(v)) || []).map((c) => c[2]))) votes.set(cc, (votes.get(cc) || 0) + 1);
      const cc = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!cc) continue;
      const hits = distinct.map((v) => (byName.get(norm(v)) || []).filter((c) => c[2] === cc).sort((a, b) => b[5] - a[5])[0]).filter(Boolean) as CityRow[];
      if (hits.length < 2 || hits.length / distinct.length < 0.4) continue;
      hits.forEach((h) => chosen.add(h));
      ccs.add(cc);
    }
  }
  if (!chosen.size) return { packIds: [] };
  const packByCountry = Object.fromEntries([...ccs].filter((cc) => idx.packByCountry[cc]).map((cc) => [cc, idx.packByCountry[cc]]));
  return { geoCities: { cities: [...chosen], packByCountry }, packIds: [...new Set([...Object.values(packByCountry), 'world_countries'])] };
}

/** Load any GeoJSON map packs referenced by map cards (or auto-matched by region names) so maps work 100% offline! */
function collectInlineGeoMaps(cardData: Record<string, OfflineCardPayload>, extraPackIds: string[] = []): Record<string, unknown> {
  const geoDirCandidates = [
    path.join(EXPORTER_REPO_ROOT, 'apps/web/public/geo'),
    path.join(EXPORTER_REPO_ROOT, 'apps/web/dist/geo')
  ];
  const geoDir = geoDirCandidates.find((d) => fs.existsSync(path.join(d, 'manifest.json')));
  if (!geoDir) return {};

  // Every card whose data names regions gets its map pack, not only cards that are maps at export time:
  // the offline report lets the reader switch any visual to "map", and that must work without a server.
  const allCards = Object.values(cardData);
  const mapCards = allCards.filter((c) => c.chartConfig.chartType === 'map');
  const otherCards = allCards.filter((c) => c.chartConfig.chartType !== 'map');
  if (allCards.length === 0 && extraPackIds.length === 0) return {};

  let manifest: { maps?: { id: string; file: string; regions: string[] }[] } = {};
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(geoDir, 'manifest.json'), 'utf8'));
  } catch {
    return {};
  }
  const packs = manifest.maps || [];
  const US_CODES: Record<string, string> = {
    al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california',
    co: 'colorado', ct: 'connecticut', de: 'delaware', dc: 'districtofcolumbia', fl: 'florida',
    ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana',
    ia: 'iowa', ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine',
    md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi',
    mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'newhampshire',
    nj: 'newjersey', nm: 'newmexico', ny: 'newyork', nc: 'northcarolina', nd: 'northdakota',
    oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhodeisland',
    sc: 'southcarolina', sd: 'southdakota', tn: 'tennessee', tx: 'texas', ut: 'utah',
    vt: 'vermont', va: 'virginia', wa: 'washington', wv: 'westvirginia', wi: 'wisconsin',
    wy: 'wyoming', pr: 'puertorico'
  };
  const CA_CODES: Record<string, string> = {
    ab: 'alberta', bc: 'britishcolumbia', mb: 'manitoba', nb: 'newbrunswick',
    nl: 'newfoundlandandlabrador', ns: 'novascotia', nt: 'northwestterritories',
    nu: 'nunavut', on: 'ontario', pe: 'princeedwardisland', qc: 'quebec', sk: 'saskatchewan', yt: 'yukon'
  };
  const AU_CODES: Record<string, string> = {
    nsw: 'newsouthwales', vic: 'victoria', qld: 'queensland', wa: 'westernaustralia',
    sa: 'southaustralia', tas: 'tasmania', nt: 'northernterritory', act: 'australiancapitalterritory'
  };
  const normForPack = (s: string, packId = '') => {
    const base = s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');
    if (packId.includes('united_states') && US_CODES[base]) return US_CODES[base];
    if (packId.includes('canada') && CA_CODES[base]) return CA_CODES[base];
    if (packId.includes('australia') && AU_CODES[base]) return AU_CODES[base];
    return base;
  };
  // Country maps under city bubbles come first, so the 8-pack cap never drops them.
  const neededIds = new Set<string>(extraPackIds.filter((id) => packs.some((p) => p.id === id)));
  const regionSets = new Map(packs.map((p) => [p.id, new Set(p.regions.map((r) => normForPack(r, p.id)))]));
  /** Best pack for a card's rows: the most distinct values that are region names of one pack. */
  const bestPackFor = (c: OfflineCardPayload): { id: string; hits: number; distinct: number } => {
    const textCols = c.columns.filter((col) => !/(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC)/i.test(col.type)).map((col) => col.name);
    let best = { id: '', hits: 0, distinct: 0 };
    for (const tc of textCols) {
      const values = [...new Set(c.rows.map((r) => String(r[tc] ?? '').trim()).filter(Boolean))];
      if (!values.length) continue;
      for (const p of packs) {
        const rSet = regionSets.get(p.id)!;
        const hits = values.filter((v) => rSet.has(normForPack(v, p.id))).length;
        if (hits > best.hits) best = { id: p.id, hits, distinct: values.length };
      }
    }
    return best;
  };

  for (const c of mapCards) {
    if (c.chartConfig.geoMap && packs.some((p) => p.id === c.chartConfig.geoMap)) {
      neededIds.add(c.chartConfig.geoMap);
      continue;
    }
    const best = bestPackFor(c);
    if (best.id) neededIds.add(best.id);
  }
  // Other visuals: only clear geographic columns (2+ values, at least half of them regions of one pack), so a
  // stray word like "Victoria" in a product list does not pull in a map. At most 8 packs per export.
  for (const c of otherCards) {
    if (neededIds.size >= 8) break;
    const best = bestPackFor(c);
    if (best.id && best.hits >= 2 && best.hits / best.distinct >= 0.5) neededIds.add(best.id);
  }

  const out: Record<string, unknown> = {};
  for (const id of neededIds) {
    const p = packs.find((x) => x.id === id);
    if (!p) continue;
    try {
      out[id] = JSON.parse(fs.readFileSync(path.join(geoDir, p.file), 'utf8'));
    } catch {
      // ignore missing file
    }
  }
  return out;
}

async function buildCubeAndSlicers(workspaceId: string, dashboard: Dashboard): Promise<{
  totalSourceRows: number;
  cubeMode: 'granular' | 'olap_cube';
  cubeRows: Record<string, unknown>[];
  slicerOptions: Record<string, string[]>;
}> {
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId && isUsableRelationship(r));
  const totalSourceRows = schemas.reduce((acc, s) => acc + s.rowCount, 0);

  // Collect all slicer columns across all pages
  const allSlicers = dashboard.pages.flatMap((p) => p.slicers);
  const slicerOptions: Record<string, string[]> = {};

  for (const sl of allSlicers) {
    if (slicerOptions[sl.column]) continue;
    try {
      if (sl.column.startsWith('__month__:')) {
        const realCol = sl.column.slice('__month__:'.length);
        const res = await runRawSql(
          workspaceId,
          `SELECT DISTINCT strftime(TRY_CAST(${quoteIdent(realCol)} AS DATE), '%Y-%m') AS v FROM ${quoteIdent(sl.table)} WHERE TRY_CAST(${quoteIdent(realCol)} AS DATE) IS NOT NULL ORDER BY 1 DESC LIMIT 200`
        );
        slicerOptions[sl.column] = res.rows.map((r) => String(r.v));
      } else {
        const res = await runRawSql(
          workspaceId,
          `SELECT DISTINCT CAST(${quoteIdent(sl.column)} AS VARCHAR) AS v FROM ${quoteIdent(sl.table)} WHERE ${quoteIdent(sl.column)} IS NOT NULL ORDER BY 1 LIMIT 1000`
        );
        slicerOptions[sl.column] = res.rows.map((r) => String(r.v));
      }
    } catch {
      slicerOptions[sl.column] = [];
    }
  }

  // Build smart OLAP Cube on the primary fact table joined with related dimension tables
  // so 10M+ row datasets become a super-fast exact interactive cube for offline slicing!
  // Fact table = most business measures/dates/keys (NOT the biggest lookup table such as geolocation)
  const fact = pickFactTable(schemas);
  let cubeRows: Record<string, unknown>[] = [];
  let cubeMode: 'granular' | 'olap_cube' = 'olap_cube';

  if (fact) {
    // BFS up to 3 hops along valid relationships so multi-hop dimensions (e.g. fact -> results -> states) are ALL joined into the offline cube!
    const joinedTables = new Set<string>([fact.name]);
    const joinClauses: string[] = [];
    let added = true;
    for (let hop = 0; hop < 3 && added; hop++) {
      added = false;
      for (const r of rels) {
        if (joinedTables.has(r.fromTable) && !joinedTables.has(r.toTable)) {
          joinClauses.push(
            `LEFT JOIN ${quoteIdent(r.toTable)} ON ${quoteIdent(r.fromTable)}.${quoteIdent(r.fromColumn)} = ${quoteIdent(r.toTable)}.${quoteIdent(r.toColumn)}`
          );
          joinedTables.add(r.toTable);
          added = true;
        }
      }
    }
    const joinSql = joinClauses.join(' ');

    const dimSelects: string[] = [];
    const seenCols = new Set<string>();

    // Include month bucket if fact has a date column
    const dateCol = fact.columns.find((c) => c.semanticType === 'date');
    if (dateCol) {
      dimSelects.push(`strftime(TRY_CAST(${quoteIdent(fact.name)}.${quoteIdent(dateCol.name)} AS DATE), '%Y-%m') AS "month"`);
      seenCols.add('month');
    }

    // Include ALL slicer columns across all pages whose table is joined into the cube
    for (const sl of allSlicers) {
      if (sl.column.startsWith('__month__:')) continue;
      if (!seenCols.has(sl.column) && joinedTables.has(sl.table)) {
        dimSelects.push(`COALESCE(CAST(${quoteIdent(sl.table)}.${quoteIdent(sl.column)} AS VARCHAR), 'Unknown') AS ${quoteIdent(sl.column)}`);
        seenCols.add(sl.column);
      }
    }
    for (const c of fact.columns.filter((x) => x.semanticType === 'categorical' && x.distinctCount <= 40).slice(0, 4)) {
      if (!seenCols.has(c.name)) {
        dimSelects.push(`COALESCE(CAST(${quoteIdent(fact.name)}.${quoteIdent(c.name)} AS VARCHAR), 'Unknown') AS ${quoteIdent(c.name)}`);
        seenCols.add(c.name);
      }
    }
    for (const tblName of joinedTables) {
      if (tblName === fact.name) continue;
      const target = schemas.find((s) => s.name === tblName);
      for (const c of (target?.columns || []).filter((x) => x.semanticType === 'categorical' && x.distinctCount <= 50).slice(0, 3)) {
        if (!seenCols.has(c.name)) {
          dimSelects.push(`COALESCE(CAST(${quoteIdent(tblName)}.${quoteIdent(c.name)} AS VARCHAR), 'Unknown') AS ${quoteIdent(c.name)}`);
          seenCols.add(c.name);
        }
      }
    }

    // Include ALL additive numeric measures based on real DuckDB SQL numeric types (excluding only true IDs/zip/postal_code/lat/lng/year)
    const numCols = fact.columns
      .filter(
        (c) =>
          (c.isMeasure && measureAggregation(c.name) === 'SUM') ||
          (/(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|HUGEINT|BIGINT)/i.test(c.type) &&
            !/(^id$|_id$|^sn$|^sno$|^sr_?no$|zip|zipcode|postcode|postal_?code|lat$|latitude|lng|lon$|longitude|^year$)/i.test(c.name))
      )
      .slice(0, 12);
    const metricSelects = [
      ...numCols.map((c) => `ROUND(SUM(CAST(${quoteIdent(fact.name)}.${quoteIdent(c.name)} AS DOUBLE)), 2) AS ${quoteIdent(c.name)}`),
      `COUNT(*) AS "record_count"`
    ];

    if (dimSelects.length > 0) {
      const groupBy = dimSelects.map((_, i) => i + 1).join(', ');
      const cubeSql = `SELECT ${[...dimSelects, ...metricSelects].join(', ')} FROM ${quoteIdent(fact.name)} ${joinSql} GROUP BY ${groupBy} LIMIT 15000`;
      try {
        const res = await runRawSql(workspaceId, cubeSql, { maxRows: 15000 });
        cubeRows = res.rows;
        cubeMode = fact.rowCount > 25000 ? 'olap_cube' : 'granular';
      } catch {
        cubeRows = [];
      }
    }
  }

  return { totalSourceRows, cubeMode, cubeRows, slicerOptions };
}

export async function generateOfflineInteractiveHtml(
  workspaceId: string,
  dashboardId: string,
  options?: { password?: string; clientName?: string }
): Promise<{ filename: string; html: string }> {
  const rawDashboard = store.data.dashboards.find((d) => d.id === dashboardId && d.workspaceId === workspaceId);
  if (!rawDashboard) throw new Error('Dashboard not found');

  // Universally enrich report pages with 5-10 context-scored global slicers so offline HTML matches the live app!
  const exportSchemas = await getAllTableSchemas(workspaceId);
  const exportRels = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
  const exportContext = `${rawDashboard.name} ${rawDashboard.description || ''}`;
  const dashboard: Dashboard = {
    ...rawDashboard,
    pages: rawDashboard.pages.map((p) => {
      if (p.kind === 'landing') return p;
      const pageContext = `${exportContext} ${p.name} ${p.description || ''} ${p.cards.map((c) => c.title || '').join(' ')}`;
      const nextSlicers = selectSmartWorkspaceSlicers(workspaceId, exportSchemas, exportRels, pageContext, p.slicers || [], 10);
      return { ...p, slicers: nextSlicers };
    })
  };

  const { totalSourceRows, cubeMode, cubeRows, slicerOptions } = await buildCubeAndSlicers(workspaceId, dashboard);

  const cardData: Record<string, OfflineCardPayload> = {};
  // Exact pre-computed slices are what keep offline numbers identical to the live app. Work SLICER by
  // slicer across ALL cards (month first, then the page's slicers in priority order) so that when the
  // time budget runs out, every card already has the most important slices, rather than the first
  // cards having everything and the last cards nothing.
  const sliceDeadline = Date.now() + 45000;
  const cardEntries: { card: DashboardPage['cards'][number]; q: SavedQuestion; colNamesLower: Set<string>; slicers: DashboardPage['slicers'] }[] = [];

  for (const page of dashboard.pages) {
    for (const card of page.cards) {
      if (card.kind !== 'question' || !card.questionId) continue;
      const q = store.data.questions.find((x) => x.id === card.questionId);
      if (!q) continue;
      try {
        const res = await runRawSql(workspaceId, q.sql, { maxRows: 2000 });
        cardData[card.id] = {
          cardId: card.id,
          title: card.title || q.chartConfig.title || q.name,
          subtitle: q.chartConfig.subtitle || q.description,
          chartConfig: { ...q.chartConfig, ...(card.overrideChartConfig || {}) },
          rows: res.rows,
          columns: res.columns,
          aiInsight: q.aiInsight,
          sql: q.sql,
          w: card.w,
          h: card.h
        };
        cardEntries.push({ card, q, colNamesLower: new Set(res.columns.map((c) => c.name.toLowerCase())), slicers: page.slicers || [] });
      } catch {
        // skip broken query card
      }
    }
  }

  // Exact offline filtering: embed the tables + DuckDB-WASM so every filtered card runs its real SQL offline.
  // Pre-computed single-filter slices are then unnecessary (they remain the fallback when the data is too large).
  const sqlData = await buildOfflineSqlData(workspaceId, dashboard, cardEntries.map((e) => e.q.sql)).catch(() => undefined);
  const maxSlicers = sqlData ? 0 : Math.max(0, ...cardEntries.map((e) => e.slicers.length));
  for (let si = 0; si < maxSlicers && Date.now() < sliceDeadline; si++) {
    for (const { card, q, colNamesLower, slicers } of cardEntries) {
      const sl = slicers[si];
      if (!sl || Date.now() > sliceDeadline) continue;
      const vals = slicerOptions[sl.column] || [];
      // A table that already contains the slicer column can be filtered exactly in the browser
      const alreadyHasCol = !sl.column.startsWith('__month__:') && colNamesLower.has(sl.column.toLowerCase()) && (q.chartConfig.chartType === 'table' || q.chartConfig.chartType === 'pivot');
      if (alreadyHasCol || vals.length === 0 || vals.length > 55) continue;
      const sliceMap: Record<string, Record<string, unknown>[]> = {};
      for (let i = 0; i < vals.length; i += 8) {
        if (Date.now() > sliceDeadline) break;
        await Promise.all(
          vals.slice(i, i + 8).map(async (val) => {
            try {
              const sRes = await runDashboardFilteredSql(workspaceId, q.sql, [{ table: sl.table, column: sl.column, values: [val] }]);
              sliceMap[val] = sRes.rows.slice(0, 80);
            } catch {
              // card unrelated to this slicer
            }
          })
        );
      }
      // Only ship complete slicer maps: a half-filled map would silently show unfiltered numbers
      if (Object.keys(sliceMap).length === vals.length) {
        const cd = cardData[card.id];
        cd.bySlicer = { ...(cd.bySlicer || {}), [sl.column]: sliceMap };
      }
    }
  }

  const { geoCities, packIds: cityPackIds } = collectInlineCities(cardData);
  const geoMaps = collectInlineGeoMaps(cardData, cityPackIds);

  const bundle: OfflineDashboardBundle = {
    exportedAt: new Date().toISOString(),
    branding: store.data.branding,
    dashboard: {
      ...dashboard,
      clientSubtitle: options?.clientName ? `Prepared for ${options.clientName}` : dashboard.clientSubtitle
    },
    totalSourceRows,
    cubeMode,
    cubeRows,
    slicerOptions,
    cardData,
    geoMaps,
    palettes: COLOR_PALETTES,
    questions: store.data.questions.filter((q) => dashboard.pages.some((p) => p.cards.some((c) => c.questionId === q.id)) && q.workspaceId === workspaceId),
    geoManifest: geoManifestFor(Object.keys(geoMaps)),
    geoCities,
    sqlData
  };

  // The app's own dashboard (React) renders the export when its bundle is built; it carries its own charting
  // library, so the legacy renderer's ECharts copy is only inlined as a fallback.
  const dashboardBundleTag = dashboardBundleScriptTag();
  const echartsJs = dashboardBundleTag ? '' : getInlineEchartsJs();
  const payloadJson = JSON.stringify(bundle);
  const isEncrypted = Boolean(options?.password && options.password.trim().length > 0);
  const embeddedPayload = isEncrypted
    ? JSON.stringify({ encrypted: true, ...encryptPayloadAES256(payloadJson, options!.password!.trim()) })
    : JSON.stringify({ encrypted: false, data: bundle });

  const safeTitle = dashboard.name.replace(/[<>&"]/g, '');
  const brandName = store.data.branding.appName.replace(/[<>&"]/g, '');
  const filename = `${dashboard.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Interactive.html`;

  const html = `<!DOCTYPE html>
<html lang="en" data-theme="${store.data.branding.defaultTheme}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} — ${brandName}</title>
  <style>
    :root {
      --bg: #0b1120; --surface: #0f172a; --surface2: #1e293b; --border: #1e293b;
      --text: #f8fafc; --muted: #94a3b8; --primary: #4f46e5;
      --accent: #3b82f6; --success: #10b981; --danger: #f43f5e;
      --hero-bg: linear-gradient(135deg, #0f172a 0%, #0f172a 55%, rgba(49,46,129,0.55) 100%);
      --card-shadow: 0 1px 2px rgba(0,0,0,0.25);
      --card-shadow-hover: 0 16px 32px -12px rgba(79,70,229,0.22);
      --chip-bg: rgba(99,102,241,0.18);
      --chip-text: #ffffff;
    }
    [data-theme="light"] {
      --bg: #f8fafc; --surface: #ffffff; --surface2: #f1f5f9; --border: #e2e8f0;
      --text: #0f172a; --muted: #64748b;
      --hero-bg: linear-gradient(135deg, #ffffff 0%, #f8fafc 58%, rgba(238,242,255,0.85) 100%);
      --card-shadow: 0 1px 2px rgba(15,23,42,0.04);
      --card-shadow-hover: 0 18px 36px -14px rgba(79,70,229,0.14);
      --chip-bg: rgba(238,242,255,0.9);
      --chip-text: #0f172a;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-feature-settings: "cv02", "cv03", "cv04", "cv11";
      -webkit-font-smoothing: antialiased;
      background: var(--bg); color: var(--text); line-height: 1.55; min-height: 100vh;
    }
    .font-display { font-family: "Plus Jakarta Sans", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -0.02em; }
    @keyframes wtFadeUp { from { opacity: 0; transform: translateY(10px) scale(0.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
    @keyframes wtIconFloat { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-4px); } }
    @keyframes wtPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
    @keyframes wtSheen { from { transform: translateX(-140%) skewX(-20deg); } to { transform: translateX(260%) skewX(-20deg); } }
    .wt-fade-up { animation: wtFadeUp 0.42s cubic-bezier(0.16, 1, 0.3, 1) both; }
    .wt-icon-float { animation: wtIconFloat 4.2s ease-in-out infinite; display: inline-flex; }
    .wt-sheen { position: relative; overflow: hidden; }
    .wt-sheen::after {
      content: ""; position: absolute; inset: 0; width: 42%;
      background: linear-gradient(90deg, transparent, rgba(255,255,255,0.5), transparent);
      transform: translateX(-140%) skewX(-20deg); pointer-events: none; opacity: 0;
    }
    [data-theme="dark"] .wt-sheen::after { background: linear-gradient(90deg, transparent, rgba(255,255,255,0.07), transparent); }
    .wt-sheen:hover::after { opacity: 1; animation: wtSheen 0.85s cubic-bezier(0.16, 1, 0.3, 1); }

    .topbar { background: var(--surface); border-bottom: 1px solid var(--border); padding: 12px 24px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; position: sticky; top: 0; z-index: 30; backdrop-filter: blur(8px); }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo-badge { width: 38px; height: 38px; border-radius: 12px; background: linear-gradient(135deg, #4f46e5, #2563eb); color: #fff; font-weight: 800; display: grid; place-items: center; font-size: 13px; letter-spacing: 0.5px; box-shadow: 0 4px 12px rgba(79,70,229,0.25); }
    .title-group h1 { font-size: 16px; font-weight: 800; letter-spacing: -0.02em; }
    .title-group p { font-size: 12px; color: var(--muted); }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .btn { background: var(--surface); border: 1px solid var(--border); color: var(--text); padding: 7px 13px; border-radius: 10px; font-size: 12px; font-weight: 600; cursor: pointer; transition: all 0.2s; }
    .btn:hover { border-color: #818cf8; color: #4f46e5; transform: translateY(-1px); }
    .btn-primary { background: linear-gradient(90deg, #4f46e5, #2563eb); border-color: transparent; color: #fff; box-shadow: 0 4px 12px rgba(79,70,229,0.25); }
    .btn-primary:hover { color: #fff; filter: brightness(1.06); }
    .badge { font-size: 11px; padding: 5px 11px; border-radius: 999px; background: rgba(16,185,129,0.1); color: #059669; font-weight: 600; border: 1px solid rgba(16,185,129,0.25); }
    [data-theme="dark"] .badge { color: #34d399; }
    .container { max-width: 1520px; margin: 0 auto; padding: 18px 24px 52px; }

    /* Segmented Executive Page Tabs */
    .tabs { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 16px; flex-wrap: wrap; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 6px 10px; box-shadow: var(--card-shadow); }
    .tab-strip { display: inline-flex; flex-wrap: wrap; gap: 4px; background: var(--surface2); padding: 4px; border-radius: 11px; }
    .tab { padding: 6px 14px; border-radius: 8px; font-size: 12.5px; font-weight: 600; cursor: pointer; background: transparent; border: none; color: var(--muted); transition: all 0.2s; }
    .tab:hover { color: var(--text); }
    .tab.active { background: var(--surface); color: #4f46e5; box-shadow: 0 1px 3px rgba(15,23,42,0.08); }
    [data-theme="dark"] .tab.active { color: #818cf8; }

    /* Light Luminous Executive Hero Banner */
    .hero-banner {
      background: var(--hero-bg); border: 1px solid var(--border); border-radius: 18px;
      padding: 20px 24px; margin-bottom: 18px; display: flex; align-items: center; justify-content: space-between;
      gap: 16px; flex-wrap: wrap; box-shadow: var(--card-shadow); position: relative; overflow: hidden;
    }
    .hero-left { display: flex; align-items: flex-start; gap: 16px; min-width: 0; flex: 1; position: relative; z-index: 2; }
    .hero-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 8px; border: 1px solid transparent; }
    .hero-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; animation: wtPulse 2s infinite; }
    .hero-title { font-size: 22px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.2; color: var(--text); }
    .hero-desc { font-size: 13.5px; color: var(--muted); margin-top: 6px; max-width: 720px; line-height: 1.6; }
    .hero-home-btn {
      position: relative; z-index: 2; display: inline-flex; align-items: center; gap: 6px;
      padding: 9px 16px; border-radius: 12px; background: var(--surface); border: 1px solid var(--border);
      color: var(--text); font-size: 12.5px; font-weight: 600; cursor: pointer; transition: all 0.2s;
      box-shadow: var(--card-shadow);
    }
    .hero-home-btn:hover { background: #4f46e5; border-color: #4f46e5; color: #fff; transform: translateY(-1px); box-shadow: 0 8px 18px rgba(79,70,229,0.22); }

    /* Executive Intelligence Brief */
    .exec-box { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 22px 26px; margin-bottom: 18px; box-shadow: var(--card-shadow); position: relative; overflow: hidden; }
    .exec-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
    .exec-eyebrow { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #4f46e5; display: inline-flex; align-items: center; gap: 6px; }
    [data-theme="dark"] .exec-eyebrow { color: #818cf8; }
    .exec-title { font-size: 17px; font-weight: 800; margin-top: 2px; color: var(--text); }
    .exec-lead { margin-top: 16px; padding: 14px 18px; border-radius: 12px; border-left: 3px solid #4f46e5; background: linear-gradient(90deg, rgba(79,70,229,0.07), transparent); font-size: 14.5px; line-height: 1.72; color: var(--text); font-weight: 500; }
    .exec-findings { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 10px; margin-top: 14px; }
    .exec-finding { display: flex; align-items: flex-start; gap: 10px; padding: 11px 14px; border-radius: 12px; background: var(--surface2); border: 1px solid var(--border); font-size: 13px; line-height: 1.62; color: var(--text); }
    .rec-section { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border); }
    .rec-heading { font-size: 13.5px; font-weight: 800; margin-bottom: 12px; display: inline-flex; align-items: center; gap: 6px; color: var(--text); }
    .rec-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; list-style: none; }
    .rec-card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 15px 16px; transition: all 0.25s; position: relative; overflow: hidden; }
    .rec-card:hover { transform: translateY(-2px); box-shadow: var(--card-shadow-hover); border-color: #a5b4fc; }
    .rec-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
    .rec-pill { font-size: 10.5px; font-weight: 700; padding: 2px 9px; border-radius: 999px; border: 1px solid transparent; }
    .rec-body { font-size: 13px; line-height: 1.65; color: var(--text); }
    .metric-chip { font-weight: 700; font-variant-numeric: tabular-nums; color: var(--chip-text); background: var(--chip-bg); padding: 1px 6px; border-radius: 6px; }

    /* Slicers */
    .slicer-bar { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 12px 16px; margin-bottom: 18px; display: flex; flex-wrap: wrap; align-items: center; gap: 16px; box-shadow: var(--card-shadow); }
    .slicer-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .slicer-label { font-size: 11px; font-weight: 700; text-transform: uppercase; color: var(--muted); letter-spacing: 0.5px; }
    .pill { padding: 5px 12px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid var(--border); background: var(--surface2); color: var(--text); cursor: pointer; transition: all 0.15s; }
    .pill:hover { border-color: #818cf8; }
    .pill.active { background: #4f46e5; border-color: #4f46e5; color: #fff; }
    select.slicer-select { background: var(--surface); color: var(--text); border: 1px solid var(--border); padding: 6px 11px; border-radius: 10px; font-size: 12.5px; font-weight: 600; cursor: pointer; }
    .cross-banner { display: none; align-items: center; gap: 8px; background: rgba(245,158,11,0.15); border: 1px solid rgba(245,158,11,0.4); color: #f59e0b; padding: 6px 12px; border-radius: 8px; font-size: 12px; font-weight: 600; }

    /* Global Executive Grid & Cards */
    .grid { display: grid; grid-template-columns: repeat(12, 1fr); gap: 18px; align-items: stretch; }
    .card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 20px;
      display: flex; flex-direction: column; position: relative; min-height: 150px;
      box-shadow: var(--card-shadow); transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1), box-shadow 0.28s, border-color 0.28s;
      overflow: hidden;
    }
    .card:hover { box-shadow: var(--card-shadow-hover); border-color: rgba(99,102,241,0.45); }
    .card.is-kpi:hover, .card.hub-card:hover { transform: translateY(-4px); }
    .card-glow { position: absolute; width: 140px; height: 140px; border-radius: 999px; filter: blur(36px); pointer-events: none; opacity: 0.7; transition: opacity 0.35s, transform 0.35s; }
    .card:hover .card-glow { opacity: 1; transform: scale(1.2); }
    .card-head { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 12px; }
    .card-head-left { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
    .card-title { font-size: 15px; font-weight: 700; letter-spacing: -0.015em; color: var(--text); }
    .card-sub { font-size: 12px; color: var(--muted); margin-top: 2px; line-height: 1.45; }
    .card-actions { display: flex; gap: 6px; align-items: center; }
    .icon-btn { background: var(--surface); border: 1px solid var(--border); color: var(--muted); border-radius: 8px; padding: 4px 9px; font-size: 11px; font-weight: 600; cursor: pointer; transition: all 0.15s; }
    .icon-btn:hover { color: #4f46e5; border-color: #818cf8; }
    .card-icon { transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1); }
    .card:hover .card-icon { transform: scale(1.12) rotate(-6deg); }

    /* Center-Aligned Landing Hub Cards */
    .hub-card { text-align: center; align-items: center; padding: 28px 24px 22px; cursor: pointer; }
    .hub-pill { position: absolute; top: 14px; right: 14px; z-index: 2; font-size: 11px; font-weight: 600; padding: 3px 10px; border-radius: 999px; border: 1px solid transparent; }
    .hub-title { position: relative; z-index: 2; font-size: 16.5px; font-weight: 800; margin-top: 14px; letter-spacing: -0.02em; color: var(--text); }
    .hub-desc { position: relative; z-index: 2; font-size: 13px; color: var(--muted); margin-top: 8px; line-height: 1.62; max-width: 300px; flex: 1; }
    .hub-cta { position: relative; z-index: 2; margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border); width: 100%; display: inline-flex; align-items: center; justify-content: center; gap: 8px; font-size: 12.5px; font-weight: 700; color: var(--text); }
    .hub-arrow { width: 22px; height: 22px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; transition: transform 0.2s; }
    .hub-card:hover .hub-arrow { transform: translateX(3px); }

    /* Center-Aligned KPI Cards */
    .card.is-kpi { text-align: center; align-items: center; padding: 24px 20px 18px; }
    .card.is-kpi .card-head { flex-direction: column; align-items: center; text-align: center; width: 100%; margin-bottom: 8px; }
    .card.is-kpi .card-head-left { flex-direction: column; align-items: center; gap: 8px; }
    .chart-box { position: relative; z-index: 2; width: 100%; flex: 1; min-height: 290px; }
    .kpi-wrap { position: relative; z-index: 2; display: flex; flex-direction: column; align-items: center; justify-content: center; flex: 1; padding: 8px 0 4px; width: 100%; }
    .kpi-value { font-size: 38px; font-weight: 800; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; line-height: 1.05; color: var(--text); }
    .kpi-label { margin-top: 8px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); display: inline-flex; align-items: center; gap: 6px; }
    .kpi-dot { width: 6px; height: 6px; border-radius: 999px; }
    .kpi-delta { font-size: 12px; font-weight: 600; margin-top: 8px; display: inline-flex; align-items: center; gap: 4px; padding: 2px 10px; border-radius: 999px; width: fit-content; }
    .kpi-delta.pos { background: rgba(16,185,129,0.14); color: #059669; }
    .kpi-delta.neg { background: rgba(244,63,94,0.14); color: #e11d48; }
    .drill-pill { position: relative; z-index: 2; margin-top: 12px; padding: 5px 12px; border-radius: 999px; font-size: 11.5px; font-weight: 600; border: 1px solid transparent; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; transition: all 0.2s; }
    .drill-pill:hover { transform: translateY(-1px); filter: brightness(0.96); }
    .insight-note {
      position: relative; z-index: 2; margin-top: 14px; padding: 10px 12px; border-radius: 12px;
      background: var(--surface2); border: 1px solid var(--border); font-size: 12px; line-height: 1.6;
      color: var(--muted); display: flex; align-items: flex-start; gap: 8px; width: 100%;
    }
    .card.is-kpi .insight-note { justify-content: center; text-align: center; }

    .tbl-wrap { position: relative; z-index: 2; overflow: auto; -webkit-overflow-scrolling: touch; max-height: 360px; border: 1px solid var(--border); border-radius: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 9px 11px; text-align: left; border-bottom: 1px solid var(--border); white-space: nowrap; }
    th { background: var(--surface2); font-weight: 700; cursor: pointer; position: sticky; top: 0; }
    .data-bar-cell { position: relative; }
    .data-bar-bg { position: absolute; left: 0; top: 4px; bottom: 4px; background: rgba(37,99,235,0.22); border-radius: 4px; pointer-events: none; }
    .tbl-search { margin-bottom: 8px; width: 220px; max-width: 100%; background: var(--surface2); border: 1px solid var(--border); color: var(--text); border-radius: 8px; padding: 6px 11px; font-size: 12.5px; }
    .lock-screen { position: fixed; inset: 0; background: var(--bg); display: flex; align-items: center; justify-content: center; z-index: 100; padding: 16px; }
    .lock-card { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 28px 24px; width: 100%; max-width: 390px; text-align: center; box-shadow: var(--card-shadow-hover); }
    .lock-card input { width: 100%; padding: 10px 12px; margin: 14px 0; border-radius: 10px; border: 1px solid var(--border); background: var(--surface2); color: var(--text); }
    .modal { position: fixed; inset: 0; background: rgba(15,23,42,0.68); backdrop-filter: blur(4px); display: none; align-items: center; justify-content: center; z-index: 90; padding: 16px; }
    .modal-inner { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; width: 92vw; height: 84vh; padding: 20px; display: flex; flex-direction: column; }
    .footer { text-align: center; font-size: 12px; color: var(--muted); padding: 20px 16px; border-top: 1px solid var(--border); margin-top: 32px; }

    /* Tablet Responsive (<= 1024px): 2-column KPIs & Hub cards, full-width charts */
    @media (max-width: 1024px) {
      .container { padding: 16px 18px 44px; }
      .grid { gap: 14px; }
      .card { grid-column: span 12 !important; }
      .card.is-kpi, .card.hub-card { grid-column: span 6 !important; }
      .hero-title { font-size: 20px; }
    }

    /* Mobile-First Responsive (<= 640px): Spacious 1-column layout, swipeable tabs, touch-friendly controls */
    @media (max-width: 640px) {
      .topbar { padding: 10px 14px; gap: 10px; }
      .title-group h1 { font-size: 15px; }
      .title-group p { font-size: 11px; }
      .toolbar { width: 100%; gap: 6px; }
      .toolbar .badge { width: 100%; text-align: center; }
      .toolbar .btn { flex: 1 1 auto; text-align: center; padding: 8px 10px; font-size: 11.5px; }
      .container { padding: 12px 12px 40px; }
      .tabs { padding: 6px; border-radius: 12px; }
      .tab-strip { flex-wrap: nowrap; overflow-x: auto; -webkit-overflow-scrolling: touch; max-width: 100%; width: 100%; scrollbar-width: none; }
      .tab-strip::-webkit-scrollbar { display: none; }
      .tab { white-space: nowrap; padding: 7px 13px; font-size: 12px; flex-shrink: 0; }
      .hero-banner { padding: 16px; border-radius: 16px; gap: 12px; }
      .hero-left { gap: 12px; }
      .hero-title { font-size: 18px; }
      .hero-desc { font-size: 12.5px; }
      .hero-home-btn { width: 100%; justify-content: center; }
      .slicer-bar { padding: 12px; gap: 10px; }
      .slicer-group { width: 100%; }
      select.slicer-select { width: 100%; padding: 8px 10px; font-size: 13px; }
      .grid { gap: 14px; }
      .card, .card.is-kpi, .card.hub-card { grid-column: span 12 !important; padding: 18px 15px; border-radius: 16px; }
      .card-head { flex-wrap: wrap; }
      .card-actions { width: 100%; justify-content: flex-end; margin-top: 4px; }
      .kpi-value { font-size: 32px; }
      .chart-box { min-height: 250px; }
      .exec-box { padding: 16px; border-radius: 16px; }
      .exec-lead { padding: 12px 14px; font-size: 13.5px; }
      .exec-findings, .rec-list { grid-template-columns: 1fr; }
      .tbl-search { width: 100%; }
      .modal { padding: 8px; }
      .modal-inner { width: 96vw; height: 90vh; padding: 14px; border-radius: 14px; }
    }
    @media print {
      @page { margin: 12mm; }
      .toolbar, .slicer-bar, .card-actions, .tabs, .hero-home-btn { display: none !important; }
      html, body { height: auto !important; overflow: visible !important; background: #fff !important; color: #0f172a !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      *, *::before, *::after { animation: none !important; transition: none !important; }
      .container { padding: 0 !important; max-width: none !important; }
      .card, .exec-box, .hero-banner { break-inside: avoid !important; page-break-inside: avoid !important; box-shadow: none !important; }
      .tbl-wrap { max-height: none !important; overflow: visible !important; }
    }
    ${EXECUTIVE_BRIEF_EXPORT_CSS}
  </style>
  ${dashboardBundleTag || briefBundleScriptTag()}
  ${sqlData && dashboardBundleTag ? offlineSqlEngineTags() : ''}
</head>
<body>
  <div id="lock-screen" class="lock-screen" style="display:none;">
    <div class="lock-card">
      <div class="logo-badge" style="margin:0 auto 12px;">${store.data.branding.logoText}</div>
      <h2>Protected Client Report</h2>
      <p style="font-size:13px;color:var(--muted);margin-top:6px;">Enter the password provided by ${store.data.branding.freelancerName} to decrypt this offline interactive dashboard.</p>
      <input id="unlock-pass" type="password" placeholder="Enter report password..." />
      <button id="unlock-btn" class="btn btn-primary" style="width:100%;padding:10px;">Unlock Dashboard</button>
      <p id="unlock-err" style="color:var(--danger);font-size:12px;margin-top:10px;"></p>
    </div>
  </div>

  <div id="wt-dashboard-root" style="display:none;"></div>
  <div id="app" style="display:none;">
    <header class="topbar">
      <div class="brand">
        <div class="logo-badge" id="brand-logo">WT</div>
        <div class="title-group">
          <h1 id="dash-title">Dashboard</h1>
          <p id="dash-sub"></p>
        </div>
      </div>
      <div class="toolbar">
        <span class="badge" id="row-badge">Offline Live Cube</span>
        <button class="btn" id="theme-btn">Toggle Dark / Light</button>
        <button class="btn" id="csv-btn">Export Filtered CSV</button>
        <button class="btn btn-primary" onclick="window.print()">Print / Save PDF</button>
      </div>
    </header>

    <main class="container">
      <div id="tabs" class="tabs"></div>
      <section id="slicer-bar" class="slicer-bar"></section>
      <section id="grid" class="grid"></section>
      <section id="exec-box" class="exec-box" style="display:none;margin-top:20px;"></section>
    </main>

    <footer class="footer" id="footer-text"></footer>
  </div>

  <div id="focus-modal" class="modal" onclick="if(event.target===this)closeFocus()">
    <div class="modal-inner">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid var(--border);">
        <h3 id="focus-title" class="font-display" style="font-size:17px;font-weight:800;">Focus View</h3>
        <div style="display:flex;align-items:center;gap:8px;">
          <select id="focus-type-select" class="slicer-select" style="padding:5px 10px;font-size:12px;"></select>
          <button class="btn" onclick="closeFocus()">Close</button>
        </div>
      </div>
      <div id="focus-chart" style="flex:1;width:100%;"></div>
    </div>
  </div>

  <script>${echartsJs.replace(/<\/script>/gi, '<\\/script>')}</script>
  <script id="wtbi-payload" type="application/json">${embeddedPayload.replace(/<\/script>/gi, '<\\/script>')}</script>
  <script>
    const RAW_ENVELOPE = JSON.parse(document.getElementById('wtbi-payload').textContent);
    let BUNDLE = null;
    let ACTIVE_PAGE = 0;
    let ACTIVE_FILTERS = {};
    let CROSS_FILTER = null;
    let WHATIF_PCT = 0;
    let CHARTS = [];

    async function decryptPayload(env, password) {
      const dec = new TextDecoder();
      const b64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
      const keyMat = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: b64(env.salt), iterations: 120000, hash: 'SHA-256' },
        keyMat, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
      );
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(env.iv) }, key, b64(env.ciphertext));
      return JSON.parse(dec.decode(plain));
    }

    // Frame a map on its main landmass (same rule as the live app): 5th-95th percentile of region centres.
    function autoFrameGeo(geo) {
      const boxes = [];
      for (const f of (geo && geo.features) || []) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const walk = (c) => { if (typeof c[0] === 'number') { x0 = Math.min(x0, c[0]); y0 = Math.min(y0, c[1]); x1 = Math.max(x1, c[0]); y1 = Math.max(y1, c[1]); } else c.forEach(walk); };
        if (f.geometry && f.geometry.coordinates) walk(f.geometry.coordinates);
        if (isFinite(x0)) boxes.push([x0, y0, x1, y1]);
      }
      const base = { layoutCenter: ['50%', '50%'], layoutSize: '92%' };
      if (boxes.length < 6) return base;
      const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))]; };
      const cx = boxes.map(b => (b[0] + b[2]) / 2), cy = boxes.map(b => (b[1] + b[3]) / 2);
      const w = pct(boxes.map(b => b[2] - b[0]), 0.5), h = pct(boxes.map(b => b[3] - b[1]), 0.5);
      const x0 = pct(cx, 0.05) - w, x1 = pct(cx, 0.95) + w, y0 = pct(cy, 0.05) - h, y1 = pct(cy, 0.95) + h;
      const fullW = Math.max(...boxes.map(b => b[2])) - Math.min(...boxes.map(b => b[0]));
      const fullH = Math.max(...boxes.map(b => b[3])) - Math.min(...boxes.map(b => b[1]));
      const zoom = (Math.max(fullW, fullH) / Math.max(x1 - x0, y1 - y0, 1e-6)) * 0.95; // whole extent is fitted by its longest side
      if (!isFinite(zoom) || zoom < 1.15) return base;
      return { ...base, center: [(x0 + x1) / 2, (y0 + y1) / 2], zoom: Math.min(zoom, 12) };
    }

    function fmtNum(v, fmt, sym) {
      if (v === null || v === undefined || isNaN(Number(v))) return String(v ?? '');
      const n = Number(v);
      const s = sym || '$';
      if (fmt === 'percent') return n.toLocaleString(undefined, { maximumFractionDigits: 2 }) + '%';
      if (fmt === 'integer') return Math.round(n).toLocaleString();
      if (fmt === 'currency') {
        if (Math.abs(n) >= 1e6) return s + (n / 1e6).toFixed(2) + 'M';
        if (Math.abs(n) >= 1e3) return s + (n / 1e3).toFixed(1) + 'K';
        return s + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
      }
      if (fmt === 'compact') {
        if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
        if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'K';
      }
      return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }

    const OFFLINE_THEMES = [
      { color: '#4f46e5', soft: 'rgba(79,70,229,0.10)', border: 'rgba(99,102,241,0.28)', glow: 'rgba(99,102,241,0.18)', shadow: 'rgba(79,70,229,0.32)' },
      { color: '#059669', soft: 'rgba(5,150,105,0.10)', border: 'rgba(16,185,129,0.28)', glow: 'rgba(16,185,129,0.18)', shadow: 'rgba(5,150,105,0.32)' },
      { color: '#0284c7', soft: 'rgba(2,132,199,0.10)', border: 'rgba(14,165,233,0.28)', glow: 'rgba(14,165,233,0.18)', shadow: 'rgba(2,132,199,0.32)' },
      { color: '#7c3aed', soft: 'rgba(124,58,237,0.10)', border: 'rgba(139,92,246,0.28)', glow: 'rgba(139,92,246,0.18)', shadow: 'rgba(124,58,237,0.32)' },
      { color: '#d97706', soft: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.30)', glow: 'rgba(245,158,11,0.18)', shadow: 'rgba(245,158,11,0.32)' },
      { color: '#e11d48', soft: 'rgba(225,29,72,0.10)', border: 'rgba(244,63,94,0.28)', glow: 'rgba(244,63,94,0.18)', shadow: 'rgba(225,29,72,0.32)' }
    ];

    function escHtml(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function splitSentences(text) {
      const cleaned = String(text || '').trim();
      if (!cleaned) return [];
      return cleaned.split(/(?<![A-Z])(?<=[.!?])\\s+(?=[A-Z0-9$€£₹])/).map(s => s.trim()).filter(Boolean);
    }

    function highlightMetricsHtml(text) {
      const safe = escHtml(text);
      return safe.replace(/(\\(?[+-]?(?:[$€£₹]\\s?)?\\d[\\d,]*(?:\\.\\d+)?%?(?:\\s?(?:million|billion|thousand|seats|votes|units|orders|customers|users|days|months|years|share))?\\)?)/gi, '<span class="metric-chip">$1</span>');
    }

    function pickIconKey(title, chartType, pageKind) {
      const t = String(title || '').toLowerCase();
      if (pageKind === 'landing') return 'compass';
      if (pageKind === 'details' || chartType === 'table' || chartType === 'pivot' || /detail|grid|table|record|list/.test(t)) return 'table';
      if (chartType === 'map' || /demographic|map|geo|region|country/.test(t)) return 'globe';
      if (/landscape|state|location/.test(t)) return 'mappin';
      if (chartType === 'pie' || chartType === 'donut' || /overview|summary|executive|breakdown|distribution/.test(t)) return 'pie';
      if (chartType === 'line' || chartType === 'area' || /trend|growth|forecast|over time|monthly|yearly/.test(t)) return 'trend';
      if (/%|share|pct|percent|rate|ratio|margin/.test(t)) return 'percent';
      if (/revenue|sales|profit|cost|price|budget|income|spend|amount|\\$/.test(t)) return 'dollar';
      if (/candidate|user|customer|employee|people|member|voter|audience/.test(t)) return 'users';
      if (/seat|won|win|winner|leader|podium|top|award|champion/.test(t)) return 'award';
      if (/target|goal|constituency|focus|score|gauge|profile/.test(t)) return 'target';
      if (chartType === 'kpi' || chartType === 'multi_kpi') return 'activity';
      return 'bar';
    }

    function iconSvg(key, size, color, shadow) {
      const paths = {
        compass: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
        pie: '<path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>',
        globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
        mappin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
        target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
        table: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/>',
        percent: '<line x1="19" x2="5" y1="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
        dollar: '<line x1="12" x2="12" y1="2" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
        users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
        award: '<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>',
        trend: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
        activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
        bar: '<line x1="12" x2="12" y1="20" y2="10"/><line x1="18" x2="18" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="16"/>',
        sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
        check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
        home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
        shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
        bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>'
      };
      const filter = shadow ? 'filter:drop-shadow(0 5px 12px ' + shadow + ');' : '';
      return '<svg class="card-icon" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="' + color + '" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;' + filter + '">' + (paths[key] || paths.bar) + '</svg>';
    }

    function matchColKey(row, targetCol) {
      if (!row || !targetCol) return null;
      if (targetCol in row) return targetCol;
      const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
      const t = norm(targetCol);
      for (const k of Object.keys(row)) {
        const nk = norm(k);
        if (nk === t || nk.includes(t) || t.includes(nk)) return k;
      }
      return null;
    }

    function getFilteredCube() {
      const mult = 1 + (WHATIF_PCT / 100);
      return (BUNDLE.cubeRows || []).filter(r => {
        for (const [col, val] of Object.entries(ACTIVE_FILTERS)) {
          if (!val || val === 'ALL') continue;
          const rk = matchColKey(r, col);
          if (rk && String(r[rk] ?? '').toLowerCase() !== String(val).toLowerCase()) return false;
        }
        if (CROSS_FILTER) {
          const rk = matchColKey(r, CROSS_FILTER.col);
          if (rk && String(r[rk] ?? '').toLowerCase() !== String(CROSS_FILTER.val).toLowerCase()) return false;
        }
        return true;
      }).map(r => {
        if (WHATIF_PCT === 0) return r;
        const copy = { ...r };
        for (const k of Object.keys(copy)) {
          if (typeof copy[k] === 'number' && !/(pct|percent|share|rate|count)/i.test(k)) {
            copy[k] = Math.round(copy[k] * mult * 100) / 100;
          }
        }
        return copy;
      });
    }

    function computeRowsForCard(card) {
      const cfg = card.chartConfig;
      const activeEntries = [
        ...Object.entries(ACTIVE_FILTERS).filter(([, v]) => v && v !== 'ALL'),
        ...(CROSS_FILTER ? [[CROSS_FILTER.col, CROSS_FILTER.val]] : [])
      ];
      const hasAnyFilter = activeEntries.length > 0 || WHATIF_PCT !== 0;
      card.__filterNote = '';
      if (!hasAnyFilter) return card.rows || [];

      // 0. Exact DuckDB pre-computed slice (identical to the live app). Exact only when ONE filter is
      //    active; with several, the single-filter slice is shown and labelled as partially filtered.
      if (card.bySlicer && activeEntries.length > 0) {
        for (const [col, val] of activeEntries) {
          const sliceCol = card.bySlicer[col] || Object.entries(card.bySlicer).find(([k]) => k.toLowerCase() === String(col).toLowerCase())?.[1];
          if (sliceCol && Object.prototype.hasOwnProperty.call(sliceCol, val)) {
            if (activeEntries.length > 1) card.__filterNote = 'Filtered by ' + String(col).replace(/^__month__:/, 'month ').replace(/_/g, ' ') + ' only (combined filters need the live app)';
            return sliceCol[val] || [];
          }
        }
      }

      // Re-aggregating the cube is only exact for plain additive KPIs: SUM(x) / COUNT(*) over the
      // whole table. Averages, %, ratios, MTD/MoM windows or WHERE subsets (e.g. "good loans") would be wrong.
      const sqlText = String(card.sql || '');
      const additiveKpi =
        /^\\s*SELECT\\s+(ROUND\\s*\\(\\s*)?(SUM|COUNT)\\s*\\(/i.test(sqlText) &&
        !/\\b(WHERE|AVG|ROW_NUMBER|LAG|LEAD|OVER|FILTER|HAVING|WITH)\\b|\\/|\\bJOIN\\b/i.test(sqlText);
      const isKpiCard = cfg.chartType === 'kpi' || cfg.chartType === 'gauge' || cfg.chartType === 'multi_kpi';
      if (isKpiCard && !additiveKpi) {
        card.__filterNote = 'Not filtered offline — open the live app for this filter';
        return card.rows || [];
      }

      // 1. Try filtering the card's own rows directly (case-insensitive & fuzzy column name match!)
      const cardRows = card.rows || [];
      const sampleCard = cardRows[0] || {};
      const canFilterCardDirectly = activeEntries.some(([col]) => Boolean(matchColKey(sampleCard, col)));
      if (canFilterCardDirectly && cfg.chartType !== 'kpi') {
        const direct = cardRows.filter(r => {
          for (const [col, val] of activeEntries) {
            const rk = matchColKey(r, col);
            if (rk && String(r[rk] ?? '').toLowerCase() !== String(val).toLowerCase()) return false;
          }
          return true;
        });
        if (direct.length > 0) return direct;
      }

      // 2. Re-aggregate from the filtered OLAP cube (supports live KPI & chart slicing across ANY dataset!)
      const cube = getFilteredCube();
      if (cube.length === 0) return cardRows;
      const sample = cube[0] || {};
      const { xField, yFields } = inferFields(cfg, cardRows);

      const resolveCubeMetric = (y) => {
        if (!y) return null;
        if (y in sample && typeof sample[y] === 'number') return y;
        const stripped = y.replace(/^(total_|sum_|avg_|count_|net_)/i, '');
        if (stripped in sample && typeof sample[stripped] === 'number') return stripped;
        const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
        const ny = norm(stripped);
        for (const k of Object.keys(sample)) {
          if (typeof sample[k] === 'number' && (norm(k).includes(ny) || ny.includes(norm(k)))) return k;
        }
        return null;
      };

      if (cfg.chartType === 'kpi' || cfg.chartType === 'gauge') {
        const yName = yFields[0] || Object.keys(sampleCard)[0] || 'value';
        const out = {};
        if (/candidates|records|orders|count|rows/i.test(yName) && ('record_count' in sample || 'orders' in sample)) {
          const cntKey = 'record_count' in sample ? 'record_count' : 'orders';
          out[yName] = cube.reduce((a, r) => a + (Number(r[cntKey]) || 1), 0);
          return [out];
        }
        const ck = resolveCubeMetric(yName);
        if (ck) {
          out[yName] = Math.round(cube.reduce((a, r) => a + (Number(r[ck]) || 0), 0) * 100) / 100;
          return [out];
        }
        return cardRows;
      }

      const cxField = matchColKey(sample, xField);
      if (cxField) {
        const mappedY = yFields.map(y => ({ y, ck: resolveCubeMetric(y) })).filter(m => m.ck);
        if (mappedY.length > 0) {
          const map = new Map();
          for (const r of cube) {
            const k = String(r[cxField] ?? 'Unknown');
            if (!map.has(k)) {
              const init = { [xField]: r[cxField] };
              mappedY.forEach(m => { init[m.y] = 0; });
              map.set(k, init);
            }
            const acc = map.get(k);
            mappedY.forEach(m => { acc[m.y] = Math.round((acc[m.y] + (Number(r[m.ck]) || 0)) * 100) / 100; });
          }
          const arr = Array.from(map.values());
          arr.sort((a, b) => (Number(b[mappedY[0].y]) || 0) - (Number(a[mappedY[0].y]) || 0));
          return arr;
        }
      }
      return cardRows;
    }

    function inferFields(cfg, rows) {
      const sample = rows[0] || {};
      const keys = Object.keys(sample);
      const isNum = (k) => typeof sample[k] === 'number' && !/(^id$|_id$|^sn$|^sno$)/i.test(k);
      const numCols = keys.filter(isNum);
      const textCols = keys.filter(k => !isNum(k) && !/(^id$|_id$|^sn$|^sno$)/i.test(k));
      let xField = (cfg.xField && keys.includes(cfg.xField)) ? cfg.xField : (textCols[0] || keys[0] || '');
      // If filtering collapsed xField to a single repeated value (e.g. state='S01' on every row), automatically promote the next varying dimension (e.g. constituency)!
      if (rows.length > 1 && xField && new Set(rows.map(r => String(r[xField] ?? ''))).size <= 1) {
        const betterX = textCols.find(tc => tc !== xField && new Set(rows.map(r => String(r[tc] ?? ''))).size > 1);
        if (betterX) xField = betterX;
      }
      const validY = (cfg.yFields || []).filter(y => keys.includes(y));
      const yFields = validY.length > 0 ? validY : (numCols.length > 0 ? numCols.slice(0, 2) : [keys[keys.length - 1]].filter(Boolean));
      return { xField, yFields, yField: yFields[0] || '', numCols, textCols, keys };
    }

    const US_STATE_CODES = {
      al:'alabama',ak:'alaska',az:'arizona',ar:'arkansas',ca:'california',co:'colorado',ct:'connecticut',de:'delaware',
      dc:'districtofcolumbia',fl:'florida',ga:'georgia',hi:'hawaii',id:'idaho',il:'illinois',in:'indiana',ia:'iowa',
      ks:'kansas',ky:'kentucky',la:'louisiana',me:'maine',md:'maryland',ma:'massachusetts',mi:'michigan',mn:'minnesota',
      ms:'mississippi',mo:'missouri',mt:'montana',ne:'nebraska',nv:'nevada',nh:'newhampshire',nj:'newjersey',nm:'newmexico',
      ny:'newyork',nc:'northcarolina',nd:'northdakota',oh:'ohio',ok:'oklahoma',or:'oregon',pa:'pennsylvania',ri:'rhodeisland',
      sc:'southcarolina',sd:'southdakota',tn:'tennessee',tx:'texas',ut:'utah',vt:'vermont',va:'virginia',wa:'washington',
      wv:'westvirginia',wi:'wisconsin',wy:'wyoming',pr:'puertorico'
    };
    const CA_PROV_CODES = { ab:'alberta',bc:'britishcolumbia',mb:'manitoba',nb:'newbrunswick',nl:'newfoundlandandlabrador',ns:'novascotia',nt:'northwestterritories',nu:'nunavut',on:'ontario',pe:'princeedwardisland',qc:'quebec',sk:'saskatchewan',yt:'yukon' };
    const AU_STATE_CODES = { nsw:'newsouthwales',vic:'victoria',qld:'queensland',wa:'westernaustralia',sa:'southaustralia',tas:'tasmania',nt:'northernterritory',act:'australiancapitalterritory' };
    const REGION_ALIASES = {
      nctofdelhi: 'delhi', orissa: 'odisha', uttaranchal: 'uttarakhand', pondicherry: 'puducherry',
      andamanandnicobar: 'andamanandnicobarislands', dadraandnagarhaveli: 'dadraandnagarhavelianddamananddiu',
      usa: 'unitedstatesofamerica', us: 'unitedstatesofamerica', unitedstates: 'unitedstatesofamerica',
      uk: 'unitedkingdom', gb: 'unitedkingdom', greatbritain: 'unitedkingdom', russia: 'russianfederation'
    };
    function normRegion(s, packId) {
      const base = String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');
      const pid = String(packId || '');
      if (pid.includes('united_states') && US_STATE_CODES[base]) return US_STATE_CODES[base];
      if (pid.includes('canada') && CA_PROV_CODES[base]) return CA_PROV_CODES[base];
      if (pid.includes('australia') && AU_STATE_CODES[base]) return AU_STATE_CODES[base];
      return REGION_ALIASES[base] || base;
    }
    const SHORT_MONS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    function fmtMonthOpt(ym) {
      const m = /^(\\d{4})-(\\d{2})$/.exec(String(ym || '').trim());
      if (!m) return String(ym || '');
      const i = Number(m[2]) - 1;
      return i >= 0 && i < 12 ? (SHORT_MONS[i] + ' ' + m[1]) : String(ym);
    }
    function formatAxisLabels(rawLabels) {
      if (!rawLabels || !rawLabels.length) return rawLabels;
      const parsed = rawLabels.map(s => {
        const m = /^(\\d{4})-(\\d{2})(?:-(\\d{2}))?(?:[ T]\\d{2}:\\d{2}(?::\\d{2})?(?:\\.\\d+)?Z?)?$/.exec(String(s || '').trim());
        if (!m) return null;
        return { y: Number(m[1]), mo: Number(m[2]), d: m[3] ? Number(m[3]) : 1, hasD: Boolean(m[3]) };
      });
      if (parsed.filter(Boolean).length < Math.max(2, Math.ceil(rawLabels.length * 0.75))) return rawLabels;
      const yrs = new Set(parsed.filter(Boolean).map(p => p.y));
      const firstOfMon = parsed.filter(Boolean).every(p => !p.hasD || p.d === 1);
      return rawLabels.map((orig, i) => {
        const p = parsed[i];
        if (!p) return orig;
        const mon = SHORT_MONS[p.mo - 1] || orig;
        if (firstOfMon) return yrs.size === 1 ? mon : (mon + " '" + String(p.y).slice(2));
        return yrs.size === 1 ? (mon + ' ' + p.d) : (mon + ' ' + p.d + ", '" + String(p.y).slice(2));
      });
    }
    function inferFieldFmt(fieldName, cfg) {
      if (!fieldName) return cfg.numberFormat || 'number';
      if (cfg.fieldFormats && cfg.fieldFormats[fieldName]) return cfg.fieldFormats[fieldName];
      const f = String(fieldName).toLowerCase();
      if (/(pct|percent|rate|dti|share|margin|ratio|growth|mom|yoy)/.test(f)) return 'percent';
      if (/(amount|funded|received|revenue|sales|profit|cost|price|income|spend|payment|installment|budget)/.test(f)) return 'currency';
      if (/(count|applications|orders|units|seats|votes|qty|loans|records)/.test(f)) return 'compact';
      return cfg.numberFormat || 'number';
    }

    function buildEChartsOption(cfg, rows) {
      const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
      const txt = isDark ? '#cbd5e1' : '#334155';
      const gridLine = isDark ? '#1e293b' : '#e2e8f0';
      const palette = BUNDLE.palettes[cfg.palette] || BUNDLE.palettes.powerbi;
      const { xField, yFields, yField, numCols, textCols } = inferFields(cfg, rows);
      const rawLabels = rows.map(r => String(r[xField] ?? ''));
      const labels = formatAxisLabels(rawLabels);
      const vals = rows.map(r => Number(r[yField] ?? 0));

      if (cfg.chartType === 'map') {
        const geoIds = Object.keys(BUNDLE.geoMaps || {});
        let chosenId = cfg.geoMap && BUNDLE.geoMaps[cfg.geoMap] ? cfg.geoMap : geoIds[0];
        let matchedCol = xField;
        let dataByGeo = new Map();
        let countByGeo = new Map();

        if (chosenId) {
          const geo = BUNDLE.geoMaps[chosenId];
          if (geo && !echarts.getMap(chosenId)) echarts.registerMap(chosenId, geo);
          const geoNames = (geo.features || []).map(f => f.properties.name);
          const geoByNorm = new Map(geoNames.map(n => [normRegion(n, chosenId), n]));
          for (const col of [xField, ...textCols]) {
            const tmpData = new Map();
            const tmpCnt = new Map();
            let hitRows = 0;
            for (const r of rows) {
              const g = geoByNorm.get(normRegion(r[col], chosenId));
              if (g) { hitRows++; tmpData.set(g, r); tmpCnt.set(g, (tmpCnt.get(g) || 0) + 1); }
            }
            // Only accept a column as a true map region column if at least 40% of rows match real polygons (prevents 4 constituency names matching 4 tiny states!)
            if (hitRows >= Math.max(1, rows.length * 0.4) && tmpData.size > dataByGeo.size) {
              matchedCol = col; dataByGeo = tmpData; countByGeo = tmpCnt;
            }
          }
        }

        if (dataByGeo.size > 0 && chosenId) {
          // Colour by category only for a real grouping (<= 12 values, not the region column itself)
          const catCand = (cfg.colorField && textCols.includes(cfg.colorField))
            ? cfg.colorField
            : textCols.find(c => c !== matchedCol && new Set(rows.map(r => String(r[c]))).size <= 8);
          const catCol = catCand && catCand !== matchedCol && new Set(rows.map(r => String(r[catCand] ?? ''))).size <= 12 ? catCand : undefined;
          const cats = catCol ? [...new Set(rows.map(r => String(r[catCol] ?? '')))] : [];
          const colorOf = (cat) => (cfg.categoryColors && cfg.categoryColors[cat]) || palette[cats.indexOf(cat) % palette.length];
          const valCol = numCols[0] || '';
          const mapData = [...dataByGeo.entries()].map(([name, r]) => ({
            name,
            value: valCol ? Number(r[valCol] ?? 0) : (countByGeo.get(name) || 1),
            ...(catCol ? { itemStyle: { areaColor: colorOf(String(r[catCol] ?? '')) } } : {})
          }));
          const maxV = Math.max(1, ...mapData.map(d => d.value));
          const frame = autoFrameGeo(BUNDLE.geoMaps[chosenId]);
          return {
            tooltip: {
              trigger: 'item',
              formatter: (p) => {
                const r = dataByGeo.get(p.name);
                if (!r) return '<strong>' + p.name + '</strong><br/>No data';
                const cnt = countByGeo.get(p.name) || 1;
                const lines = Object.entries(r).filter(([k]) => k !== matchedCol).map(([k, v]) => k.replace(/_/g, ' ') + ': <strong>' + fmtNum(v, inferFieldFmt(k, cfg), cfg.currencySymbol) + '</strong>');
                return '<strong>' + p.name + '</strong>' + (cnt > 1 ? '<br/>Records: <strong>' + cnt + '</strong>' : '') + '<br/>' + lines.join('<br/>');
              }
            },
            visualMap: !catCol ? { min: 0, max: maxV, left: 8, bottom: 8, text: ['High', 'Low'], calculable: true, textStyle: { color: txt, fontSize: 10 }, inRange: { color: isDark ? ['#1e3a8a', '#60a5fa'] : ['#dbeafe', palette[0] || '#1d4ed8'] } } : undefined,
            series: [{
              type: 'map', map: chosenId, roam: true,
              ...frame,
              itemStyle: { areaColor: isDark ? '#1e293b' : '#e2e8f0', borderColor: isDark ? '#0f172a' : '#fff', borderWidth: 0.6 },
              emphasis: { label: { show: true, color: '#0f172a', fontSize: 10 }, itemStyle: { areaColor: '#facc15' } },
              data: mapData
            }]
          };
        }
        // Fallback when granular sub-regions aren't in GeoJSON: clean horizontal bar chart!
        const topRows = rows.slice(0, 20);
        return {
          color: palette, tooltip: { trigger: 'axis' },
          grid: { containLabel: true, left: 16, right: 32, top: 20, bottom: 20 },
          xAxis: { type: 'value', axisLabel: { color: txt }, splitLine: { lineStyle: { color: gridLine } } },
          yAxis: { type: 'category', data: topRows.map(r => String(r[xField] ?? '')), axisLabel: { color: txt, interval: 0, width: 200, overflow: 'break' } },
          series: [{ name: yField || 'Count', type: 'bar', itemStyle: { borderRadius: [0,5,5,0] }, data: topRows.map(r => Number(r[yField] ?? 1)) }]
        };
      }

      if (cfg.chartType === 'gauge') {
        const v = Number(rows[0]?.[yField] ?? 0);
        return {
          color: palette,
          series: [{
            type: 'gauge', startAngle: 200, endAngle: -20, min: 0, max: Math.max(100, cfg.targetValue ? cfg.targetValue * 1.5 : 100),
            progress: { show: true, width: 14 }, pointer: { show: true },
            axisLine: { lineStyle: { width: 14, color: [[1, gridLine]] } },
            axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
            detail: { valueAnimation: true, fontSize: 22, color: isDark ? '#fff' : '#0f172a', formatter: (x) => fmtNum(x, cfg.numberFormat, cfg.currencySymbol) },
            data: [{ value: v, name: cfg.subtitle || '' }]
          }]
        };
      }

      if (cfg.chartType === 'donut' || cfg.chartType === 'pie') {
        const sorted = [...rows]
          .map(r => ({ name: String(r[xField] ?? 'Unknown'), value: Number(r[yField] ?? 0) }))
          .filter(d => d.value > 0)
          .sort((a, b) => b.value - a.value);
        // Group tiny tail slices when > 10 categories so the donut is always crisp & readable!
        const pieData = sorted.length > 10
          ? [
              ...sorted.slice(0, 10),
              { name: 'Other (' + (sorted.length - 10) + ')', value: Math.round(sorted.slice(10).reduce((a, b) => a + b.value, 0) * 100) / 100 }
            ]
          : sorted;
        return {
          color: palette,
          tooltip: { trigger: 'item', formatter: '{b}: <strong>{c}</strong> ({d}%)' },
          legend: { type: 'scroll', bottom: 4, left: 16, right: 16, textStyle: { color: txt, fontSize: 11 } },
          series: [{
            type: 'pie',
            center: ['50%', '45%'],
            radius: cfg.chartType === 'donut' ? ['44%', '68%'] : '66%',
            avoidLabelOverlap: true,
            label: { show: pieData.length <= 12, color: txt, fontSize: 11, formatter: '{b}: {d}%' },
            data: pieData
          }]
        };
      }

      if (cfg.chartType === 'treemap') {
        return {
          color: palette, tooltip: { formatter: (p) => p.name + ': ' + fmtNum(p.value, cfg.numberFormat, cfg.currencySymbol) },
          series: [{
            type: 'treemap', roam: false, breadcrumb: { show: false },
            label: { show: true, formatter: '{b}' },
            data: rows.map(r => ({ name: String(r[xField] ?? r[cfg.seriesField]), value: Number(r[yField] ?? 0) }))
          }]
        };
      }

      if (cfg.chartType === 'funnel') {
        return {
          color: palette, tooltip: { trigger: 'item' },
          series: [{
            type: 'funnel', left: '8%', right: '8%', top: 10, bottom: 10, sort: 'descending',
            label: { show: true, position: 'inside', color: '#fff' },
            data: rows.map(r => ({ name: String(r[xField]), value: Number(r[yField] ?? 0) }))
          }]
        };
      }

      if (cfg.chartType === 'waterfall') {
        let running = 0;
        const baseData = [], posData = [], negData = [];
        for (const v of vals) {
          if (v >= 0) { baseData.push(running); posData.push(v); negData.push('-'); }
          else { baseData.push(running + v); posData.push('-'); negData.push(Math.abs(v)); }
          running += v;
        }
        return {
          tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
          grid: { left: 55, right: 16, top: 20, bottom: 40 },
          xAxis: { type: 'category', data: labels, axisLabel: { color: txt } },
          yAxis: { type: 'value', axisLabel: { color: txt }, splitLine: { lineStyle: { color: gridLine } } },
          series: [
            { type: 'bar', stack: 'wf', itemStyle: { color: 'transparent' }, data: baseData },
            { name: 'Positive', type: 'bar', stack: 'wf', itemStyle: { color: '#10b981', borderRadius: [4,4,0,0] }, data: posData },
            { name: 'Negative', type: 'bar', stack: 'wf', itemStyle: { color: '#f43f5e', borderRadius: [4,4,0,0] }, data: negData }
          ]
        };
      }

      if (cfg.chartType === 'heatmap' && cfg.seriesField) {
        const xs = [...new Set(rows.map(r => String(r[xField])))];
        const ys = [...new Set(rows.map(r => String(r[cfg.seriesField])))];
        const pts = rows.map(r => [xs.indexOf(String(r[xField])), ys.indexOf(String(r[cfg.seriesField])), Number(r[yField] ?? 0)]);
        const vals = pts.map(p => p[2]);
        const minV = Math.min(...vals, 0);
        const maxV = Math.max(...vals, 1);
        const hasNeg = minV < 0;
        const stops = hasNeg
          ? ['#2166ac', '#67a9cf', '#f7f7f7', '#ef8a62', '#b2182b']
          : ['#e5f5f9', '#99d8c9', '#2ca25f', '#00441b'];
        // Cell text color: dark on light, light on dark (WCAG contrast), diverging-aware
        // Plain JS: this runs in the exported page. ECharts passes the label params, the value is p.value[2].
        const cellTextColor = (p) => {
          const v = Array.isArray(p && p.value) ? Number(p.value[2]) : Number(p);
          const t = maxV === minV ? 1 : (v - minV) / (maxV - minV);
          const c = Math.max(0, Math.min(1, t));
          const bright = hasNeg ? (c <= 0.5 ? 1 - c * 0.6 : c * 0.6) : 1 - c * 0.7;
          return bright > 0.55 ? '#1a1a1a' : '#ffffff';
        };
        return {
          tooltip: { position: 'top' },
          grid: { left: 95, right: 20, top: 16, bottom: 60 },
          xAxis: { type: 'category', data: xs, axisLabel: { color: txt, fontSize: 10, interval: 0 }, axisLine: { show: false } },
          yAxis: { type: 'category', data: ys, axisLabel: { color: txt, fontSize: 10, interval: 0 }, axisLine: { show: false }, inverse: true },
          visualMap: { min: minV, max: maxV, calculable: true, orient: 'horizontal', left: 'center', bottom: 10, textStyle: { color: txt, fontSize: 10 }, inRange: { color: stops }, seriesIndex: 0 },
          series: [{
            type: 'heatmap',
            data: pts,
            label: { show: true, fontSize: 9, fontWeight: 'bold', formatter: (p) => fmtNum(p.value[2], 'compact', ''), color: cellTextColor },
            itemStyle: { borderWidth: 1, borderColor: '#ffffff' },
            emphasis: { itemStyle: { borderWidth: 2, borderColor: '#3b82f6' }, label: { show: true, fontSize: 10, fontWeight: 'bold' } }
          }]
        };
      }

      // Bar, Horizontal Bar, Stacked Bar, Line, Area, Combo
      const isHorizontal = cfg.chartType === 'bar_horizontal';
      const isStacked = cfg.chartType === 'bar_stacked' || cfg.chartType === 'area_stacked';
      const activeYFields = (cfg.chartType === 'combo' && cfg.secondaryYField && yFields.length > 1)
        ? yFields.filter(f => f !== cfg.secondaryYField)
        : yFields;
      let autoDual = false;
      let rightField = cfg.chartType === 'combo' ? cfg.secondaryYField : null;
      if (!isHorizontal && !isStacked && !rightField && activeYFields.length === 2) {
        const m0 = Math.max(0, ...rows.map(r => Math.abs(Number(r[activeYFields[0]] ?? 0))));
        const m1 = Math.max(0, ...rows.map(r => Math.abs(Number(r[activeYFields[1]] ?? 0))));
        const f0 = inferFieldFmt(activeYFields[0], cfg);
        const f1 = inferFieldFmt(activeYFields[1], cfg);
        const ratio = (m0 > 0 && m1 > 0) ? Math.max(m0 / m1, m1 / m0) : 1;
        if (ratio >= 8 || f0 !== f1) { autoDual = true; rightField = activeYFields[1]; }
      }
      const series = activeYFields.map((yf, idx) => ({
        name: yf.replace(/_/g, ' '),
        type: (cfg.chartType === 'line' || cfg.chartType === 'area' || cfg.chartType === 'area_stacked') ? 'line' : 'bar',
        yAxisIndex: (autoDual && idx === 1) ? 1 : 0,
        stack: isStacked ? 'stack1' : undefined,
        smooth: cfg.smoothLine !== false,
        areaStyle: (cfg.chartType === 'area' || cfg.chartType === 'area_stacked') ? { opacity: 0.25 } : undefined,
        itemStyle: { borderRadius: isHorizontal ? [0,5,5,0] : (cfg.chartType.startsWith('bar') ? [5,5,0,0] : 0) },
        data: rows.map(r => Number(r[yf] ?? 0))
      }));
      if (cfg.chartType === 'combo' && cfg.secondaryYField) {
        series.push({
          name: cfg.secondaryYField.replace(/_/g, ' '), type: 'line', yAxisIndex: 1, smooth: true,
          lineStyle: { width: 3 }, data: rows.map(r => Number(r[cfg.secondaryYField] ?? 0))
        });
      }
      const hasRight = Boolean(rightField);
      const leftFmt = inferFieldFmt(activeYFields[0], cfg);
      const rightFmt = inferFieldFmt(rightField, cfg);
      const catAxis = {
        type: 'category', data: labels,
        axisLabel: isHorizontal
          ? { color: txt, interval: 0, width: 220, overflow: 'break', fontSize: 11 }
          : { color: txt, interval: labels.length <= 22 ? 0 : 'auto', rotate: labels.length > 10 ? 32 : 0, fontSize: 10.5 }
      };
      const valAxis = { type: 'value', axisLabel: { color: txt, formatter: (v) => fmtNum(v, leftFmt, cfg.currencySymbol) }, splitLine: { lineStyle: { color: gridLine } } };
      const needZoom = labels.length > 18;
      return {
        color: palette,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { color: txt } },
        grid: { containLabel: true, left: 16, right: isHorizontal && needZoom ? 44 : (hasRight ? 48 : 24), top: 36, bottom: !isHorizontal && needZoom ? 46 : 24 },
        dataZoom: needZoom
          ? (isHorizontal
              ? [{ type: 'inside', yAxisIndex: 0, startValue: 0, endValue: 15 }, { type: 'slider', yAxisIndex: 0, width: 14, right: 6, startValue: 0, endValue: 15 }]
              : [{ type: 'inside', xAxisIndex: 0, startValue: 0, endValue: 17 }, { type: 'slider', xAxisIndex: 0, height: 16, bottom: 6, startValue: 0, endValue: 17 }])
          : undefined,
        xAxis: isHorizontal ? valAxis : catAxis,
        yAxis: isHorizontal
          ? catAxis
          : hasRight
            ? [valAxis, { type: 'value', axisLabel: { color: txt, formatter: (v) => fmtNum(v, rightFmt, cfg.currencySymbol) }, splitLine: { show: false } }]
            : valAxis,
        series
      };
    }

    function renderAll() {
      CHARTS.forEach(c => c.dispose());
      CHARTS = [];
      const page = BUNDLE.dashboard.pages[ACTIVE_PAGE] || BUNDLE.dashboard.pages[0];

      // Segmented Executive Page Tabs + Bookmarks
      const tabsEl = document.getElementById('tabs');
      tabsEl.innerHTML = '';
      const landingIdx = BUNDLE.dashboard.pages.findIndex(p => p.kind === 'landing');
      let detailsIdx = BUNDLE.dashboard.pages.findIndex(p => p.kind === 'details');
      if (detailsIdx < 0) {
        detailsIdx = BUNDLE.dashboard.pages.findIndex(p =>
          p.cards.some(c => {
            const cd = BUNDLE.cardData[c.id];
            return cd && (cd.chartConfig.chartType === 'table' || cd.chartConfig.chartType === 'pivot');
          })
        );
      }
      const strip = document.createElement('div');
      strip.className = 'tab-strip';
      BUNDLE.dashboard.pages.forEach((p, idx) => {
        const b = document.createElement('button');
        b.className = 'tab' + (idx === ACTIVE_PAGE ? ' active' : '');
        b.textContent = p.name;
        b.onclick = () => { ACTIVE_PAGE = idx; renderAll(); };
        strip.appendChild(b);
      });
      tabsEl.appendChild(strip);
      if ((BUNDLE.dashboard.bookmarks || []).length > 0) {
        const bmWrap = document.createElement('div');
        bmWrap.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;';
        (BUNDLE.dashboard.bookmarks || []).forEach((bm) => {
          const b = document.createElement('button');
          b.className = 'pill';
          b.textContent = '★ ' + bm.name;
          b.onclick = () => {
            ACTIVE_PAGE = bm.pageIndex || 0;
            ACTIVE_FILTERS = Object.assign({}, bm.filters || {});
            CROSS_FILTER = bm.crossFilter || null;
            WHATIF_PCT = bm.whatIfPct || 0;
            renderAll();
          };
          bmWrap.appendChild(b);
        });
        tabsEl.appendChild(bmWrap);
      }

      // Light Luminous Animated Executive Page Hero Banner + Home Button
      let bannerEl = document.getElementById('page-banner');
      if (!bannerEl) {
        bannerEl = document.createElement('div');
        bannerEl.id = 'page-banner';
        tabsEl.parentNode.insertBefore(bannerEl, tabsEl.nextSibling);
      }
      if (BUNDLE.dashboard.pages.length > 1) {
        const heroTheme = OFFLINE_THEMES[ACTIVE_PAGE % OFFLINE_THEMES.length];
        const heroIconKey = pickIconKey(page.name, undefined, page.kind);
        bannerEl.className = 'hero-banner wt-fade-up wt-sheen';
        bannerEl.style.display = 'flex';
        bannerEl.innerHTML =
          '<div class="card-glow" style="left:-40px;top:-40px;background:' + heroTheme.glow + ';"></div>' +
          '<div class="card-glow" style="right:-50px;bottom:-50px;background:rgba(14,165,233,0.12);"></div>' +
          '<div class="hero-left">' +
            '<div class="wt-icon-float" style="margin-top:4px;">' + iconSvg(heroIconKey, 40, heroTheme.color, heroTheme.shadow) + '</div>' +
            '<div style="min-width:0;">' +
              '<div class="hero-pill" style="background:' + heroTheme.soft + ';color:' + heroTheme.color + ';border-color:' + heroTheme.border + ';"><span class="hero-dot"></span><span>' + escHtml(page.name) + '</span></div>' +
              '<div class="hero-title font-display">' + escHtml(BUNDLE.dashboard.name) + '</div>' +
              (page.description ? '<div class="hero-desc">' + escHtml(page.description) + '</div>' : '') +
            '</div>' +
          '</div>';
        if (landingIdx >= 0 && ACTIVE_PAGE !== landingIdx) {
          const homeBtn = document.createElement('button');
          homeBtn.className = 'hero-home-btn';
          homeBtn.innerHTML = iconSvg('home', 15, 'currentColor') + '<span>Home</span>';
          homeBtn.onclick = () => { ACTIVE_PAGE = landingIdx; renderAll(); };
          bannerEl.appendChild(homeBtn);
        }
      } else {
        bannerEl.style.display = 'none';
      }

      // Show Executive Intelligence Brief on first / landing page
      const execBox = document.getElementById('exec-box');
      if (execBox) execBox.style.display = ((BUNDLE.dashboard.executiveBrief || BUNDLE.dashboard.executiveSummary) && (ACTIVE_PAGE === 0 || page.kind === 'landing')) ? 'block' : 'none';

      // Slicers + What-If + Show All Data (Details)
      const slicerEl = document.getElementById('slicer-bar');
      slicerEl.innerHTML = '';
      if (page.kind === 'details') {
        const showAll = document.createElement('button');
        showAll.className = 'btn btn-primary';
        showAll.textContent = '↺ Show All Data';
        showAll.onclick = () => { ACTIVE_FILTERS = {}; CROSS_FILTER = null; WHATIF_PCT = 0; renderAll(); };
        slicerEl.appendChild(showAll);
      }
      const showMoreSlicers = Boolean(window.__WTBI_MORE_SLICERS__);
      const pageSlicersAll = page.slicers || [];
      const hasActiveExtra = pageSlicersAll.slice(5).some(sl => ACTIVE_FILTERS[sl.column] && ACTIVE_FILTERS[sl.column] !== 'ALL');
      const visibleSlicers = (showMoreSlicers || hasActiveExtra) ? pageSlicersAll : pageSlicersAll.slice(0, 5);
      for (const sl of visibleSlicers) {
        const grp = document.createElement('div');
        grp.className = 'slicer-group';
        const lbl = document.createElement('span');
        lbl.className = 'slicer-label';
        lbl.textContent = sl.label + ':';
        grp.appendChild(lbl);
        const opts = BUNDLE.slicerOptions[sl.column] || [];
        const isMon = sl.column.startsWith('__month__:');
        if (sl.type === 'pills' && opts.length <= 8 && !isMon) {
          ['ALL', ...opts].forEach(o => {
            const pBtn = document.createElement('button');
            pBtn.className = 'pill' + ((ACTIVE_FILTERS[sl.column] || 'ALL') === o ? ' active' : '');
            pBtn.textContent = o === 'ALL' ? 'All' : o;
            pBtn.onclick = () => { ACTIVE_FILTERS[sl.column] = o; renderAll(); };
            grp.appendChild(pBtn);
          });
        } else {
          const sel = document.createElement('select');
          sel.className = 'slicer-select';
          const allLabel = isMon ? (opts[0] ? ('All Months (MTD: ' + fmtMonthOpt(opts[0]) + ')') : 'All Months') : ('All ' + sl.label);
          sel.innerHTML = '<option value="ALL">' + allLabel + '</option>' + opts.map(o => '<option value="' + o.replace(/"/g, '&quot;') + '"' + (ACTIVE_FILTERS[sl.column] === o ? ' selected' : '') + '>' + (isMon ? fmtMonthOpt(o) : o) + '</option>').join('');
          sel.onchange = () => { ACTIVE_FILTERS[sl.column] = sel.value; renderAll(); };
          grp.appendChild(sel);
        }
        slicerEl.appendChild(grp);
      }

      if (pageSlicersAll.length > 5) {
        const moreBtn = document.createElement('button');
        moreBtn.className = 'pill';
        const expanded = showMoreSlicers || hasActiveExtra;
        moreBtn.textContent = expanded ? 'Less Filters' : ('+ More Filters (' + (pageSlicersAll.length - 5) + ')');
        moreBtn.onclick = () => { window.__WTBI_MORE_SLICERS__ = !expanded; renderAll(); };
        slicerEl.appendChild(moreBtn);
      }

      if ((page.whatIfParams || []).length > 0) {
        const wi = page.whatIfParams[0];
        const grp = document.createElement('div');
        grp.className = 'slicer-group';
        grp.innerHTML = '<span class="slicer-label">' + wi.label + ':</span><input type="range" min="' + wi.min + '" max="' + wi.max + '" step="' + wi.step + '" value="' + WHATIF_PCT + '" id="wi-range" /><strong style="font-size:12px;color:var(--accent)">' + (WHATIF_PCT > 0 ? '+' : '') + WHATIF_PCT + '%</strong>';
        slicerEl.appendChild(grp);
        grp.querySelector('#wi-range').oninput = (e) => { WHATIF_PCT = Number(e.target.value); renderAll(); };
      }

      if (CROSS_FILTER && detailsIdx >= 0 && ACTIVE_PAGE !== detailsIdx) {
        const dtBtn = document.createElement('button');
        dtBtn.className = 'btn btn-primary';
        dtBtn.textContent = '↗ Drill Through to ' + BUNDLE.dashboard.pages[detailsIdx].name + ' (' + CROSS_FILTER.col.replace(/_/g, ' ') + ' = ' + CROSS_FILTER.val + ')';
        dtBtn.onclick = () => {
          ACTIVE_FILTERS = Object.assign({}, ACTIVE_FILTERS, { [CROSS_FILTER.col]: CROSS_FILTER.val });
          ACTIVE_PAGE = detailsIdx;
          renderAll();
        };
        slicerEl.appendChild(dtBtn);
      }

      if (CROSS_FILTER || Object.values(ACTIVE_FILTERS).some(v => v && v !== 'ALL') || WHATIF_PCT !== 0) {
        const rst = document.createElement('button');
        rst.className = 'btn';
        rst.textContent = CROSS_FILTER ? ('Clear Selection: ' + CROSS_FILTER.col.replace(/_/g, ' ') + ' = ' + CROSS_FILTER.val) : 'Reset Filters';
        rst.onclick = () => { ACTIVE_FILTERS = {}; CROSS_FILTER = null; WHATIF_PCT = 0; renderAll(); };
        slicerEl.appendChild(rst);
      }

      // Hide empty slicer bar when no slicers/controls exist
      slicerEl.style.display = slicerEl.children.length > 0 ? 'flex' : 'none';

      // Cards Grid (including Center-Aligned Animated Landing Page Hub!)
      const gridEl = document.getElementById('grid');
      gridEl.innerHTML = '';
      if (page.kind === 'landing') {
        BUNDLE.dashboard.pages.forEach((p, idx) => {
          if (p.kind === 'landing') return;
          const theme = OFFLINE_THEMES[(idx > 0 ? idx - 1 : idx) % OFFLINE_THEMES.length];
          const iconKey = pickIconKey(p.name, undefined, p.kind);
          const hub = document.createElement('div');
          hub.className = 'card hub-card wt-fade-up wt-sheen';
          hub.style.gridColumn = 'span 4';
          hub.style.animationDelay = (idx * 65) + 'ms';
          hub.onclick = () => { ACTIVE_PAGE = idx; renderAll(); };
          hub.innerHTML =
            '<div class="card-glow" style="top:-40px;left:50%;transform:translateX(-50%);background:' + theme.glow + ';"></div>' +
            '<span class="hub-pill" style="background:' + theme.soft + ';color:' + theme.color + ';border-color:' + theme.border + ';">' + p.cards.length + ' ' + (p.cards.length === 1 ? 'visual' : 'visuals') + '</span>' +
            '<div class="wt-icon-float" style="margin-top:8px;animation-delay:' + (idx * 0.45) + 's;">' + iconSvg(iconKey, 44, theme.color, theme.shadow) + '</div>' +
            '<div class="hub-title font-display">' + escHtml(p.name) + '</div>' +
            '<div class="hub-desc">' + escHtml(p.description || ('Explore ' + p.cards.length + ' interactive visuals and drill-through metrics.')) + '</div>' +
            '<div class="hub-cta"><span>Explore View</span><span class="hub-arrow" style="background:' + theme.soft + ';color:' + theme.color + ';">→</span></div>';
          gridEl.appendChild(hub);
        });
        return;
      }

      const LOCAL_FILTERS = window.__WTBI_LOCAL_FILTERS__ || (window.__WTBI_LOCAL_FILTERS__ = {});
      const CARD_TYPE_OVERRIDES = window.__WTBI_CARD_TYPES__ || (window.__WTBI_CARD_TYPES__ = {});

      let cardCounter = 0;
      for (const card of page.cards) {
        const payload = BUNDLE.cardData[card.id];
        if (!payload) continue;
        const cIdx = cardCounter++;
        const theme = OFFLINE_THEMES[cIdx % OFFLINE_THEMES.length];
        const baseRows = computeRowsForCard(payload);
        const cfg = Object.assign({}, payload.chartConfig, CARD_TYPE_OVERRIDES[card.id] ? { chartType: CARD_TYPE_OVERRIDES[card.id] } : {});
        const isKpi = cfg.chartType === 'kpi' || cfg.chartType === 'gauge';
        const iconKey = pickIconKey(payload.title, cfg.chartType);

        // Per-visual dynamic filter bar (up to 6 filterable dimensions — works universally on ANY dataset!)
        const cardLocal = LOCAL_FILTERS[card.id] || {};
        const filterDims = [];
        if (baseRows.length > 1 && cfg.chartType !== 'kpi' && cfg.chartType !== 'multi_kpi') {
          const { textCols } = inferFields(cfg, baseRows);
          for (const tc of textCols) {
            const uniq = [...new Set(baseRows.map(r => String(r[tc] ?? '')).filter(Boolean))].sort();
            if (uniq.length >= 2 && uniq.length <= 2000) filterDims.push({ col: tc, vals: uniq });
            if (filterDims.length >= 10) break;
          }
        }
        const rows = baseRows.filter(r =>
          Object.entries(cardLocal).every(([c, v]) => !v || v === 'ALL' || String(r[c] ?? '') === String(v))
        );

        const el = document.createElement('div');
        el.className = 'card wt-fade-up' + (isKpi ? ' is-kpi wt-sheen' : '');
        el.style.gridColumn = 'span ' + Math.min(12, Math.max(3, card.w || 6));
        el.style.animationDelay = Math.min(cIdx * 45, 360) + 'ms';

        const glow = document.createElement('div');
        glow.className = 'card-glow';
        glow.style.cssText = isKpi
          ? ('top:-40px;left:50%;transform:translateX(-50%);background:' + theme.glow + ';')
          : ('top:-48px;right:-48px;background:' + theme.glow + ';');
        el.appendChild(glow);

        const head = document.createElement('div');
        head.className = 'card-head';
        head.innerHTML =
          '<div class="card-head-left">' +
            '<div class="' + (isKpi ? 'wt-icon-float' : '') + '" style="' + (isKpi ? 'animation-delay:' + (cIdx * 0.4) + 's;' : 'margin-top:2px;') + '">' +
              iconSvg(iconKey, isKpi ? 36 : 20, theme.color, theme.shadow) +
            '</div>' +
            '<div style="min-width:0;">' +
              '<div class="card-title font-display">' + escHtml(payload.title) + '</div>' +
              (payload.subtitle ? '<div class="card-sub">' + escHtml(payload.subtitle) + '</div>' : '') +
            '</div>' +
          '</div>';
        const actions = document.createElement('div');
        actions.className = 'card-actions';
        if (cfg.chartType !== 'kpi' && cfg.chartType !== 'multi_kpi') {
          const typeSel = document.createElement('select');
          typeSel.className = 'slicer-select';
          typeSel.style.cssText = 'padding:3px 8px;font-size:11px;';
          const typeOpts = ['bar', 'bar_horizontal', 'bar_stacked', 'donut', 'pie', 'line', 'area', 'treemap', 'funnel', 'map', 'cards', 'table'];
          typeSel.innerHTML = typeOpts.map(t => '<option value="' + t + '"' + (cfg.chartType === t ? ' selected' : '') + '>' + t.replace(/_/g, ' ') + '</option>').join('');
          typeSel.onchange = () => { CARD_TYPE_OVERRIDES[card.id] = typeSel.value; renderAll(); };
          actions.appendChild(typeSel);

          const fBtn = document.createElement('button');
          fBtn.className = 'icon-btn';
          fBtn.textContent = 'Expand';
          fBtn.onclick = () => openFocus(card.id, payload.title, cfg, rows);
          actions.appendChild(fBtn);
        }
        if (actions.children.length > 0) head.appendChild(actions);
        el.appendChild(head);

        if (filterDims.length > 0) {
          const fBar = document.createElement('div');
          fBar.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;padding:6px 10px;border-radius:10px;background:var(--surface2);border:1px solid var(--border);font-size:11px;';
          fBar.innerHTML = '<strong style="color:var(--primary);">Filter:</strong>';
          filterDims.forEach(d => {
            const lbl = document.createElement('span');
            lbl.style.opacity = '0.75';
            lbl.textContent = d.col.replace(/_/g, ' ') + ':';
            const sel = document.createElement('select');
            sel.className = 'slicer-select';
            sel.style.cssText = 'padding:3px 8px;font-size:11px;max-width:165px;';
            sel.innerHTML = '<option value="ALL">All (' + d.vals.length + ')</option>' + d.vals.map(v => '<option value="' + v.replace(/"/g, '&quot;') + '"' + (cardLocal[d.col] === v ? ' selected' : '') + '>' + v + '</option>').join('');
            sel.onchange = () => {
              LOCAL_FILTERS[card.id] = Object.assign({}, cardLocal, { [d.col]: sel.value });
              renderAll();
            };
            fBar.appendChild(lbl);
            fBar.appendChild(sel);
          });
          if (Object.values(cardLocal).some(v => v && v !== 'ALL')) {
            const clr = document.createElement('button');
            clr.className = 'icon-btn';
            clr.textContent = '× Reset';
            clr.onclick = () => { LOCAL_FILTERS[card.id] = {}; renderAll(); };
            fBar.appendChild(clr);
          }
          el.appendChild(fBar);
        }

        let pendingChartBox = null;
        if (cfg.chartType === 'kpi') {
          const { yField } = inferFields(cfg, rows);
          const val = rows[0]?.[yField] ?? Object.values(rows[0] || {})[0] ?? 0;
          const wrap = document.createElement('div');
          wrap.className = 'kpi-wrap';
          const delta = cfg.kpiDeltaPercent;
          const niceLabel = (yField || '').replace(/_pct$/i, ' %').replace(/_/g, ' ');
          wrap.innerHTML =
            '<div class="kpi-value font-display">' + (/(^|[^a-z])(mom|qoq|yoy|change|growth|delta)([^a-z]|$)/i.test((yField || '') + ' ' + (cfg.title || '')) && Number(val) > 0 ? '+' : '') + fmtNum(val, cfg.numberFormat, cfg.currencySymbol) + '</div>' +
            (payload.__filterNote ? '<div style="font-size:10.5px;color:#b45309;margin-top:4px;">' + escHtml(payload.__filterNote) + '</div>' : '') +
            (niceLabel ? '<div class="kpi-label"><span class="kpi-dot" style="background:' + theme.color + ';"></span><span>' + escHtml(niceLabel) + '</span></div>' : '') +
            (delta !== undefined ? '<div class="kpi-delta ' + (delta >= 0 ? 'pos' : 'neg') + '">' + (delta >= 0 ? '▲ +' : '▼ ') + delta + '% ' + escHtml(cfg.kpiComparisonText || '') + '</div>' : '');
          el.appendChild(wrap);
        } else if (cfg.chartType === 'multi_kpi') {
          const row = rows[0] || {};
          const pal = BUNDLE.palettes[cfg.palette] || BUNDLE.palettes.powerbi;
          const wrap = document.createElement('div');
          wrap.style.cssText = 'position:relative;z-index:2;display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;';
          Object.entries(row).forEach(([k, v], i) => {
            const c = pal[i % pal.length];
            const tile = document.createElement('div');
            tile.style.cssText = 'padding:16px 14px;border-radius:14px;border:1px solid ' + c + '40;background:' + c + '0F;text-align:center;';
            tile.innerHTML = '<div class="font-display" style="font-size:26px;font-weight:800;font-variant-numeric:tabular-nums;">' + fmtNum(v, /pct|share|percent/i.test(k) ? 'percent' : cfg.numberFormat, cfg.currencySymbol) + '</div><div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;opacity:0.75;margin-top:6px;display:inline-flex;align-items:center;gap:6px;"><span style="width:6px;height:6px;border-radius:999px;background:' + c + ';"></span>' + escHtml(k.replace(/_/g, ' ')) + '</div>';
            wrap.appendChild(tile);
          });
          el.appendChild(wrap);
        } else if (cfg.chartType === 'cards') {
          const { textCols, numCols } = inferFields(cfg, rows);
          const pal = BUNDLE.palettes[cfg.palette] || BUNDLE.palettes.powerbi;
          const isRecord = cfg.cardStyle === 'record' || (rows.length <= 4 && Object.keys(rows[0] || {}).length >= 4);
          const wrap = document.createElement('div');
          if (isRecord) {
            wrap.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;';
            const podiumColors = ['#16A34A', '#2563EB', '#F97316'];
            rows.slice(0, 6).forEach((r, i) => {
              const badge = textCols[0] ? String(r[textCols[0]] ?? '') : '';
              const title = textCols[1] ? String(r[textCols[1]] ?? '') : badge;
              const col = /won|winner|1st/i.test(badge) ? '#16A34A' : /2nd|3rd/i.test(badge) ? '#F97316' : /runner/i.test(badge) ? '#2563EB' : podiumColors[i % 3];
              const cardDiv = document.createElement('div');
              cardDiv.style.cssText = 'border:2px solid ' + col + ';border-radius:14px;overflow:hidden;text-align:center;';
              const subHtml = textCols.slice(2).map(tc => '<div style="font-size:11px;color:#509EE3;font-weight:600;margin-top:3px;">' + String(r[tc] ?? '') + '</div>').join('');
              const numHtml = numCols.map(nc => '<div style="display:flex;justify-content:space-between;font-size:12px;margin-top:4px;"><span style="opacity:0.75;">' + nc.replace(/_/g, ' ') + '</span><strong>' + fmtNum(r[nc], /pct|share|percent/i.test(nc) ? 'percent' : 'number', cfg.currencySymbol) + '</strong></div>').join('');
              cardDiv.innerHTML = '<div style="background:' + col + ';color:#fff;padding:7px;font-weight:800;font-size:12px;text-transform:uppercase;">' + (badge || ('#' + (i + 1))) + '</div><div style="padding:14px;"><div style="font-size:15px;font-weight:800;">' + title + '</div>' + subHtml + '<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);">' + numHtml + '</div></div>';
              wrap.appendChild(cardDiv);
            });
          } else {
            wrap.style.cssText = 'display:flex;gap:10px;overflow-x:auto;padding-bottom:6px;';
            rows.forEach((r, i) => {
              const c = pal[i % pal.length];
              const tile = document.createElement('div');
              tile.style.cssText = 'min-width:104px;flex-shrink:0;border:1px solid var(--border);border-top:4px solid ' + c + ';border-radius:12px;padding:10px;text-align:center;';
              tile.innerHTML = '<div style="font-size:11px;font-weight:700;">' + String(r[textCols[0]] ?? '').replace(/^.* - /, '') + '</div><div style="font-size:20px;font-weight:800;color:' + c + ';margin-top:4px;">' + fmtNum(r[numCols[0]], 'number', cfg.currencySymbol) + '</div>';
              wrap.appendChild(tile);
            });
          }
          el.appendChild(wrap);
        } else if (cfg.chartType === 'table' || cfg.chartType === 'pivot') {
          const search = document.createElement('input');
          search.className = 'tbl-search';
          search.placeholder = 'Search table rows...';
          const wrap = document.createElement('div');
          wrap.className = 'tbl-wrap';
          const pager = document.createElement('div');
          pager.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;font-size:11px;color:var(--muted);flex-wrap:wrap;';
          let pageSize = 25;
          let pageNum = 0;
          const renderTbl = (qStr) => {
            const filtered = qStr ? rows.filter(r => Object.values(r).some(v => String(v ?? '').toLowerCase().includes(qStr.toLowerCase()))) : rows;
            const effSize = pageSize <= 0 ? Math.max(1, filtered.length) : pageSize;
            const totalPages = Math.max(1, Math.ceil(filtered.length / effSize));
            if (pageNum >= totalPages) pageNum = totalPages - 1;
            const start = pageNum * effSize;
            const slice = filtered.slice(start, start + effSize);
            const cols = payload.columns.map(c => c.name);
            const maxByCol = {};
            cols.forEach(c => { maxByCol[c] = Math.max(...filtered.map(r => Math.abs(Number(r[c]) || 0)), 1); });
            wrap.innerHTML = '<table><thead><tr><th>#</th>' + cols.map(c => '<th>' + c.replace(/_/g, ' ') + '</th>').join('') + '</tr></thead><tbody>' +
              slice.map((r, ri) => '<tr><td><strong>' + (start + ri + 1) + '</strong></td>' + cols.map(c => {
                const v = r[c];
                const isNum = typeof v === 'number';
                if (isNum && cfg.inCellDataBars) {
                  const pct = Math.min(100, Math.round((Math.abs(v) / maxByCol[c]) * 100));
                  return '<td class="data-bar-cell"><div class="data-bar-bg" style="width:' + pct + '%"></div><span style="position:relative">' + v.toLocaleString() + '</span></td>';
                }
                return '<td>' + (isNum ? v.toLocaleString() : String(v ?? '')) + '</td>';
              }).join('') + '</tr>').join('') + '</tbody></table>';
            pager.innerHTML = '<span>Showing <strong>' + (filtered.length ? start + 1 : 0) + '–' + Math.min(filtered.length, start + effSize) + '</strong> of <strong>' + filtered.length.toLocaleString() + '</strong> rows</span>';
            const ctrls = document.createElement('div');
            ctrls.style.cssText = 'display:flex;align-items:center;gap:6px;';
            const szSel = document.createElement('select');
            szSel.className = 'slicer-select';
            szSel.style.cssText = 'padding:2px 6px;font-size:11px;';
            szSel.innerHTML = '<option value="25"' + (pageSize === 25 ? ' selected' : '') + '>25/pg</option><option value="50"' + (pageSize === 50 ? ' selected' : '') + '>50/pg</option><option value="100"' + (pageSize === 100 ? ' selected' : '') + '>100/pg</option><option value="0"' + (pageSize === 0 ? ' selected' : '') + '>All</option>';
            szSel.onchange = () => { pageSize = Number(szSel.value); pageNum = 0; renderTbl(search.value); };
            ctrls.appendChild(szSel);
            if (totalPages > 1) {
              const prevB = document.createElement('button'); prevB.className = 'icon-btn'; prevB.textContent = '‹ Prev'; prevB.disabled = pageNum === 0;
              prevB.onclick = () => { pageNum = Math.max(0, pageNum - 1); renderTbl(search.value); };
              const info = document.createElement('span'); info.textContent = (pageNum + 1) + ' / ' + totalPages;
              const nextB = document.createElement('button'); nextB.className = 'icon-btn'; nextB.textContent = 'Next ›'; nextB.disabled = pageNum >= totalPages - 1;
              nextB.onclick = () => { pageNum = Math.min(totalPages - 1, pageNum + 1); renderTbl(search.value); };
              ctrls.appendChild(prevB); ctrls.appendChild(info); ctrls.appendChild(nextB);
            }
            pager.appendChild(ctrls);
          };
          search.oninput = () => { pageNum = 0; renderTbl(search.value); };
          renderTbl('');
          el.appendChild(search);
          el.appendChild(wrap);
          el.appendChild(pager);
        } else {
          const box = document.createElement('div');
          box.className = 'chart-box';
          box.style.width = '100%';
          box.style.height = cfg.chartType === 'gauge'
            ? '220px'
            : cfg.chartType === 'map'
              ? '440px'
              : cfg.chartType === 'bar_horizontal'
                ? Math.min(620, Math.max(300, rows.length * 34 + 60)) + 'px'
                : '340px';
          el.appendChild(box);
          pendingChartBox = box;
        }

        if (card.drillFilter && detailsIdx >= 0 && ACTIVE_PAGE !== detailsIdx) {
          const dBtn = document.createElement('button');
          dBtn.className = 'drill-pill';
          dBtn.style.cssText = 'background:' + theme.soft + ';color:' + theme.color + ';border-color:' + theme.border + ';' + (isKpi ? 'align-self:center;' : 'align-self:flex-start;');
          dBtn.innerHTML = iconSvg('table', 13, theme.color) + '<span>View details (' + escHtml(card.drillFilter.value) + ')</span><span>→</span>';
          dBtn.onclick = () => {
            ACTIVE_FILTERS = Object.assign({}, ACTIVE_FILTERS, { [card.drillFilter.column]: card.drillFilter.value });
            ACTIVE_PAGE = detailsIdx;
            renderAll();
          };
          el.appendChild(dBtn);
        }

        if (payload.aiInsight) {
          const note = document.createElement('div');
          note.className = 'insight-note';
          note.innerHTML = iconSvg('sparkles', 14, theme.color) + '<span>' + highlightMetricsHtml(payload.aiInsight) + '</span>';
          el.appendChild(note);
        }
        // Attach card to live DOM BEFORE echarts.init() so container has real width & height!
        gridEl.appendChild(el);

        if (pendingChartBox && typeof echarts !== 'undefined') {
          if (!rows || rows.length === 0) {
            pendingChartBox.style.height = '120px';
            pendingChartBox.innerHTML = '<div style="height:100%;display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--muted);">No matching records for the active filter.</div>';
          } else {
            try {
              const chart = echarts.init(pendingChartBox);
              chart.setOption(buildEChartsOption(cfg, rows));
              chart.on('click', (params) => {
                const { xField } = inferFields(cfg, rows);
                if (xField && params.name && !String(params.name).startsWith('Other (')) {
                  if (CROSS_FILTER && CROSS_FILTER.col === xField && CROSS_FILTER.val === params.name) CROSS_FILTER = null;
                  else CROSS_FILTER = { col: xField, val: params.name };
                  renderAll();
                }
              });
              CHARTS.push(chart);
            } catch (chartErr) {
              pendingChartBox.innerHTML = '<div style="padding:16px;font-size:12px;color:var(--danger);">Chart error: ' + String(chartErr) + '</div>';
            }
          }
        }
      }
      requestAnimationFrame(() => CHARTS.forEach(c => { try { c.resize(); } catch {} }));
    }

    let FOCUS_CHART = null;
    let FOCUS_CTX = null;
    function renderFocusContent() {
      if (!FOCUS_CTX) return;
      const { cardId, baseCfg, rows } = FOCUS_CTX;
      const overrides = window.__WTBI_CARD_TYPES__ || (window.__WTBI_CARD_TYPES__ = {});
      const activeType = overrides[cardId] || baseCfg.chartType;
      const cfg = Object.assign({}, baseCfg, { chartType: activeType });
      const box = document.getElementById('focus-chart');
      if (FOCUS_CHART) { FOCUS_CHART.dispose(); FOCUS_CHART = null; }
      box.innerHTML = '';
      if (activeType === 'table' || activeType === 'pivot') {
        box.style.overflow = 'auto';
        const cols = rows[0] ? Object.keys(rows[0]) : [];
        const tbl = document.createElement('table');
        tbl.innerHTML = '<thead><tr>' + cols.map(c => '<th>' + escHtml(c.replace(/_/g, ' ')) + '</th>').join('') + '</tr></thead><tbody>' +
          rows.slice(0, 200).map(r => '<tr>' + cols.map(c => '<td>' + escHtml(typeof r[c] === 'number' ? fmtNum(r[c], /pct|share|percent/i.test(c) ? 'percent' : cfg.numberFormat, cfg.currencySymbol) : String(r[c] ?? '')) + '</td>').join('') + '</tr>').join('') + '</tbody>';
        box.appendChild(tbl);
      } else {
        box.style.overflow = 'hidden';
        FOCUS_CHART = echarts.init(box);
        FOCUS_CHART.setOption(buildEChartsOption(cfg, rows));
        requestAnimationFrame(() => { if (FOCUS_CHART) FOCUS_CHART.resize(); });
      }
    }
    function openFocus(cardId, title, baseCfg, rows) {
      FOCUS_CTX = { cardId, title, baseCfg, rows };
      document.getElementById('focus-title').textContent = title;
      const sel = document.getElementById('focus-type-select');
      const overrides = window.__WTBI_CARD_TYPES__ || (window.__WTBI_CARD_TYPES__ = {});
      const curType = overrides[cardId] || baseCfg.chartType;
      const typeOpts = ['bar', 'bar_horizontal', 'bar_stacked', 'donut', 'pie', 'line', 'area', 'treemap', 'funnel', 'map', 'table'];
      sel.innerHTML = typeOpts.map(t => '<option value="' + t + '"' + (curType === t ? ' selected' : '') + '>' + t.replace(/_/g, ' ') + '</option>').join('');
      sel.onchange = () => {
        overrides[cardId] = sel.value;
        renderFocusContent();
        renderAll();
      };
      document.getElementById('focus-modal').style.display = 'flex';
      renderFocusContent();
    }
    function closeFocus() {
      document.getElementById('focus-modal').style.display = 'none';
      if (FOCUS_CHART) { FOCUS_CHART.dispose(); FOCUS_CHART = null; }
      FOCUS_CTX = null;
    }

    function boot(bundle) {
      BUNDLE = bundle;
      document.getElementById('lock-screen').style.display = 'none';
      // Same dashboard UI as the app (React DashboardPage, read-only, embedded data); legacy renderer is the fallback.
      if (window.WTDashboard) {
        const root = document.getElementById('wt-dashboard-root');
        root.style.display = 'block';
        if (window.WTDashboard.mount(root, bundle)) return;
        root.style.display = 'none';
      }
      document.getElementById('app').style.display = 'block';
      document.getElementById('brand-logo').textContent = bundle.branding.logoText || 'WT';
      document.getElementById('dash-title').textContent = bundle.dashboard.name;
      document.getElementById('dash-sub').textContent = (bundle.dashboard.clientSubtitle || bundle.branding.appName) + ' • Exported ' + new Date(bundle.exportedAt).toLocaleDateString();
      document.getElementById('row-badge').textContent = '100% Offline Interactive • ' + bundle.totalSourceRows.toLocaleString() + ' source rows';
      document.getElementById('footer-text').textContent = bundle.branding.footerText || 'Delivered with WonderTech BI';

      if (bundle.dashboard.executiveBrief || bundle.dashboard.executiveSummary) {
        const box = document.getElementById('exec-box');
        box.style.display = 'block';
        box.style.padding = '0';
        box.style.border = 'none';
        box.style.background = 'transparent';
        // Same React brief component as the app (standalone bundle in <head>); static HTML only if it is missing.
        if (window.WTBrief) {
          window.WTBrief.mount(box, ${scriptJson(briefMountData(dashboard))});
        } else {
          box.innerHTML = ${JSON.stringify(renderExecutiveBriefExportHtml(dashboard))};
          ${EXECUTIVE_BRIEF_EXPORT_JS}
        }
      }

      document.getElementById('theme-btn').onclick = () => {
        const cur = document.documentElement.getAttribute('data-theme');
        document.documentElement.setAttribute('data-theme', cur === 'light' ? 'dark' : 'light');
        renderAll();
      };
      document.getElementById('csv-btn').onclick = () => {
        const rows = getFilteredCube();
        if (!rows.length) return;
        const cols = Object.keys(rows[0]);
        const csv = [cols.join(','), ...rows.map(r => cols.map(c => JSON.stringify(r[c] ?? '')).join(','))].join('\\n');
        const blob = new Blob([csv], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'filtered_dashboard_data.csv';
        a.click();
      };

      window.addEventListener('resize', () => CHARTS.forEach(c => c.resize()));
      renderAll();
    }

    if (RAW_ENVELOPE.encrypted) {
      document.getElementById('lock-screen').style.display = 'flex';
      document.getElementById('unlock-btn').onclick = async () => {
        const pw = document.getElementById('unlock-pass').value;
        try {
          const decoded = await decryptPayload(RAW_ENVELOPE, pw);
          boot(decoded);
        } catch {
          document.getElementById('unlock-err').textContent = 'Incorrect password. Please try again.';
        }
      };
    } else {
      boot(RAW_ENVELOPE.data);
    }
  </script>
</body>
</html>`;

  assertExportScriptsRun(html);
  return { filename, html };
}

/**
 * Every inline <script> of an export must be valid browser JavaScript: one syntax error (e.g. TypeScript syntax in
 * a template) leaves the whole report blank. Fail the export with a clear error instead of delivering a blank file.
 */
function assertExportScriptsRun(html: string): void {
  for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/application\/(json|octet-stream)/.test(m[1])) continue;
    try {
      new vm.Script(m[2]);
    } catch (err) {
      throw new Error(`Export aborted: the report's page script is invalid (${err instanceof Error ? err.message : String(err)}). Rebuild and restart the API.`);
    }
  }
}

export async function generateDashboardExcelWorkbook(
  workspaceId: string,
  dashboardId: string
): Promise<{ filename: string; buffer: Buffer }> {
  const dashboard = store.data.dashboards.find((d) => d.id === dashboardId && d.workspaceId === workspaceId);
  if (!dashboard) throw new Error('Dashboard not found');

  const wb = XLSX.utils.book_new();
  const summaryRows = [
    { Field: 'Report Title', Value: dashboard.name },
    { Field: 'Client', Value: dashboard.clientSubtitle || '' },
    { Field: 'Prepared By', Value: store.data.branding.freelancerName },
    { Field: 'Exported At', Value: new Date().toISOString() },
    { Field: 'Executive Summary', Value: dashboard.executiveBrief?.verdict || dashboard.executiveSummary || '' },
    ...(dashboard.recommendations || []).map((rec, i) => ({ Field: `Recommendation ${i + 1}`, Value: rec }))
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Executive Summary');

  const resolvedBrief = resolveExportBrief(dashboard);
  if (resolvedBrief && (resolvedBrief.findings.length > 0 || resolvedBrief.actions.length > 0)) {
    if (resolvedBrief.findings.length > 0) {
      const findingRows = resolvedBrief.findings.map((f) => ({
        Pillar: f.pillar || 'drivers',
        Title: f.title || '',
        Finding: f.text || ''
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(findingRows), 'Deep Findings');
    }
    if (resolvedBrief.actions.length > 0) {
      const actionRows = resolvedBrief.actions.map((a) => ({
        Priority: a.priority,
        Owner: a.owner || '',
        Title: a.title,
        Scope: a.scope || '',
        Action: a.action,
        Steps: (a.steps || []).map((s, i) => `${i + 1}. ${s}`).join(' | '),
        DataEvidence: a.rationale || '',
        ExpectedImpact: a.expectedImpact || '',
        KPIToTrack: a.kpi || ''
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(actionRows), 'Decision Playbook');
    }
  }

  const usedSheetNames = new Set(['Executive Summary']);
  for (const page of dashboard.pages) {
    for (const card of page.cards) {
      if (card.kind !== 'question' || !card.questionId) continue;
      const q = store.data.questions.find((x) => x.id === card.questionId);
      if (!q) continue;
      try {
        const res = await runRawSql(workspaceId, q.sql, { maxRows: 50000 });
        if (res.rows.length === 0) continue;
        let sheetName = q.name.replace(/[\\/?*[\]:]/g, '').slice(0, 28) || 'Data';
        let idx = 2;
        while (usedSheetNames.has(sheetName)) {
          sheetName = `${sheetName.slice(0, 24)}_${idx++}`;
        }
        usedSheetNames.add(sheetName);
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(res.rows), sheetName);
      } catch {
        // skip
      }
    }
  }

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const filename = `${dashboard.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}_DataPack.xlsx`;
  return { filename, buffer };
}

export async function exportWorkspaceProjectBundle(workspaceId: string): Promise<{ filename: string; bundle: Record<string, unknown> }> {
  const ws = store.data.workspaces.find((w) => w.id === workspaceId);
  if (!ws) throw new Error('Workspace not found');
  const schemas = await getAllTableSchemas(workspaceId);
  const tableData: Record<string, Record<string, unknown>[]> = {};
  const truncatedTables: { table: string; exportedRows: number; totalRows: number }[] = [];

  for (const t of schemas) {
    // Export up to 25,000 rows per table in portable JSON archive (larger tables are flagged as truncated)
    const res = await runRawSql(workspaceId, `SELECT * FROM ${quoteIdent(t.name)} LIMIT 25000`, { maxRows: 25000 });
    tableData[t.name] = res.rows;
    if (t.rowCount > res.rows.length) truncatedTables.push({ table: t.name, exportedRows: res.rows.length, totalRows: t.rowCount });
  }

  const bundle = {
    format: 'wondertech-bi-project-v1',
    exportedAt: new Date().toISOString(),
    workspace: ws,
    relationships: store.data.relationships.filter((r) => r.workspaceId === workspaceId),
    measures: store.data.measures.filter((m) => m.workspaceId === workspaceId),
    nodePositions: store.data.nodePositions[workspaceId] || [],
    questions: store.data.questions.filter((q) => q.workspaceId === workspaceId),
    dashboards: store.data.dashboards.filter((d) => d.workspaceId === workspaceId),
    truncatedTables,
    tableData
  };

  const filename = `${ws.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.wtbi.json`;
  return { filename, bundle };
}

export async function importWorkspaceProjectBundle(rawBundle: Record<string, unknown>, ownerId?: string): Promise<{ workspaceId: string }> {
  const wsRaw = (rawBundle?.workspace ?? undefined) as Record<string, unknown> | undefined;
  if (!wsRaw || typeof wsRaw !== 'object') throw Object.assign(new Error('Invalid .wtbi.json project archive'), { statusCode: 400 });

  const newWsId = newId('ws');
  const now = new Date().toISOString();
  store.data.workspaces.unshift({
    id: newWsId,
    name: `${String(wsRaw.name || 'Imported Project')} (Imported)`,
    clientName: String(wsRaw.clientName || 'Client'),
    description: String(wsRaw.description || ''),
    industry: wsRaw.industry ? String(wsRaw.industry) : undefined,
    brandColor: wsRaw.brandColor ? String(wsRaw.brandColor) : '#2563EB',
    ownerId,
    createdAt: now,
    updatedAt: now
  });

  // Restore DuckDB tables
  const tableData = (rawBundle.tableData || {}) as Record<string, Record<string, unknown>[]>;
  const uploadsDir = getUploadsDir();

  for (const [tableName, rows] of Object.entries(tableData)) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const tmp = path.join(uploadsDir, `${newId('imp')}.json`);
    fs.writeFileSync(tmp, JSON.stringify(rows), 'utf-8');
    const ep = tmp.replace(/\\/g, '/').replace(/'/g, "''");
    try {
      await executeStatement(newWsId, `CREATE OR REPLACE TABLE ${quoteIdent(tableName)} AS SELECT * FROM read_json_auto('${ep}')`);
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
  }

  // Remap question IDs & restore metadata
  const qIdMap = new Map<string, string>();
  const questions = (rawBundle.questions || []) as SavedQuestion[];
  for (const q of questions) {
    const mappedId = newId('q');
    qIdMap.set(q.id, mappedId);
    store.data.questions.unshift({ ...q, id: mappedId, workspaceId: newWsId, createdAt: now, updatedAt: now });
  }

  const dashboards = (rawBundle.dashboards || []) as Dashboard[];
  for (const d of dashboards) {
    store.data.dashboards.unshift({
      ...d,
      id: newId('dash'),
      workspaceId: newWsId,
      pages: d.pages.map((p) => ({
        ...p,
        cards: p.cards.map((c) => ({ ...c, questionId: c.questionId ? qIdMap.get(c.questionId) || c.questionId : undefined }))
      })),
      createdAt: now,
      updatedAt: now
    });
  }

  const rels = (rawBundle.relationships || []) as typeof store.data.relationships;
  for (const r of rels) {
    store.data.relationships.push({ ...r, id: newId('rel'), workspaceId: newWsId });
  }
  const measures = (rawBundle.measures || []) as typeof store.data.measures;
  for (const m of measures) {
    store.data.measures.push({ ...m, id: newId('m'), workspaceId: newWsId });
  }

  store.save();
  return { workspaceId: newWsId };
}

// ============================================================================
// Single-Query / Individual Visual Executive Exports (HTML, PDF-Print & Excel)
// Includes full AI Insight, Methodology/Thinking Steps, Summary Stats,
// Interactive Visual, Full Verified Data Table & Verified DuckDB SQL.
// ============================================================================

export interface SingleQueryExportInput {
  workspaceId: string;
  title: string;
  subtitle?: string;
  sql: string;
  chartConfig: SavedQuestion['chartConfig'];
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  insight?: string;
  thinkingSteps?: string[];
  executionMs?: number;
  clientName?: string;
  password?: string;
  printMode?: boolean;
}

function safeSlug(raw: string): string {
  return (raw || 'query_report')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'query_report';
}

function escapeHtmlText(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeNumericSummaryStats(
  rows: Record<string, unknown>[],
  columns: { name: string; type: string }[]
): { column: string; count: number; sum: number; avg: number; min: number; max: number }[] {
  const out: { column: string; count: number; sum: number; avg: number; min: number; max: number }[] = [];
  for (const c of columns) {
    const isNumType = /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|BIGINT|HUGEINT)/i.test(c.type || '');
    const nums: number[] = [];
    for (const r of rows) {
      const v = r[c.name];
      if (v === null || v === undefined || v === '') continue;
      const n = typeof v === 'number' ? v : isNumType ? Number(v) : NaN;
      if (Number.isFinite(n)) nums.push(n);
    }
    if (nums.length === 0) continue;
    let sum = 0;
    let min = nums[0];
    let max = nums[0];
    for (const n of nums) {
      sum += n;
      if (n < min) min = n;
      if (n > max) max = n;
    }
    out.push({
      column: c.name,
      count: nums.length,
      sum: Math.round(sum * 100) / 100,
      avg: Math.round((sum / nums.length) * 100) / 100,
      min: Math.round(min * 100) / 100,
      max: Math.round(max * 100) / 100
    });
  }
  return out;
}

export async function generateSingleQueryExcelWorkbook(
  input: SingleQueryExportInput
): Promise<{ filename: string; buffer: Buffer }> {
  const ws = store.data.workspaces.find((w) => w.id === input.workspaceId);
  const branding = store.data.branding;
  const stats = computeNumericSummaryStats(input.rows, input.columns);
  const wb = XLSX.utils.book_new();

  // Sheet 1: Executive Insight & Full Metadata
  const summaryRows: unknown[][] = [
    ['Report Title', input.title],
    ['Workspace / Client', input.clientName || ws?.clientName || ws?.name || input.workspaceId],
    ['Prepared By', branding.appName || 'WonderTech BI'],
    ['Exported At', new Date().toISOString()],
    ['Visual Type', input.chartConfig?.chartType || 'table'],
    ['Total Rows', input.rows.length],
    ['Columns', input.columns.map((c) => c.name).join(', ')],
    ['Execution Time (ms)', input.executionMs ?? 0],
    [],
    ['EXECUTIVE INSIGHT & DETAILED SUMMARY'],
    [(input.insight || 'No narrative insight recorded.').replace(/\*\*/g, '')],
    []
  ];

  if (input.thinkingSteps && input.thinkingSteps.length > 0) {
    summaryRows.push(['ANALYTICAL METHODOLOGY / VERIFICATION STEPS']);
    input.thinkingSteps.forEach((step, idx) => summaryRows.push([`${idx + 1}.`, step]));
    summaryRows.push([]);
  }

  if (stats.length > 0) {
    summaryRows.push(['NUMERIC SUMMARY STATISTICS']);
    summaryRows.push(['Column', 'Non-Null Count', 'Sum', 'Average', 'Min', 'Max']);
    for (const st of stats) {
      summaryRows.push([st.column, st.count, st.sum, st.avg, st.min, st.max]);
    }
    summaryRows.push([]);
  }

  summaryRows.push(['VERIFIED DUCKDB SQL']);
  summaryRows.push([input.sql || '']);

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 28 }, { wch: 90 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Executive Insight');

  // Sheet 2: Full Verified Query Data
  const wsData = XLSX.utils.json_to_sheet(
    input.rows.length > 0 ? input.rows : [{ status: 'No rows returned' }]
  );
  XLSX.utils.book_append_sheet(wb, wsData, 'Query Data');

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return {
    filename: `${safeSlug(input.title)}_report.xlsx`,
    buffer: buf
  };
}

export async function generateSingleQueryHtml(
  input: SingleQueryExportInput
): Promise<{ filename: string; html: string }> {
  const ws = store.data.workspaces.find((w) => w.id === input.workspaceId);
  const branding = store.data.branding;
  const echartsJs = getInlineEchartsJs();
  const stats = computeNumericSummaryStats(input.rows, input.columns);
  const palette = COLOR_PALETTES[input.chartConfig?.palette || 'powerbi'] || COLOR_PALETTES.powerbi;

  const payloadObj = {
    exportedAt: new Date().toISOString(),
    branding,
    workspaceName: input.clientName || ws?.clientName || ws?.name || input.workspaceId,
    title: input.title,
    subtitle: input.subtitle || '',
    sql: input.sql || '',
    chartConfig: input.chartConfig,
    rows: input.rows.slice(0, 5000),
    columns: input.columns,
    insight: input.insight || '',
    thinkingSteps: input.thinkingSteps || [],
    executionMs: input.executionMs ?? 0,
    stats,
    palette,
    printMode: Boolean(input.printMode),
    heatmap: input.chartConfig?.chartType === 'heatmap' ? buildHeatmapSpec(input.rows.slice(0, 5000), input.columns, input.chartConfig) : undefined
  };

  const plainJson = JSON.stringify(payloadObj).replace(/<\/script/gi, '<\\/script');
  const hasPassword = Boolean(input.password && input.password.trim());
  const encrypted = hasPassword ? encryptPayloadAES256(plainJson, input.password!.trim()) : null;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtmlText(input.title)} — ${escapeHtmlText(branding.appName || 'WonderTech BI')}</title>
  <style>
    :root { --bg:#f8fafc; --card:#ffffff; --border:#e2e8f0; --text:#0f172a; --muted:#64748b; --accent:${branding.primaryColor || '#2563EB'}; }
    body.dark { --bg:#020617; --card:#0f172a; --border:#1e293b; --text:#f8fafc; --muted:#94a3b8; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--text); line-height:1.5; }
    .container { max-width: 1180px; margin: 0 auto; padding: 24px 20px 60px; }
    .header { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:16px; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px 22px; margin-bottom:20px; }
    .brand { display:flex; align-items:center; gap:12px; }
    .logo { width:40px; height:40px; border-radius:12px; background:linear-gradient(135deg, var(--accent), #0ea5e9); color:#fff; font-weight:900; display:flex; align-items:center; justify-content:center; font-size:15px; }
    .title { font-size:20px; font-weight:800; margin:0; }
    .meta { font-size:12px; color:var(--muted); margin-top:2px; }
    .actions { display:flex; flex-wrap:wrap; gap:8px; }
    .btn { padding:8px 14px; border-radius:10px; border:1px solid var(--border); background:var(--card); color:var(--text); font-size:12px; font-weight:700; cursor:pointer; }
    .btn.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
    .card { background:var(--card); border:1px solid var(--border); border-radius:16px; padding:20px 22px; margin-bottom:18px; }
    .section-title { font-size:12px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); margin:0 0 10px; }
    .insight-box { font-size:14px; line-height:1.7; white-space:pre-line; }
    .steps { margin:12px 0 0; padding-left:18px; font-size:12px; color:var(--muted); }
    .stats-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap:12px; margin-top:14px; }
    .stat-tile { background:var(--bg); border:1px solid var(--border); border-radius:12px; padding:12px 14px; }
    .stat-label { font-size:11px; color:var(--muted); font-weight:700; text-transform:uppercase; }
    .stat-val { font-size:20px; font-weight:900; margin-top:4px; color:var(--accent); }
    .stat-sub { font-size:11px; color:var(--muted); margin-top:2px; }
    .kpi-hero { text-align:center; padding:36px 16px; }
    .kpi-hero .num { font-size:52px; font-weight:900; letter-spacing:-0.02em; }
    .kpi-hero .lbl { font-size:13px; color:var(--muted); font-weight:700; text-transform:uppercase; letter-spacing:0.08em; margin-top:6px; }
    #chart-box { width:100%; height:400px; }
    .table-tools { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:10px; flex-wrap:wrap; }
    .search-input { padding:7px 12px; border-radius:10px; border:1px solid var(--border); background:var(--bg); color:var(--text); font-size:12px; min-width:220px; }
    .tbl-wrap { overflow:auto; max-height:460px; border:1px solid var(--border); border-radius:12px; }
    table { width:100%; border-collapse:collapse; font-size:12px; }
    th { position:sticky; top:0; background:var(--bg); text-align:left; padding:9px 12px; border-bottom:1px solid var(--border); font-weight:700; white-space:nowrap; }
    td { padding:8px 12px; border-bottom:1px solid var(--border); white-space:nowrap; max-width:280px; overflow:hidden; text-overflow:ellipsis; }
    pre { margin:0; padding:14px; border-radius:12px; background:#0f172a; color:#7dd3fc; font-size:12px; overflow:auto; }
    .lock-screen { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; }
    .lock-card { width:100%; max-width:380px; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:26px; text-align:center; }
    @media print {
      body { background:#fff !important; color:#0f172a !important; }
      .no-print { display:none !important; }
      .card, .header { box-shadow:none !important; break-inside:avoid; border-color:#cbd5e1 !important; }
      .tbl-wrap { max-height:none !important; overflow:visible !important; }
    }
  </style>
</head>
<body>
  <div id="root"></div>
  <script>${echartsJs}</script>
  <script>
    ${HEATMAP_INLINE_JS}
    const ENCRYPTED = ${encrypted ? JSON.stringify(encrypted) : 'null'};
    const RAW_DATA = ${encrypted ? 'null' : plainJson};

    function fmtNum(v, fmt, cur) {
      if (v === null || v === undefined || v === '') return '—';
      const n = Number(v);
      if (!Number.isFinite(n)) return String(v);
      if (fmt === 'currency') return (cur || '$') + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
      if (fmt === 'percent') return n.toFixed(1) + '%';
      if (fmt === 'integer') return Math.round(n).toLocaleString();
      return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }

    function esc(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function mdToHtml(text) {
      return esc(text).replace(/\\*\\*(.+?)\\*\\*/g, '<strong>$1</strong>');
    }

    async function decryptData(pw) {
      const dec = new TextDecoder();
      const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const keyMat = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey({ name:'PBKDF2', salt:b64(ENCRYPTED.salt), iterations:120000, hash:'SHA-256' }, keyMat, { name:'AES-GCM', length:256 }, false, ['decrypt']);
      const plain = await crypto.subtle.decrypt({ name:'AES-GCM', iv:b64(ENCRYPTED.iv) }, key, b64(ENCRYPTED.ciphertext));
      return JSON.parse(dec.decode(plain));
    }

    function downloadCsv(data) {
      const cols = data.columns.map(c => c.name);
      const lines = [cols.map(c => '"' + String(c).replace(/"/g,'""') + '"').join(',')];
      for (const r of data.rows) {
        lines.push(cols.map(c => '"' + String(r[c] ?? '').replace(/"/g,'""') + '"').join(','));
      }
      const blob = new Blob([lines.join('\\n')], { type:'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (data.title || 'query').toLowerCase().replace(/[^a-z0-9]+/g,'_') + '.csv';
      a.click();
    }

    function renderReport(data) {
      const root = document.getElementById('root');
      const cfg = data.chartConfig || { chartType:'table', yFields:[] };
      const ct = cfg.chartType || 'table';
      const isKpi = ct === 'kpi' || (data.rows.length === 1 && data.columns.length === 1);
      const isMultiKpi = ct === 'multi_kpi' || (data.rows.length === 1 && data.columns.length > 1 && ct !== 'table');
      const isTableOnly = ct === 'table' || ct === 'pivot';

      let visualHtml = '';
      if (isKpi && data.rows[0]) {
        const col = cfg.yFields?.[0] || data.columns[0]?.name;
        const val = data.rows[0][col];
        visualHtml = '<div class="kpi-hero"><div class="num">' + esc(fmtNum(val, cfg.numberFormat, cfg.currencySymbol)) + '</div><div class="lbl">' + esc((col || '').replace(/_/g,' ')) + '</div></div>';
      } else if (isMultiKpi && data.rows[0]) {
        visualHtml = '<div class="stats-grid">' + data.columns.map(c =>
          '<div class="stat-tile"><div class="stat-label">' + esc(c.name.replace(/_/g,' ')) + '</div><div class="stat-val">' + esc(fmtNum(data.rows[0][c.name], cfg.numberFormat, cfg.currencySymbol)) + '</div></div>'
        ).join('') + '</div>';
      } else if (!isTableOnly && data.rows.length > 0) {
        visualHtml = '<div id="chart-box"></div>';
      }

      const statsHtml = data.stats && data.stats.length > 0
        ? '<div class="stats-grid">' + data.stats.slice(0, 6).map(s =>
            '<div class="stat-tile"><div class="stat-label">' + esc(s.column.replace(/_/g,' ')) + '</div>' +
            '<div class="stat-val">' + esc(fmtNum(s.sum, cfg.numberFormat, cfg.currencySymbol)) + '</div>' +
            '<div class="stat-sub">Avg: ' + esc(fmtNum(s.avg, cfg.numberFormat, cfg.currencySymbol)) + ' · Min: ' + esc(fmtNum(s.min, cfg.numberFormat, cfg.currencySymbol)) + ' · Max: ' + esc(fmtNum(s.max, cfg.numberFormat, cfg.currencySymbol)) + '</div></div>'
          ).join('') + '</div>'
        : '';

      const stepsHtml = data.thinkingSteps && data.thinkingSteps.length > 0
        ? '<ul class="steps">' + data.thinkingSteps.map(s => '<li>' + esc(s) + '</li>').join('') + '</ul>'
        : '';

      root.innerHTML =
        '<div class="container">' +
          '<div class="header">' +
            '<div class="brand">' +
              '<div class="logo">' + esc(data.branding?.logoText || 'WT') + '</div>' +
              '<div>' +
                '<h1 class="title">' + esc(data.title) + '</h1>' +
                '<div class="meta">' + esc(data.workspaceName) + ' · ' + data.rows.length.toLocaleString() + ' row(s) · ' + esc(data.executionMs) + 'ms · Exported ' + new Date(data.exportedAt).toLocaleString() + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="actions no-print">' +
              '<button class="btn primary" onclick="window.print()">Print / Save PDF</button>' +
              '<button class="btn" id="btn-csv">Download CSV</button>' +
              '<button class="btn" onclick="document.body.classList.toggle(\\'dark\\')">Toggle Theme</button>' +
            '</div>' +
          '</div>' +

          '<div class="card">' +
            '<div class="section-title">Executive Insight &amp; Detailed Analysis</div>' +
            '<div class="insight-box">' + mdToHtml(data.insight || data.subtitle || 'Verified query results from DuckDB.') + '</div>' +
            stepsHtml +
            statsHtml +
          '</div>' +

          (visualHtml ? '<div class="card"><div class="section-title">Visual Breakdown (' + esc(ct.toUpperCase()) + ')</div>' + visualHtml + '</div>' : '') +

          '<div class="card">' +
            '<div class="table-tools">' +
              '<div class="section-title" style="margin:0;">Verified Data Table (' + data.rows.length.toLocaleString() + ' rows)</div>' +
              '<input class="search-input no-print" id="tbl-search" placeholder="Filter rows..." />' +
            '</div>' +
            '<div class="tbl-wrap"><table id="data-tbl"><thead><tr>' +
              data.columns.map(c => '<th>' + esc(c.name) + '</th>').join('') +
            '</tr></thead><tbody id="tbl-body"></tbody></table></div>' +
          '</div>' +

          '<div class="card">' +
            '<div class="section-title">Verified DuckDB SQL Query</div>' +
            '<pre>' + esc(data.sql) + '</pre>' +
          '</div>' +
        '</div>';

      document.getElementById('btn-csv').onclick = () => downloadCsv(data);

      function fillTable(filter) {
        const q = (filter || '').toLowerCase();
        const filtered = q ? data.rows.filter(r => Object.values(r).some(v => String(v ?? '').toLowerCase().includes(q))) : data.rows;
        document.getElementById('tbl-body').innerHTML = filtered.slice(0, 500).map(r =>
          '<tr>' + data.columns.map(c => '<td>' + esc(r[c.name] ?? '') + '</td>').join('') + '</tr>'
        ).join('');
      }
      fillTable('');
      document.getElementById('tbl-search').oninput = (e) => fillTable(e.target.value);

      // Render ECharts if chart-box exists
      const box = document.getElementById('chart-box');
      if (box && window.echarts) {
        const chart = window.echarts.init(box);
        const xField = cfg.xField || data.columns[0]?.name;
        const yFields = (cfg.yFields && cfg.yFields.length > 0) ? cfg.yFields : data.columns.slice(1).map(c => c.name);
        const xVals = data.rows.map(r => String(r[xField] ?? ''));
        let option = { color: data.palette, tooltip: { trigger: (ct === 'pie' || ct === 'donut' || ct === 'funnel') ? 'item' : 'axis' }, legend: { bottom: 0 } };
        if (ct === 'pie' || ct === 'donut') {
          const yf = yFields[0] || data.columns[1]?.name;
          option.series = [{ type:'pie', radius: ct === 'donut' ? ['45%','72%'] : '70%', data: data.rows.map(r => ({ name: String(r[xField] ?? ''), value: Number(r[yf] ?? 0) })) }];
        } else if (ct === 'heatmap' && data.heatmap) {
          // Same matrix model as the app (pre-computed on the server, see heatmapSpec.ts).
          option = Object.assign(option, wtHeatmapOption(data.heatmap, '#64748b', '#ffffff'));
          delete option.legend;
        } else if (ct === 'bubble') {
          const xNumCol = (cfg.xField || data.columns[0]?.name);
          const yNumCol = (yFields[0] || data.columns[1]?.name);
          const sizeField = (cfg.sizeField || data.columns[2]?.name);
          const pts = data.rows.map(r => [Number(r[xNumCol] ?? 0), Number(r[yNumCol] ?? 0), Number(r[sizeField] ?? 10), String(r[xField] ?? '')]);
          option.tooltip.trigger = 'axis';
          option.grid = { left: 60, right: 24, top: 24, bottom: 38 };
          option.xAxis = { type:'value', name: xNumCol, axisLabel: { fontSize: 10 } };
          option.yAxis = { type:'value', name: yNumCol, axisLabel: { fontSize: 10 } };
          option.series = [{ type:'scatter', symbolSize: (d) => Math.max(10, Math.min(40, Math.sqrt(Math.abs(d[2] ?? 10)) * 2)), itemStyle: { opacity: 0.85 }, data: pts.map(p => ({ value: p, name: p[3] })) }];
        } else if (ct === 'bar_horizontal') {
          option.grid = { left: 140, right: 30, top: 20, bottom: 40 };
          option.xAxis = { type:'value' };
          option.yAxis = { type:'category', data: xVals, inverse: true };
          option.series = yFields.map(yf => ({ name: yf, type:'bar', data: data.rows.map(r => Number(r[yf] ?? 0)) }));
        } else {
          option.grid = { left: 60, right: 24, top: 24, bottom: 60 };
          option.xAxis = { type:'category', data: xVals, axisLabel: { rotate: xVals.length > 8 ? 30 : 0 } };
          option.yAxis = { type:'value' };
          const sType = (ct === 'line' || ct === 'area' || ct === 'area_stacked') ? 'line' : 'bar';
          option.series = yFields.map(yf => ({ name: yf, type: sType, areaStyle: ct.includes('area') ? {} : undefined, smooth: sType === 'line', data: data.rows.map(r => Number(r[yf] ?? 0)) }));
        }
        chart.setOption(option);
        window.addEventListener('resize', () => chart.resize());
      }

      if (data.printMode) {
        setTimeout(() => window.print(), 450);
      }
    }

    if (ENCRYPTED) {
      document.getElementById('root').innerHTML =
        '<div class="lock-screen"><div class="lock-card"><h3>Password-Protected Report</h3><p style="font-size:12px;color:#64748b;">Enter the report password to decrypt and view.</p>' +
        '<input id="pw" type="password" style="width:100%;padding:9px 12px;border-radius:10px;border:1px solid #cbd5e1;margin:10px 0;" placeholder="Password" />' +
        '<div id="err" style="color:#e11d48;font-size:12px;margin-bottom:8px;"></div>' +
        '<button class="btn primary" style="width:100%;" id="unlock">Unlock Report</button></div></div>';
      document.getElementById('unlock').onclick = async () => {
        try { renderReport(await decryptData(document.getElementById('pw').value)); }
        catch { document.getElementById('err').textContent = 'Incorrect password'; }
      };
    } else {
      renderReport(RAW_DATA);
    }
  </script>
</body>
</html>`;

  assertExportScriptsRun(html);
  return {
    filename: `${safeSlug(input.title)}_report.html`,
    html
  };
}
