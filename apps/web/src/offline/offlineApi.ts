/**
 * Drop-in replacement for src/api.ts inside offline exports (swapped in at build time by vite.dashboard.config.ts).
 *
 * The app's own DashboardPage asks the server for its dashboard and for each card's query result. In an exported
 * file there is no server: those same calls are answered from the data embedded in the file, through the offline
 * engine. Anything that would need the server (saving, AI, exports, sharing) is refused with a clear message.
 */
import type { Dashboard, QueryResult, SavedQuestion } from '@wondertech/shared';
import { computeOfflineRows, type ActiveFilter, type OfflineDashboardBundle } from './offlineEngine';
import { offlineSqlAvailable, runOfflineSql, warmOfflineSql } from './offlineSql';

// Held on a global, not a module variable: the build may instantiate this module more than once
// (it replaces src/api.ts for the pages and is imported directly by the entry); all copies must see one bundle.
const KEY = '__WT_OFFLINE_BUNDLE__';
const store = globalThis as unknown as Record<string, OfflineDashboardBundle | undefined>;

/**
 * Edits made in an offline report (chart type, palette, colours, card size, removed cards, pages, bookmarks) are
 * applied in the browser and remembered for THIS exported file (keyed by dashboard id + export time), so they
 * survive closing and reopening it. The exported file itself never changes; "Reset changes" restores it.
 */
const EDITABLE_KEYS = ['pages', 'bookmarks', 'name', 'theme', 'clientSubtitle'] as const;
const editsKey = (b: OfflineDashboardBundle) => `wt_offline_edits:${b.dashboard.id}:${b.exportedAt}`;

function readEdits(b: OfflineDashboardBundle): Partial<Dashboard> | null {
  try {
    const raw = localStorage.getItem(editsKey(b));
    return raw ? (JSON.parse(raw) as Partial<Dashboard>) : null;
  } catch {
    return null; // storage blocked (private mode / policy): edits still work for this session
  }
}

function saveEdits(b: OfflineDashboardBundle): void {
  try {
    const d = b.dashboard as unknown as Record<string, unknown>;
    localStorage.setItem(editsKey(b), JSON.stringify(Object.fromEntries(EDITABLE_KEYS.filter((k) => k in d).map((k) => [k, d[k]]))));
  } catch {
    // storage blocked: keep the in-memory edit only
  }
}

export function offlineHasEdits(): boolean {
  const b = store[KEY];
  return Boolean(b && readEdits(b));
}

export function resetOfflineEdits(): void {
  const b = store[KEY];
  if (!b) return;
  try {
    localStorage.removeItem(editsKey(b));
  } catch {
    // ignore
  }
}

export function configureOfflineBundle(b: OfflineDashboardBundle): void {
  const saved = readEdits(b);
  if (saved) b.dashboard = { ...b.dashboard, ...saved };
  store[KEY] = b;
  // Load the embedded query engine in the background so the first filter responds at once.
  warmOfflineSql(b.sqlData);
}

const OFFLINE_MSG = 'This action needs the live WonderTech BI app; it is not available in the offline report.';

export function getToken(): string | null {
  return 'offline';
}

export function setToken(): void {
  // no accounts offline
}

/** Questions the dashboard needs: the exported originals, or ones rebuilt from the card payloads. */
function questionsFor(b: OfflineDashboardBundle): SavedQuestion[] {
  if (b.questions && b.questions.length > 0) return b.questions;
  const out: SavedQuestion[] = [];
  for (const page of b.dashboard.pages) {
    for (const card of page.cards) {
      const cd = b.cardData[card.id];
      if (!cd || !card.questionId || out.some((q) => q.id === card.questionId)) continue;
      out.push({
        id: card.questionId,
        workspaceId: b.dashboard.workspaceId,
        collectionName: b.dashboard.collectionName,
        name: cd.title,
        description: cd.subtitle,
        mode: 'sql',
        sql: cd.sql,
        chartConfig: cd.chartConfig,
        aiInsight: cd.aiInsight,
        createdAt: b.exportedAt,
        updatedAt: b.exportedAt
      } as SavedQuestion);
    }
  }
  return out;
}

type QueryFilter = { column: string; values: string[]; table?: string };

async function queryResult(b: OfflineDashboardBundle, sql: string, filters: QueryFilter[]): Promise<QueryResult> {
  const card = Object.values(b.cardData).find((c) => c.sql === sql);
  if (!card) throw new Error('This visual was not included in the offline export.');
  const activeFilters = (filters || []).filter((f) => f.values?.length > 0 && f.values[0] != null && f.values[0] !== 'ALL');
  const columnsOf = (rows: Record<string, unknown>[]) =>
    card.columns.length > 0 ? card.columns : Object.keys(rows[0] || {}).map((name) => ({ name, type: typeof rows[0]?.[name] === 'number' ? 'DOUBLE' : 'VARCHAR' }));
  const result = (rows: Record<string, unknown>[], columns = columnsOf(rows), note?: string): QueryResult => ({
    sql,
    columns,
    rows,
    rowCount: rows.length,
    executionMs: 0,
    warnings: note ? [note] : undefined
  });
  // No filter: the exact rows the live app returned at export time.
  if (activeFilters.length === 0) return result(card.rows || []);
  // Filters: run the card's real SQL with the app's own filter rewrite in the embedded DuckDB (exact, any combination).
  if (offlineSqlAvailable(b.sqlData)) {
    try {
      const out = await runOfflineSql(b.sqlData!, sql, activeFilters, card.columns.map((c) => c.name));
      return result(out.rows, card.columns.length > 0 ? card.columns : out.columns);
    } catch (err) {
      console.warn('[offline report] exact query failed, using pre-computed slices:', err);
    }
  }
  const active: ActiveFilter[] = activeFilters.map((f) => [f.column, f.values[0]]);
  const { rows, note } = computeOfflineRows(b, card, active);
  return result(rows, columnsOf(rows), note);
}

export async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const bundle = store[KEY];
  if (!bundle) throw new Error('Offline report data is not loaded.');
  const method = (options.method || 'GET').toUpperCase();
  const url = path.split('?')[0];
  const d: Dashboard = bundle.dashboard;

  if (method === 'GET' && /^\/api\/v1\/workspaces\/[^/]+\/dashboards$/.test(url)) return [d] as T;
  if (method === 'GET' && new RegExp(`^/api/v1/workspaces/[^/]+/dashboards/${d.id}$`).test(url)) {
    return { dashboard: d, questions: questionsFor(bundle), slicerValues: bundle.slicerOptions || {} } as T;
  }
  // Dashboard edits (format panel, card size, remove card, pages, bookmarks): applied locally, like the app's save.
  if ((method === 'PUT' || method === 'PATCH') && new RegExp(`^/api/v1/workspaces/[^/]+/dashboards/${d.id}$`).test(url)) {
    const body = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
    const patch = Object.fromEntries(Object.entries(body).filter(([k]) => (EDITABLE_KEYS as readonly string[]).includes(k)));
    bundle.dashboard = { ...d, ...patch, updatedAt: new Date().toISOString() } as Dashboard;
    saveEdits(bundle);
    window.dispatchEvent(new CustomEvent('wt-offline-edited'));
    return bundle.dashboard as T;
  }
  if (method === 'POST' && /^\/api\/v1\/workspaces\/[^/]+\/query\/sql$/.test(url)) {
    const body = JSON.parse(String(options.body || '{}')) as { sql: string; filters?: QueryFilter[] };
    return (await queryResult(bundle, body.sql, body.filters || [])) as T;
  }
  console.warn(`[offline report] ${method} ${url}: ${OFFLINE_MSG}`);
  throw new Error(OFFLINE_MSG);
}

export async function apiDownloadBlob(): Promise<void> {
  throw new Error(OFFLINE_MSG);
}
