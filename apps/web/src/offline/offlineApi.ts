/**
 * Drop-in replacement for src/api.ts inside offline exports (swapped in at build time by vite.dashboard.config.ts).
 *
 * The app's own DashboardPage asks the server for its dashboard and for each card's query result. In an exported
 * file there is no server: those same calls are answered from the data embedded in the file, through the offline
 * engine. Anything that would need the server (saving, AI, exports, sharing) is refused with a clear message.
 */
import type { Dashboard, QueryResult, SavedQuestion } from '@wondertech/shared';
import { computeOfflineRows, type ActiveFilter, type OfflineDashboardBundle } from './offlineEngine';

// Held on a global, not a module variable: the build may instantiate this module more than once
// (it replaces src/api.ts for the pages and is imported directly by the entry); all copies must see one bundle.
const KEY = '__WT_OFFLINE_BUNDLE__';
const store = globalThis as unknown as Record<string, OfflineDashboardBundle | undefined>;

export function configureOfflineBundle(b: OfflineDashboardBundle): void {
  store[KEY] = b;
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

function queryResult(b: OfflineDashboardBundle, sql: string, filters: { column: string; values: string[] }[]): QueryResult {
  const card = Object.values(b.cardData).find((c) => c.sql === sql);
  if (!card) throw new Error('This visual was not included in the offline export.');
  const active: ActiveFilter[] = (filters || []).filter((f) => f.values?.[0] != null && f.values[0] !== 'ALL').map((f) => [f.column, f.values[0]]);
  const { rows, note } = computeOfflineRows(b, card, active);
  return {
    sql,
    columns: card.columns.length > 0 ? card.columns : Object.keys(rows[0] || {}).map((name) => ({ name, type: typeof rows[0]?.[name] === 'number' ? 'DOUBLE' : 'VARCHAR' })),
    rows,
    rowCount: rows.length,
    executionMs: 0,
    warnings: note ? [note] : undefined
  };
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
  if (method === 'POST' && /^\/api\/v1\/workspaces\/[^/]+\/query\/sql$/.test(url)) {
    const body = JSON.parse(String(options.body || '{}')) as { sql: string; filters?: { column: string; values: string[] }[] };
    return queryResult(bundle, body.sql, body.filters || []) as T;
  }
  console.warn(`[offline report] ${method} ${url}: ${OFFLINE_MSG}`);
  throw new Error(OFFLINE_MSG);
}

export async function apiDownloadBlob(): Promise<void> {
  throw new Error(OFFLINE_MSG);
}
