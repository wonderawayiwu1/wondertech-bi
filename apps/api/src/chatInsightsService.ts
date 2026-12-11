import type {
  ChartConfig,
  DashboardCard,
  DashboardPage,
  SavedChatInsight,
  SavedChatInsightKind,
  SavedQuestion
} from '@wondertech/shared';
import { runRawSql } from './duckdb.js';
import { guardAnalystSql } from './aiAnalyst.js';
import { newId, store } from './store.js';

function ensureInsightsArray(): SavedChatInsight[] {
  if (!Array.isArray(store.data.savedChatInsights)) {
    store.data.savedChatInsights = [];
  }
  return store.data.savedChatInsights;
}

export function listSavedChatInsights(workspaceId: string): SavedChatInsight[] {
  return ensureInsightsArray().filter((item) => item.workspaceId === workspaceId);
}

export function getSavedChatInsight(workspaceId: string, id: string): SavedChatInsight | undefined {
  return ensureInsightsArray().find((item) => item.workspaceId === workspaceId && item.id === id);
}

export interface CreateSavedChatInsightInput {
  workspaceId: string;
  title: string;
  description?: string;
  kind: SavedChatInsightKind;
  mode?: 'live' | 'snapshot';
  originalQuestion: string;
  sql?: string;
  chartConfig?: ChartConfig;
  insightText?: string;
  snapshotRows?: Record<string, unknown>[];
  snapshotColumns?: { name: string; type: string }[];
  sourceTables?: string[];
  verified?: boolean;
  verificationWarnings?: string[];
}

export function createSavedChatInsight(input: CreateSavedChatInsightInput): SavedChatInsight {
  const list = ensureInsightsArray();
  const now = new Date().toISOString();
  const mode: 'live' | 'snapshot' = input.mode === 'snapshot' || !input.sql ? 'snapshot' : 'live';
  const item: SavedChatInsight = {
    id: newId('cins'),
    workspaceId: input.workspaceId,
    title: (input.title || input.originalQuestion || 'Saved Chat Insight').trim().slice(0, 140),
    description: input.description?.trim() || undefined,
    kind: input.kind || 'chart',
    mode,
    originalQuestion: input.originalQuestion.trim(),
    sql: input.sql?.trim() || undefined,
    chartConfig: input.chartConfig,
    insightText: input.insightText?.trim() || undefined,
    snapshotRows: input.snapshotRows?.slice(0, 200),
    snapshotColumns: input.snapshotColumns,
    sourceTables: Array.from(new Set(input.sourceTables || [])),
    verified: input.verified !== false,
    verificationWarnings: input.verificationWarnings?.length ? input.verificationWarnings : undefined,
    status: mode === 'live' ? 'live' : 'snapshot',
    dashboardIds: [],
    questionIdsByDashboard: {},
    createdAt: now,
    executedAt: now,
    updatedAt: now
  };
  list.unshift(item);
  store.save();
  return item;
}

export function updateSavedChatInsight(
  workspaceId: string,
  id: string,
  patch: Partial<Pick<SavedChatInsight, 'title' | 'description' | 'kind' | 'mode' | 'insightText' | 'chartConfig'>>
): SavedChatInsight | undefined {
  const item = getSavedChatInsight(workspaceId, id);
  if (!item) return undefined;
  if (patch.title !== undefined) item.title = patch.title.trim().slice(0, 140) || item.title;
  if (patch.description !== undefined) item.description = patch.description?.trim() || undefined;
  if (patch.kind !== undefined) item.kind = patch.kind;
  if (patch.mode !== undefined) {
    item.mode = patch.mode;
    item.status = patch.mode === 'live' && item.sql ? 'live' : 'snapshot';
  }
  if (patch.insightText !== undefined) item.insightText = patch.insightText;
  if (patch.chartConfig !== undefined) item.chartConfig = patch.chartConfig;
  item.updatedAt = new Date().toISOString();
  store.save();
  return item;
}

export function deleteSavedChatInsight(workspaceId: string, id: string): boolean {
  const list = ensureInsightsArray();
  const idx = list.findIndex((x) => x.workspaceId === workspaceId && x.id === id);
  if (idx === -1) return false;
  const [removed] = list.splice(idx, 1);
  for (const dash of store.data.dashboards) {
    if (dash.workspaceId !== workspaceId) continue;
    for (const page of dash.pages || []) {
      page.cards = (page.cards || []).filter(
        (c) => c.id !== `chatcard_${removed.id}` && c.questionId !== `chatq_${removed.id}`
      );
    }
  }
  store.save();
  return true;
}

export interface PromoteChatInsightResult {
  insight: SavedChatInsight;
  dashboardId: string;
  card: DashboardCard;
  question?: SavedQuestion;
  alreadyOnDashboard: boolean;
  /** Page the card is on, so the UI can say where it went. */
  pageName?: string;
}

/**
 * Page a pinned visual goes to: the requested page, else the first page that shows cards. A landing ("Home")
 * page only shows navigation tiles, so a card pinned there would be saved but never visible; when a dashboard
 * has no other page, a "Pinned Visuals" page is added.
 */
export function getOrCreateTargetPage(dashboard: { pages: DashboardPage[] }, pageId?: string): DashboardPage {
  if (!Array.isArray(dashboard.pages)) dashboard.pages = [];
  if (pageId) {
    const found = dashboard.pages.find((p) => p.id === pageId && p.kind !== 'landing');
    if (found) return found;
  }
  const visible = dashboard.pages.find((p) => p.kind !== 'landing');
  if (visible) return visible;
  const page: DashboardPage = { id: newId('page'), name: dashboard.pages.length ? 'Pinned Visuals' : 'Overview', kind: 'report', slicers: [], whatIfParams: [], cards: [] };
  dashboard.pages.push(page);
  return page;
}

/**
 * Promote a persisted SavedChatInsight onto a target Dashboard page.
 * - Creates or reuses a deterministic SavedQuestion (`chatq_<insightId>`) when SQL/chart is present.
 * - Prevents duplicate cards on the same dashboard (idempotent).
 * - Links `dashboardId` into `insight.dashboardIds` and persists immediately.
 */
export function promoteChatInsightToDashboard(
  workspaceId: string,
  insightId: string,
  dashboardId: string,
  options?: { pageId?: string; forceDuplicate?: boolean }
): PromoteChatInsightResult {
  const insight = getSavedChatInsight(workspaceId, insightId);
  if (!insight) throw new Error(`Saved chat insight "${insightId}" not found.`);
  const dashboard = store.data.dashboards.find((d) => d.workspaceId === workspaceId && d.id === dashboardId);
  if (!dashboard) throw new Error(`Dashboard "${dashboardId}" not found.`);

  const deterministicCardId = `chatcard_${insight.id}`;
  const deterministicQuestionId = `chatq_${insight.id}`;

  for (const p of dashboard.pages || []) {
    const existingCard = (p.cards || []).find(
      (c) => c.id === deterministicCardId || c.questionId === deterministicQuestionId
    );
    if (existingCard && !options?.forceDuplicate) {
      if (!insight.dashboardIds.includes(dashboardId)) {
        insight.dashboardIds.push(dashboardId);
        insight.updatedAt = new Date().toISOString();
        store.save();
      }
      const q = store.data.questions.find((x) => x.id === deterministicQuestionId);
      return { insight, dashboardId, card: existingCard, question: q, alreadyOnDashboard: true, pageName: p.name };
    }
  }

  let savedQuestion: SavedQuestion | undefined;
  const needsQuestion = insight.kind !== 'insight' && Boolean(insight.sql);
  if (needsQuestion && insight.sql) {
    const existingQ = store.data.questions.find((q) => q.id === deterministicQuestionId);
    const now = new Date().toISOString();
    const fallbackChartConfig: ChartConfig = insight.chartConfig || {
      chartType: insight.kind === 'kpi' ? 'kpi' : insight.kind === 'table' ? 'table' : 'bar',
      title: insight.title,
      yFields: [],
      palette: 'powerbi',
      numberFormat: 'number'
    };
    if (!existingQ) {
      const createdQ: SavedQuestion = {
        id: deterministicQuestionId,
        workspaceId,
        collectionName: 'Chat Insights',
        name: insight.title,
        description: insight.description || `Promoted from WonderBot chat: "${insight.originalQuestion}"`,
        mode: 'sql',
        sql: insight.sql,
        chartConfig: fallbackChartConfig,
        aiInsight: insight.insightText,
        createdAt: now,
        updatedAt: now
      };
      store.data.questions.unshift(createdQ);
      savedQuestion = createdQ;
    } else {
      existingQ.name = insight.title;
      existingQ.sql = insight.sql;
      existingQ.chartConfig = fallbackChartConfig;
      existingQ.updatedAt = now;
      savedQuestion = existingQ;
    }
  }

  const targetPage = getOrCreateTargetPage(dashboard, options?.pageId);
  const maxY = (targetPage.cards || []).reduce((m, c) => Math.max(m, (c.y || 0) + (c.h || 4)), 0);
  const w = insight.kind === 'kpi' ? 4 : 6;
  const h = insight.kind === 'kpi' ? 3 : insight.kind === 'chart_and_insight' ? 6 : 5;

  const verificationBanner = !insight.verified
    ? `\n\n> ⚠️ Unverified metric warning: ${(insight.verificationWarnings || ['Accuracy guard flagged this query']).join('; ')}`
    : '';

  const card: DashboardCard = {
    id: options?.forceDuplicate ? newId('chatcard') : deterministicCardId,
    kind: savedQuestion ? 'question' : 'text',
    questionId: savedQuestion?.id,
    title: insight.title,
    markdown:
      insight.kind === 'insight' || insight.kind === 'chart_and_insight'
        ? `${insight.insightText || insight.description || insight.originalQuestion}${verificationBanner}`
        : !insight.verified
          ? `⚠️ Unverified: ${(insight.verificationWarnings || []).join('; ')}`
          : undefined,
    x: 0,
    y: maxY,
    w,
    h
  };

  targetPage.cards.push(card);
  dashboard.updatedAt = new Date().toISOString();
  if (!insight.dashboardIds.includes(dashboardId)) {
    insight.dashboardIds.push(dashboardId);
  }
  if (savedQuestion) {
    if (!insight.questionIdsByDashboard) insight.questionIdsByDashboard = {};
    insight.questionIdsByDashboard[dashboardId] = savedQuestion.id;
  }
  insight.updatedAt = new Date().toISOString();
  store.save();

  return { insight, dashboardId, card, question: savedQuestion, alreadyOnDashboard: false, pageName: targetPage.name };
}

export function removeChatInsightFromDashboard(
  workspaceId: string,
  insightId: string,
  dashboardId: string
): { removed: boolean; insight?: SavedChatInsight } {
  const insight = getSavedChatInsight(workspaceId, insightId);
  const dashboard = store.data.dashboards.find((d) => d.workspaceId === workspaceId && d.id === dashboardId);
  if (!insight || !dashboard) return { removed: false, insight };

  const deterministicCardId = `chatcard_${insight.id}`;
  const deterministicQuestionId = `chatq_${insight.id}`;
  let removed = false;
  for (const page of dashboard.pages || []) {
    const before = (page.cards || []).length;
    page.cards = (page.cards || []).filter(
      (c) => c.id !== deterministicCardId && c.questionId !== deterministicQuestionId
    );
    if (page.cards.length < before) removed = true;
  }
  insight.dashboardIds = insight.dashboardIds.filter((id) => id !== dashboardId);
  if (insight.questionIdsByDashboard) delete insight.questionIdsByDashboard[dashboardId];
  insight.updatedAt = new Date().toISOString();
  dashboard.updatedAt = new Date().toISOString();
  store.save();
  return { removed, insight };
}

/**
 * Refresh a saved chat insight against the live DuckDB workspace.
 * - Snapshot-mode items preserve their original snapshot without overwriting rows.
 * - Live-mode items re-run SQL through `guardAnalystSql` + `runRawSql` and update snapshotRows + verified state.
 */
export async function refreshChatInsight(
  workspaceId: string,
  insightId: string
): Promise<{ insight: SavedChatInsight; refreshed: boolean; error?: string }> {
  const insight = getSavedChatInsight(workspaceId, insightId);
  if (!insight) throw new Error(`Saved chat insight "${insightId}" not found.`);

  if (insight.mode === 'snapshot' || !insight.sql) {
    return { insight, refreshed: false };
  }

  try {
    const guarded = await guardAnalystSql(workspaceId, insight.sql, insight.originalQuestion);
    const res = await runRawSql(workspaceId, guarded.sql, { maxRows: 200 });
    const now = new Date().toISOString();
    insight.snapshotRows = res.rows;
    insight.snapshotColumns = res.columns;
    insight.verified = guarded.safe;
    insight.verificationWarnings = guarded.fanoutIssues.length > 0 ? guarded.fanoutIssues : undefined;
    insight.status = 'live';
    insight.executedAt = now;
    insight.updatedAt = now;
    store.save();
    return { insight, refreshed: true };
  } catch (err) {
    insight.status = 'failed_refresh';
    insight.updatedAt = new Date().toISOString();
    store.save();
    return {
      insight,
      refreshed: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
