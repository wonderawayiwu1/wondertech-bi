import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import type {
  BrandingSettings,
  AISettings,
  ExternalConnection,
  TableRelationship,
  CalculatedMeasure,
  TableNodePosition,
  VisualQueryAST,
  SavedQuestion,
  Dashboard,
  AgentPlanItem,
  AskAIRequest,
  AIGovernanceSettings,
  GlossaryTerm,
  WebSearchSettings,
  WebSearchProviderId,
  AlertRule,
  RlsRule,
  CloudConnectorSource,
  User
} from '@wondertech/shared';
import { AI_PROVIDER_PRESETS, type AIProviderId } from '@wondertech/shared';
import { normalizeAISettings, publicAISettings } from './aiProviders.js';
import { sanitizeWebSearchSettings, runLiveWebSearch } from './webSearch.js';
import { runDaxQuery } from './daxEngine.js';
import {
  recordPrepStep,
  replayPrepSteps,
  generateDashboardPptxBuffer,
  computeKeyInfluencers,
  computeCohortRetention,
  evaluateAlertRule,
  startAlertScheduler,
  getActiveRlsFiltersForUser,
  syncCloudSource
} from './enterpriseEngine.js';
import { store, newId, getUploadsDir } from './store.js';
import { signUserToken, verifyPassword, hashPassword, sanitizeUser, requireAuth, requireRole } from './auth.js';
import {
  getAllTableSchemas,
  listTables,
  runRawSql,
  executeStatement,
  ingestUploadedFiles,
  attachLocalBigDataFile,
  generateCleaningSuggestions,
  autoDetectRelationships,
  profileTable,
  quoteIdent,
  sanitizeTableName,
  validateRelationships
} from './duckdb.js';
import { testExternalConnection, importExternalTablesToDuckDB } from './connectors.js';
import {
  compileVisualQuery,
  compileVisualCountQuery,
  runDashboardFilteredSql,
  explainSpikeOrDrop,
  applyDataPrepTransform,
  getPrepHistory,
  undoPrepStep,
  redoPrepStep,
  restorePrepHistoryStep,
  normalizePeriodChangeSql
} from './queryEngine.js';
import {
  startAgentSession,
  approveStage1Cleaning,
  approveStage2ModelAndPlan,
  buildDashboardAndInterpretStage45,
  askAnythingAI,
  getStarterPromptsForWorkspace,
  getSuggestedAutopilotBriefs,
  selectSmartWorkspaceSlicers,
  generateSqlWithAI,
  getDynamicPowerQuerySuggestions,
  executeNaturalLanguageTransform,
  generateSeniorAnalystReport,
  debugSqlWithAI,
  summarizeDataWithAI,
  semanticSearchWorkspace,
  recordAIAudit
} from './aiAnalyst.js';
import {
  generateOfflineInteractiveHtml,
  generateDashboardExcelWorkbook,
  exportWorkspaceProjectBundle,
  importWorkspaceProjectBundle
} from './exporters.js';

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '0.0.0.0';

/** Re-validate a workspace's stored relationships against live data (flags fan-out joins, drops dead ones). */
async function revalidateWorkspaceRelationships(workspaceId: string): Promise<TableRelationship[]> {
  const current = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
  if (current.length === 0) return [];
  const validated = await validateRelationships(workspaceId, current);
  store.data.relationships = [...store.data.relationships.filter((r) => r.workspaceId !== workspaceId), ...validated];
  store.save();
  return validated;
}

const app = Fastify({
  logger: false,
  bodyLimit: 50 * 1024 * 1024 // 50MB JSON payloads for project import/export
});

await app.register(cors, {
  origin: true,
  credentials: true
});

await app.register(multipart, {
  limits: {
    fileSize: 50 * 1024 * 1024 * 1024, // Up to 50GB per file for 100M-200M+ row Parquet/CSV files!
    files: 25 // Upload up to 25 files simultaneously!
  }
});

// ============================================================================
// Health & Public Branding
// ============================================================================

app.get('/api/v1/health', async () => ({
  status: 'ok',
  app: store.data.branding.appName,
  engine: 'DuckDB + Fastify (Full TypeScript)',
  timestamp: new Date().toISOString()
}));

app.get('/api/v1/branding', async () => store.data.branding);

// ============================================================================
// Authentication & Users (RBAC — Mobile & Web JWT Ready)
// ============================================================================

app.post('/api/v1/auth/login', async (request, reply) => {
  const { email, password } = request.body as { email?: string; password?: string };
  const user = store.data.users.find((u) => u.email.toLowerCase() === (email || '').toLowerCase());
  if (!user || !password || !verifyPassword(password, user.passwordHash)) {
    return reply.code(401).send({ error: 'Invalid email or password' });
  }
  const clean = sanitizeUser(user);
  return { token: signUserToken(clean), user: clean };
});

app.post('/api/v1/auth/register', async (request, reply) => {
  const { email, password, name } = request.body as { email?: string; password?: string; name?: string };
  if (!email || !password || !name) return reply.code(400).send({ error: 'Name, email, and password are required' });
  if (store.data.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
    return reply.code(409).send({ error: 'Email already registered' });
  }
  const newUser = {
    id: newId('usr'),
    email: email.trim(),
    name: name.trim(),
    role: store.data.users.length === 0 ? ('admin' as const) : ('editor' as const),
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString()
  };
  store.data.users.push(newUser);
  store.save();
  const clean = sanitizeUser(newUser);
  return { token: signUserToken(clean), user: clean };
});

app.get('/api/v1/auth/me', { preHandler: requireAuth }, async (request) => ({
  user: request.authUser
}));

app.get('/api/v1/users', { preHandler: requireRole(['admin']) }, async () =>
  store.data.users.map(sanitizeUser)
);

app.post('/api/v1/users', { preHandler: requireRole(['admin']) }, async (request, reply) => {
  const { email, name, password, role } = request.body as {
    email: string;
    name: string;
    password: string;
    role: 'admin' | 'editor' | 'viewer';
  };
  if (!email || !password || !name) return reply.code(400).send({ error: 'Missing fields' });
  const created = {
    id: newId('usr'),
    email,
    name,
    role: role || 'viewer',
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString()
  };
  store.data.users.push(created);
  store.save();
  return sanitizeUser(created);
});

app.delete('/api/v1/users/:id', { preHandler: requireRole(['admin']) }, async (request, reply) => {
  const { id } = request.params as { id: string };
  if (id === request.authUser?.id) return reply.code(400).send({ error: 'Cannot delete yourself' });
  store.data.users = store.data.users.filter((u) => u.id !== id);
  store.save();
  return { ok: true };
});

// ============================================================================
// White-Label Branding & AI Provider Settings
// ============================================================================

app.put('/api/v1/settings/branding', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const updates = request.body as Partial<BrandingSettings>;
  store.data.branding = { ...store.data.branding, ...updates };
  store.save();
  return store.data.branding;
});


app.get('/api/v1/settings/ai', { preHandler: requireAuth }, async () => {
  return {
    settings: publicAISettings(normalizeAISettings(store.data.aiSettings)),
    presets: AI_PROVIDER_PRESETS
  };
});

app.put('/api/v1/settings/ai', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const body = request.body as Partial<AISettings>;
  const prev = normalizeAISettings(store.data.aiSettings);
  const keep = (v: string | undefined, old: string | undefined) => (v !== undefined && v !== '__KEEP__' && v.trim() !== '' ? v.trim() : old);

  // Per-provider keys / models (e.g. Groq + NVIDIA both saved, so the fallback can use its own key)
  const profiles = { ...(prev.profiles || {}) };
  for (const [id, p] of Object.entries(body.profiles || {})) {
    if (!p) continue;
    const old = profiles[id as AIProviderId] || {};
    profiles[id as AIProviderId] = {
      baseUrl: p.baseUrl !== undefined && p.baseUrl !== '' ? p.baseUrl : old.baseUrl,
      model: p.model !== undefined && p.model !== '' ? p.model : old.model,
      apiKey: keep(p.apiKey, old.apiKey)
    };
  }
  const provider = body.provider ?? prev.provider;
  // Fields edited on the primary form apply to that provider's profile
  if (provider !== 'deterministic') {
    const old = profiles[provider] || {};
    profiles[provider] = {
      ...old,
      baseUrl: body.baseUrl !== undefined && body.baseUrl !== '' ? body.baseUrl : old.baseUrl,
      model: body.model !== undefined && body.model !== '' ? body.model : old.model,
      apiKey: keep(body.apiKey, old.apiKey)
    };
  }
  const primary = profiles[provider] || {};
  store.data.aiSettings = normalizeAISettings({
    provider,
    baseUrl: primary.baseUrl || (body.baseUrl ?? prev.baseUrl),
    model: primary.model || (body.model ?? prev.model),
    apiKey: primary.apiKey,
    temperature: body.temperature !== undefined ? body.temperature : prev.temperature,
    fallbackProvider: body.fallbackProvider !== undefined ? body.fallbackProvider : provider !== prev.provider ? undefined : prev.fallbackProvider,
    profiles
  });
  store.save();
  return publicAISettings(store.data.aiSettings);
});

app.get('/api/v1/settings/web-search', { preHandler: requireAuth }, async () => {
  return sanitizeWebSearchSettings(store.data.webSearchSettings);
});

app.put('/api/v1/settings/web-search', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const body = request.body as Partial<WebSearchSettings>;
  const prev = store.data.webSearchSettings;
  const nextKeys = { ...(prev.keys || {}) };
  for (const id of ['tavily', 'brave', 'exa', 'you'] as WebSearchProviderId[]) {
    const incoming = body.keys?.[id];
    if (incoming !== undefined && incoming !== '__KEEP__') {
      if (incoming.trim() === '__CLEAR__') {
        nextKeys[id] = '';
      } else if (incoming.trim() !== '') {
        nextKeys[id] = incoming.trim();
      }
    }
  }
  store.data.webSearchSettings = {
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : prev.enabled,
    primaryProvider: body.primaryProvider || prev.primaryProvider || 'tavily',
    keys: nextKeys
  };
  store.save();
  return sanitizeWebSearchSettings(store.data.webSearchSettings);
});

app.post('/api/v1/search/web', { preHandler: requireAuth }, async (request, reply) => {
  const { query, provider, maxResults } = (request.body as {
    query?: string;
    provider?: WebSearchProviderId;
    maxResults?: number;
  }) || {};
  if (!query?.trim()) return reply.code(400).send({ error: 'Search query is required.' });
  try {
    return await runLiveWebSearch(store.data.webSearchSettings, query, { provider, maxResults });
  } catch (err) {
    return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ============================================================================
// Client Workspaces (Isolated per Freelance Client)
// ============================================================================

app.get('/api/v1/workspaces', { preHandler: requireAuth }, async (request) => {
  const user = (request as unknown as { user?: User }).user;
  const visible = store.data.workspaces.filter((ws) => {
    if (!user || user.role === 'admin' || !ws.ownerId) return true;
    return ws.ownerId === user.id;
  });
  const out = [];
  for (const ws of visible) {
    let tableCount = 0;
    try {
      tableCount = (await listTables(ws.id)).length;
    } catch {
      tableCount = 0;
    }
    const latestSession = store.data.agentSessions.find((s) => s.workspaceId === ws.id);
    out.push({
      ...ws,
      problemStatement: ws.problemStatement || latestSession?.clientBrief || ws.description || '',
      tableCount,
      dashboardCount: store.data.dashboards.filter((d) => d.workspaceId === ws.id).length,
      questionCount: store.data.questions.filter((q) => q.workspaceId === ws.id).length,
      chatSessionCount: store.data.chatSessions.filter((c) => c.workspaceId === ws.id).length,
      seniorReportCount: store.data.seniorReports.filter((r) => r.workspaceId === ws.id).length
    });
  }
  return out;
});

app.post('/api/v1/workspaces', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const user = (request as unknown as { user?: User }).user;
  const body = request.body as { name: string; clientName: string; description?: string; problemStatement?: string; industry?: string; brandColor?: string };
  const now = new Date().toISOString();
  const ws = {
    id: newId('ws'),
    name: body.name || 'Untitled Project',
    clientName: body.clientName || 'Client',
    description: body.description || body.problemStatement || '',
    problemStatement: body.problemStatement || body.description || '',
    industry: body.industry || 'General',
    brandColor: body.brandColor || '#4F46E5',
    ownerId: user?.id,
    createdAt: now,
    updatedAt: now
  };
  store.data.workspaces.unshift(ws);
  store.save();
  return ws;
});

app.delete('/api/v1/workspaces/:workspaceId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  store.data.workspaces = store.data.workspaces.filter((w) => w.id !== workspaceId);
  store.data.questions = store.data.questions.filter((q) => q.workspaceId !== workspaceId);
  store.data.dashboards = store.data.dashboards.filter((d) => d.workspaceId !== workspaceId);
  store.data.relationships = store.data.relationships.filter((r) => r.workspaceId !== workspaceId);
  store.data.measures = store.data.measures.filter((m) => m.workspaceId !== workspaceId);
  store.data.agentSessions = store.data.agentSessions.filter((s) => s.workspaceId !== workspaceId);
  store.data.chatSessions = store.data.chatSessions.filter((c) => c.workspaceId !== workspaceId);
  store.data.seniorReports = store.data.seniorReports.filter((r) => r.workspaceId !== workspaceId);
  store.save();
  return { ok: true };
});

// ============================================================================
// Account-Scoped Chat Sessions (ChatGPT-Style Previous Session History)
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/chat-sessions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.chatSessions
    .filter((c) => c.workspaceId === workspaceId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
});

app.post('/api/v1/workspaces/:workspaceId/chat-sessions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const user = (request as unknown as { user?: User }).user;
  const body = (request.body || {}) as {
    id?: string;
    title?: string;
    messages?: { id: string; role: 'user' | 'assistant'; text: string; sql?: string; chartTitle?: string; timestamp: string }[];
  };
  const now = new Date().toISOString();
  if (body.id) {
    const existing = store.data.chatSessions.find((c) => c.id === body.id && c.workspaceId === workspaceId);
    if (existing) {
      if (body.title) existing.title = body.title;
      if (Array.isArray(body.messages)) existing.messages = body.messages.slice(-50);
      existing.updatedAt = now;
      store.save();
      return existing;
    }
  }
  const created = {
    id: body.id || newId('chat'),
    workspaceId,
    ownerId: user?.id,
    title: body.title || 'New Analysis Chat',
    messages: Array.isArray(body.messages) ? body.messages.slice(-50) : [],
    createdAt: now,
    updatedAt: now
  };
  store.data.chatSessions.unshift(created);
  store.save();
  return created;
});

app.delete('/api/v1/workspaces/:workspaceId/chat-sessions/:sessionId', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, sessionId } = request.params as { workspaceId: string; sessionId: string };
  store.data.chatSessions = store.data.chatSessions.filter((c) => !(c.workspaceId === workspaceId && c.id === sessionId));
  store.save();
  return { ok: true };
});

// ============================================================================
// Senior Data Analyst Deep Insights & Predictive Forecasting Reports
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/senior-reports', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.seniorReports.filter((r) => r.workspaceId === workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/senior-reports/generate', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { dashboardId?: string; problemStatement?: string; title?: string };
  return generateSeniorAnalystReport(workspaceId, body);
});

app.delete('/api/v1/workspaces/:workspaceId/senior-reports/:reportId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, reportId } = request.params as { workspaceId: string; reportId: string };
  store.data.seniorReports = store.data.seniorReports.filter((r) => !(r.workspaceId === workspaceId && r.id === reportId));
  store.save();
  return { ok: true };
});

// ============================================================================
// Tables, Multi-File Upload (10+ Files / Append / Multi-Table) & Data Prep
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/tables', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return getAllTableSchemas(workspaceId);
});

app.get('/api/v1/workspaces/:workspaceId/tables/:table/preview', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, table } = request.params as { workspaceId: string; table: string };
  const { limit, offset } = request.query as { limit?: string; offset?: string };
  const lim = Math.min(1000, Math.max(10, Number(limit || 50)));
  const off = Math.max(0, Math.floor(Number(offset || 0)));
  const [res, cntRes] = await Promise.all([
    runRawSql(workspaceId, `SELECT * FROM ${quoteIdent(table)} LIMIT ${lim} OFFSET ${off}`, { maxRows: lim }),
    runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${quoteIdent(table)}`, { maxRows: 1 })
  ]);
  return {
    ...res,
    totalSourceRows: Number(cntRes.rows[0]?.cnt ?? res.rowCount)
  };
});

app.delete('/api/v1/workspaces/:workspaceId/tables/:table', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, table } = request.params as { workspaceId: string; table: string };
  await executeStatement(workspaceId, `DROP TABLE IF EXISTS ${quoteIdent(table)}`);
  store.data.relationships = store.data.relationships.filter(
    (r) => !(r.workspaceId === workspaceId && (r.fromTable === table || r.toTable === table))
  );
  store.save();
  return { ok: true };
});

app.post('/api/v1/workspaces/:workspaceId/upload', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const query = request.query as { mode?: 'separate' | 'append'; targetTable?: string };
  const mode: 'separate' | 'append' = query.mode === 'append' ? 'append' : 'separate';
  const parts = request.parts();
  const savedFiles: { originalName: string; tempPath: string }[] = [];
  let formTargetTable = query.targetTable;
  let formMode: 'separate' | 'append' = mode;

  for await (const part of parts) {
    if (part.type === 'field') {
      if (part.fieldname === 'mode' && (part.value === 'append' || part.value === 'separate')) {
        formMode = part.value;
      }
      if (part.fieldname === 'targetTable' && typeof part.value === 'string' && part.value.trim()) {
        formTargetTable = part.value.trim();
      }
    } else if (part.type === 'file') {
      const ext = path.extname(part.filename || '.csv') || '.csv';
      const tempPath = path.join(getUploadsDir(), `${newId('up')}${ext}`);
      // Stream to disk with backpressure (never buffers a 1GB file in memory)
      await pipeline(part.file, fs.createWriteStream(tempPath));
      if (part.file.truncated) {
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // ignore
        }
        return reply.code(413).send({ error: `${part.filename} exceeds the 1 GB per-file limit` });
      }
      savedFiles.push({ originalName: part.filename || 'dataset.csv', tempPath });
    }
  }

  if (savedFiles.length === 0) {
    return reply.code(400).send({ error: 'No files uploaded' });
  }

  try {
    const result = await ingestUploadedFiles(workspaceId, savedFiles, formMode, formTargetTable);
    // Automatically detect & save verified relationships on upload so ANY dataset builds its data model automatically!
    try {
      const detected = await autoDetectRelationships(workspaceId);
      const existing = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
      const keyOf = (r: TableRelationship) => [`${r.fromTable}.${r.fromColumn}`, `${r.toTable}.${r.toColumn}`].sort().join('|');
      const seen = new Set(existing.map(keyOf));
      let added = 0;
      for (const rel of detected) {
        if (!seen.has(keyOf(rel))) {
          store.data.relationships.push(rel);
          seen.add(keyOf(rel));
          added++;
        }
      }
      if (added > 0) store.save();
    } catch {
      // ignore relationship detection errors on single-table uploads
    }
    await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
    return result;
  } finally {
    for (const f of savedFiles) {
      try {
        fs.unlinkSync(f.tempPath);
      } catch {
        // ignore
      }
    }
  }
});

// Power BI "Enter Data" — Paste CSV / TSV / Excel / Text table directly into DuckDB
app.post('/api/v1/workspaces/:workspaceId/data/enter', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { tableName, content } = (request.body || {}) as { tableName?: string; content?: string };
  if (!content || !content.trim()) {
    return reply.code(400).send({ error: 'Please paste tabular data (CSV, TSV, or Excel cells).' });
  }
  const cleanName = sanitizeTableName(tableName || 'entered_data');
  const tempPath = path.join(getUploadsDir(), `${newId('enter')}.txt`);
  fs.writeFileSync(tempPath, content.trim(), 'utf-8');
  try {
    const result = await ingestUploadedFiles(
      workspaceId,
      [{ tempPath, originalName: `${cleanName}.txt` }],
      'separate',
      cleanName
    );
    await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
    return result;
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }
});

// Zero-Copy 200M+ Row Local / Partitioned File Attach (Parquet, CSV, TSV, JSON/NDJSON, or globs like D:\data\*.parquet)
app.post('/api/v1/workspaces/:workspaceId/data/attach-path', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { filePath, tableName, mode = 'view' } = (request.body || {}) as {
    filePath?: string;
    tableName?: string;
    mode?: 'view' | 'materialize';
  };
  if (!filePath || !filePath.trim()) {
    return reply.code(400).send({ error: 'Please provide a local file path or glob pattern (e.g. D:\\data\\sales_200m.parquet).' });
  }
  try {
    const result = await attachLocalBigDataFile(workspaceId, filePath, tableName, mode === 'materialize' ? 'materialize' : 'view');
    await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
    const detected = await autoDetectRelationships(workspaceId).catch(() => []);
    if (detected.length > 0) {
      const existing = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
      let added = 0;
      for (const rel of detected) {
        const dup = existing.some(
          (e) =>
            (e.fromTable === rel.fromTable && e.fromColumn === rel.fromColumn && e.toTable === rel.toTable && e.toColumn === rel.toColumn) ||
            (e.fromTable === rel.toTable && e.fromColumn === rel.toColumn && e.toTable === rel.fromTable && e.toColumn === rel.fromColumn)
        );
        if (!dup) {
          store.data.relationships.push({ ...rel, workspaceId });
          added++;
        }
      }
      if (added > 0) store.save();
    }
    return result;
  } catch (err) {
    return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to attach file path' });
  }
});

// Benchmark / Stress-Test Generator: Generate N rows (up to 200,000,000 rows) in DuckDB to prove speed!
app.post('/api/v1/workspaces/:workspaceId/generate-benchmark', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { rows = 1000000, tableName = 'benchmark_sales' } = (request.body || {}) as { rows?: number; tableName?: string };
  const count = Math.min(200_000_000, Math.max(1000, Number(rows)));
  const cleanName = sanitizeTableName(tableName);
  const started = performance.now();
  await executeStatement(
    workspaceId,
    `CREATE OR REPLACE TABLE ${quoteIdent(cleanName)} AS
     SELECT
       i AS tx_id,
       DATE '2024-01-01' + CAST(i % 730 AS INTEGER) AS tx_date,
       CASE i % 4 WHEN 0 THEN 'North America' WHEN 1 THEN 'Europe' WHEN 2 THEN 'Asia Pacific' ELSE 'Latin America' END AS region,
       CASE i % 5 WHEN 0 THEN 'Technology' WHEN 1 THEN 'Furniture' WHEN 2 THEN 'Services' WHEN 3 THEN 'Healthcare' ELSE 'Retail' END AS category,
       ROUND(25.0 + (i * 17 % 950) * 1.13, 2) AS revenue,
       ROUND((25.0 + (i * 17 % 950) * 1.13) * (0.18 + (i % 25) * 0.01), 2) AS profit
     FROM generate_series(1, ${count}) AS t(i)`
  );
  const elapsedMs = Math.round(performance.now() - started);
  const profile = await profileTable(workspaceId, cleanName);
  return { elapsedMs, table: profile };
});

// Data Quality Audit & Power Query Prep
app.get('/api/v1/workspaces/:workspaceId/cleaning-suggestions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return generateCleaningSuggestions(workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/prep', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Parameters<typeof applyDataPrepTransform>[1] & { _label?: string; _skipRecord?: boolean };
  const label =
    body._label ||
    `${body.type}${'table' in body && body.table ? ` on ${body.table}` : ''}${'column' in body && body.column ? `.${body.column}` : ''}`;
  const result = await applyDataPrepTransform(workspaceId, body, label);
  if (!body._skipRecord) {
    recordPrepStep(workspaceId, label, body as unknown as Record<string, unknown>, 'ok');
  }
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return result;
});

// Power BI Time-Travel Snapshot History (Undo / Redo / Restore Any Step)
app.get('/api/v1/workspaces/:workspaceId/prep/history', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return getPrepHistory(workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/prep/undo', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const res = await undoPrepStep(workspaceId);
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return res;
});

app.post('/api/v1/workspaces/:workspaceId/prep/redo', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const res = await redoPrepStep(workspaceId);
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return res;
});

app.post('/api/v1/workspaces/:workspaceId/prep/restore', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { index } = (request.body || {}) as { index?: number };
  const res = await restorePrepHistoryStep(workspaceId, Number(index ?? 0));
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return res;
});

// Dynamic Dataset-Aware AI Power Query Suggestions & Natural-Language AI Transform
app.get('/api/v1/workspaces/:workspaceId/prep/ai-suggestions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return getDynamicPowerQuerySuggestions(workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/prep/ai-transform', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { prompt, table } = (request.body || {}) as { prompt?: string; table?: string };
  if (!prompt || !prompt.trim()) return reply.code(400).send({ error: 'Transform prompt is required' });
  const res = await executeNaturalLanguageTransform(workspaceId, prompt.trim(), table);
  recordPrepStep(workspaceId, `AI: ${prompt.trim().slice(0, 48)}`, { type: 'custom_sql', sql: res.executedSql }, 'ok');
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return res;
});

app.get('/api/v1/workspaces/:workspaceId/prep/steps', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.prepSteps.filter((s) => s.workspaceId === workspaceId);
});

app.put('/api/v1/workspaces/:workspaceId/prep/steps/:stepId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, stepId } = request.params as { workspaceId: string; stepId: string };
  const { enabled } = (request.body as { enabled?: boolean }) || {};
  const step = store.data.prepSteps.find((s) => s.workspaceId === workspaceId && s.id === stepId);
  if (step && enabled !== undefined) {
    step.enabled = Boolean(enabled);
    store.save();
  }
  return step || { ok: false };
});

app.delete('/api/v1/workspaces/:workspaceId/prep/steps/:stepId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, stepId } = request.params as { workspaceId: string; stepId: string };
  store.data.prepSteps = store.data.prepSteps.filter((s) => !(s.workspaceId === workspaceId && s.id === stepId));
  store.save();
  return { ok: true };
});

app.post('/api/v1/workspaces/:workspaceId/prep/steps/replay', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const out = await replayPrepSteps(workspaceId);
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return out;
});

// ============================================================================
// External Live Databases (PostgreSQL, MySQL, SQLite)
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/connections', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.externalConnections
    .filter((c) => c.workspaceId === workspaceId)
    .map((c) => ({ ...c, password: c.password ? '********' : '' }));
});

app.post('/api/v1/workspaces/:workspaceId/connections/test', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<ExternalConnection, 'id' | 'workspaceId' | 'createdAt'>;
  return testExternalConnection({ ...body, id: 'test', workspaceId, createdAt: '' });
});

app.post('/api/v1/workspaces/:workspaceId/connections', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<ExternalConnection, 'id' | 'workspaceId' | 'createdAt'> & { importTables?: string[] };
  const conn: ExternalConnection = {
    id: newId('conn'),
    workspaceId,
    name: body.name,
    type: body.type,
    host: body.host,
    port: body.port,
    database: body.database,
    username: body.username,
    password: body.password,
    ssl: body.ssl,
    createdAt: new Date().toISOString()
  };
  store.data.externalConnections.push(conn);
  store.save();

  let importedTables: Awaited<ReturnType<typeof importExternalTablesToDuckDB>> = [];
  if (body.importTables && body.importTables.length > 0) {
    importedTables = await importExternalTablesToDuckDB(workspaceId, conn, body.importTables);
  }
  return { connection: { ...conn, password: '********' }, importedTables };
});

// ============================================================================
// Visual Relationship Model View & Calculated Measures
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/model', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const tables = await getAllTableSchemas(workspaceId);
  const relationships = await revalidateWorkspaceRelationships(workspaceId);
  return {
    tables,
    relationships,
    measures: store.data.measures.filter((m) => m.workspaceId === workspaceId),
    nodePositions: store.data.nodePositions[workspaceId] || []
  };
});

app.post('/api/v1/workspaces/:workspaceId/model/auto-detect', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const detected = await autoDetectRelationships(workspaceId);
  // Remove previously stored joins that are now known to fan out (many-to-many)
  const revalidated = await revalidateWorkspaceRelationships(workspaceId);
  const removedInvalid = revalidated.filter((r) => r.valid === false);
  store.data.relationships = store.data.relationships.filter((r) => !(r.workspaceId === workspaceId && r.valid === false));
  const existing = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
  const samePair = (a: TableRelationship, b: TableRelationship) =>
    (a.fromTable === b.fromTable && a.fromColumn === b.fromColumn && a.toTable === b.toTable && a.toColumn === b.toColumn) ||
    (a.fromTable === b.toTable && a.fromColumn === b.toColumn && a.toTable === b.fromTable && a.toColumn === b.fromColumn);
  let added = 0;
  for (const d of detected) {
    const exists = existing.some((e) => samePair(e, d));
    if (!exists) {
      store.data.relationships.push(d);
      added++;
    }
  }
  store.save();
  return {
    added,
    removedInvalid: removedInvalid.length,
    relationships: store.data.relationships.filter((r) => r.workspaceId === workspaceId)
  };
});

app.post('/api/v1/workspaces/:workspaceId/relationships', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<TableRelationship, 'id' | 'workspaceId'>;
  if (!body.fromTable || !body.toTable || !body.fromColumn || !body.toColumn) {
    return reply.code(400).send({ error: 'fromTable, fromColumn, toTable and toColumn are required' });
  }
  const draft: TableRelationship = {
    ...body,
    id: newId('rel'),
    workspaceId,
    joinType: body.joinType || 'LEFT',
    cardinality: body.cardinality || 'many-to-one',
    active: body.active ?? true
  };
  const [rel] = await validateRelationships(workspaceId, [draft]);
  if (!rel) return reply.code(400).send({ error: 'One of the tables does not exist' });
  store.data.relationships.push(rel);
  store.save();
  return rel;
});

app.delete('/api/v1/workspaces/:workspaceId/relationships/:relId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { relId } = request.params as { relId: string };
  store.data.relationships = store.data.relationships.filter((r) => r.id !== relId);
  store.save();
  return { ok: true };
});

app.put('/api/v1/workspaces/:workspaceId/model/positions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const positions = request.body as TableNodePosition[];
  store.data.nodePositions[workspaceId] = positions;
  store.save();
  return { ok: true };
});

app.post('/api/v1/workspaces/:workspaceId/measures', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<CalculatedMeasure, 'id' | 'workspaceId' | 'createdAt'>;
  const m: CalculatedMeasure = {
    ...body,
    id: newId('m'),
    workspaceId,
    createdAt: new Date().toISOString()
  };
  store.data.measures.push(m);
  store.save();
  return m;
});

app.delete('/api/v1/workspaces/:workspaceId/measures/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { id } = request.params as { id: string };
  store.data.measures = store.data.measures.filter((m) => m.id !== id);
  store.save();
  return { ok: true };
});

// ============================================================================
// Query Execution (Visual AST, SQL, Filtered Dashboard Query & Explain Spike)
// ============================================================================

app.post('/api/v1/workspaces/:workspaceId/query/visual', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const ast = request.body as VisualQueryAST;
  const sql = compileVisualQuery(workspaceId, ast);
  const isRawBrowse = (!ast.dimensions || ast.dimensions.length === 0) && (!ast.metrics || ast.metrics.length === 0);
  if (isRawBrowse) {
    const countSql = compileVisualCountQuery(workspaceId, ast);
    const [res, cntRes] = await Promise.all([
      runRawSql(workspaceId, sql, { maxRows: Math.min(5000, ast.limit || 1000) }),
      runRawSql(workspaceId, countSql, { maxRows: 1 })
    ]);
    return {
      ...res,
      totalSourceRows: Number(cntRes.rows[0]?.cnt ?? res.rowCount)
    };
  }
  return runRawSql(workspaceId, sql);
});

app.post('/api/v1/workspaces/:workspaceId/query/sql', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { sql, filters } = request.body as {
    sql: string;
    filters?: { column: string; values: string[]; table?: string }[];
  };
  const rlsFilters = getActiveRlsFiltersForUser(workspaceId, request.authUser);
  const combined = [...(filters || []), ...rlsFilters];
  if (combined.length > 0) {
    return runDashboardFilteredSql(workspaceId, sql, combined);
  }
  return runRawSql(workspaceId, sql);
});

app.post('/api/v1/workspaces/:workspaceId/query/dax', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { dax } = (request.body as { dax?: string }) || {};
  if (!dax?.trim()) return reply.code(400).send({ error: 'DAX query or measure expression is required.' });
  try {
    return await runDaxQuery(workspaceId, dax);
  } catch (err) {
    return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/v1/workspaces/:workspaceId/explain-change', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Parameters<typeof explainSpikeOrDrop>[1];
  return explainSpikeOrDrop(workspaceId, body);
});

// ============================================================================
// Saved Questions & Multi-Page Dashboards
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/questions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.questions.filter((q) => q.workspaceId === workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/questions', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<SavedQuestion, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>;
  const now = new Date().toISOString();
  const q: SavedQuestion = {
    ...body,
    id: newId('q'),
    workspaceId,
    collectionName: body.collectionName || 'General',
    createdAt: now,
    updatedAt: now
  };
  store.data.questions.unshift(q);
  store.save();
  return q;
});

app.put('/api/v1/workspaces/:workspaceId/questions/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { id } = request.params as { id: string };
  const idx = store.data.questions.findIndex((q) => q.id === id);
  if (idx === -1) return reply.code(404).send({ error: 'Question not found' });
  store.data.questions[idx] = {
    ...store.data.questions[idx],
    ...(request.body as Partial<SavedQuestion>),
    updatedAt: new Date().toISOString()
  };
  store.save();
  return store.data.questions[idx];
});

app.delete('/api/v1/workspaces/:workspaceId/questions/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { id } = request.params as { id: string };
  store.data.questions = store.data.questions.filter((q) => q.id !== id);
  store.save();
  return { ok: true };
});

app.get('/api/v1/workspaces/:workspaceId/dashboards', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.dashboards.filter((d) => d.workspaceId === workspaceId);
});

app.get('/api/v1/workspaces/:workspaceId/dashboards/:id', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const dash = store.data.dashboards.find((d) => d.id === id && d.workspaceId === workspaceId);
  if (!dash) return reply.code(404).send({ error: 'Dashboard not found' });

  // Universally enrich EVERY project's dashboard pages with 5-10 context-scored global slicers
  // (Month Period + Problem Statement & schema dimensions) without losing any configured slicers.
  const schemas = await getAllTableSchemas(workspaceId);
  const rels = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
  const wsQuestions = store.data.questions.filter((q) => q.workspaceId === workspaceId);
  const dashContext = [
    dash.name,
    dash.description || '',
    ...wsQuestions.slice(0, 30).map((q) => q.name)
  ].join(' ');

  const enrichedDash: Dashboard = {
    ...dash,
    pages: dash.pages.map((p) => {
      if (p.kind === 'landing') return p;
      const pageContext = `${dashContext} ${p.name} ${p.description || ''} ${p.cards.map((c) => c.title || '').join(' ')}`;
      const nextSlicers = selectSmartWorkspaceSlicers(workspaceId, schemas, rels, pageContext, p.slicers || [], 10);
      return { ...p, slicers: nextSlicers };
    })
  };

  // Also include distinct slicer values for fast dashboard load
  const slicerValues: Record<string, string[]> = {};
  for (const page of enrichedDash.pages) {
    for (const sl of page.slicers) {
      if (slicerValues[sl.column]) continue;
      try {
        if (sl.column.startsWith('__month__:')) {
          const realCol = sl.column.slice('__month__:'.length);
          const res = await runRawSql(
            workspaceId,
            `SELECT DISTINCT strftime(TRY_CAST(${quoteIdent(realCol)} AS DATE), '%Y-%m') AS v FROM ${quoteIdent(sl.table)} WHERE TRY_CAST(${quoteIdent(realCol)} AS DATE) IS NOT NULL ORDER BY 1 DESC LIMIT 200`
          );
          slicerValues[sl.column] = res.rows.map((r) => String(r.v));
        } else {
          const res = await runRawSql(
            workspaceId,
            `SELECT DISTINCT CAST(${quoteIdent(sl.column)} AS VARCHAR) AS v FROM ${quoteIdent(sl.table)} WHERE ${quoteIdent(sl.column)} IS NOT NULL ORDER BY 1 LIMIT 2000`
          );
          slicerValues[sl.column] = res.rows.map((r) => String(r.v));
        }
      } catch {
        slicerValues[sl.column] = [];
      }
    }
  }

  return {
    dashboard: enrichedDash,
    questions: store.data.questions.filter((q) => q.workspaceId === workspaceId),
    slicerValues
  };
});

app.post('/api/v1/workspaces/:workspaceId/dashboards', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Partial<Dashboard>;
  const now = new Date().toISOString();
  const dash: Dashboard = {
    id: newId('dash'),
    workspaceId,
    collectionName: body.collectionName || 'Client Deliverables',
    name: body.name || 'New Executive Dashboard',
    description: body.description || '',
    clientSubtitle: body.clientSubtitle || '',
    palette: body.palette || 'powerbi',
    executiveSummary: body.executiveSummary || '',
    recommendations: body.recommendations || [],
    pages: body.pages || [
      { id: newId('page'), name: 'Overview', slicers: [], whatIfParams: [], cards: [] }
    ],
    createdAt: now,
    updatedAt: now
  };
  store.data.dashboards.unshift(dash);
  store.save();
  return dash;
});

app.put('/api/v1/workspaces/:workspaceId/dashboards/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { id } = request.params as { id: string };
  const idx = store.data.dashboards.findIndex((d) => d.id === id);
  if (idx === -1) return reply.code(404).send({ error: 'Dashboard not found' });
  store.data.dashboards[idx] = {
    ...store.data.dashboards[idx],
    ...(request.body as Partial<Dashboard>),
    updatedAt: new Date().toISOString()
  };
  store.save();
  return store.data.dashboards[idx];
});

app.delete('/api/v1/workspaces/:workspaceId/dashboards/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { id } = request.params as { id: string };
  store.data.dashboards = store.data.dashboards.filter((d) => d.id !== id);
  store.save();
  return { ok: true };
});

// ============================================================================
// 5-Stage Agentic Senior Analyst (HITL) & Ask Anything AI
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/agent/sessions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.agentSessions.filter((s) => s.workspaceId === workspaceId);
});

app.get('/api/v1/workspaces/:workspaceId/agent/suggested-briefs', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return getSuggestedAutopilotBriefs(workspaceId);
});

app.delete('/api/v1/workspaces/:workspaceId/agent/sessions/:sessionId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, sessionId } = request.params as { workspaceId: string; sessionId: string };
  store.data.agentSessions = store.data.agentSessions.filter((s) => !(s.workspaceId === workspaceId && s.id === sessionId));
  store.save();
  return { ok: true };
});

app.delete('/api/v1/workspaces/:workspaceId/agent/sessions', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  store.data.agentSessions = store.data.agentSessions.filter((s) => s.workspaceId !== workspaceId);
  store.save();
  return { ok: true };
});

app.post('/api/v1/workspaces/:workspaceId/agent/start', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { clientBrief } = request.body as { clientBrief: string };
  let effectiveBrief = (clientBrief || '').trim();
  if (!effectiveBrief) {
    const suggested = await getSuggestedAutopilotBriefs(workspaceId);
    effectiveBrief = suggested.defaultBrief || 'Perform a full executive analysis of the uploaded dataset with key metrics, breakdowns, trends, and 3 actionable recommendations.';
  }
  return startAgentSession(workspaceId, effectiveBrief);
});

app.post('/api/v1/agent/:sessionId/stage1-approve', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { sessionId } = request.params as { sessionId: string };
  const { approvedIds } = request.body as { approvedIds: string[] };
  return approveStage1Cleaning(sessionId, approvedIds || []);
});

app.post('/api/v1/agent/:sessionId/stage2-approve', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { sessionId } = request.params as { sessionId: string };
  const { relationships, measures } = request.body as {
    relationships: TableRelationship[];
    measures: CalculatedMeasure[];
  };
  return approveStage2ModelAndPlan(sessionId, relationships || [], measures || []);
});

app.post('/api/v1/agent/:sessionId/stage3-build', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { sessionId } = request.params as { sessionId: string };
  const { items, dashboardName } = request.body as { items: AgentPlanItem[]; dashboardName?: string };
  return buildDashboardAndInterpretStage45(sessionId, items || [], dashboardName);
});

app.post('/api/v1/ai/ask', { preHandler: requireAuth }, async (request) => {
  const body = request.body as AskAIRequest;
  return askAnythingAI(body, request.authUser?.email);
});

app.get('/api/v1/workspaces/:workspaceId/ai/starters', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return { prompts: await getStarterPromptsForWorkspace(workspaceId) };
});

app.post('/api/v1/ai/sql-generate', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, prompt } = request.body as { workspaceId: string; prompt: string };
  return generateSqlWithAI(workspaceId, prompt, request.authUser?.email);
});

app.post('/api/v1/ai/sql-debug', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, sql, error } = request.body as { workspaceId: string; sql: string; error: string };
  return debugSqlWithAI(workspaceId, sql, error, request.authUser?.email);
});

app.post('/api/v1/ai/summarize', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, title, rows, columns } = request.body as {
    workspaceId: string;
    title: string;
    rows: Record<string, unknown>[];
    columns: { name: string; type: string }[];
  };
  return summarizeDataWithAI(workspaceId, title, rows || [], columns || [], request.authUser?.email);
});

app.get('/api/v1/workspaces/:workspaceId/search', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { q = '' } = request.query as { q?: string };
  return semanticSearchWorkspace(workspaceId, q);
});

// ============================================================================
// Data Studio Glossary ("Define once, used everywhere")
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/glossary', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.glossary.filter((g) => g.workspaceId === workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/glossary', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<GlossaryTerm, 'id' | 'workspaceId' | 'createdAt'>;
  const term: GlossaryTerm = {
    id: newId('gl'),
    workspaceId,
    term: body.term,
    synonyms: Array.isArray(body.synonyms) ? body.synonyms : [],
    definition: body.definition,
    formulaHint: body.formulaHint,
    createdAt: new Date().toISOString()
  };
  store.data.glossary.unshift(term);
  store.save();
  return term;
});

app.delete('/api/v1/workspaces/:workspaceId/glossary/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { id } = request.params as { id: string };
  store.data.glossary = store.data.glossary.filter((g) => g.id !== id);
  store.save();
  return { ok: true };
});

// ============================================================================
// AI Governance, Audit Logs & Usage Stats + Official MCP Server & Agent API
// ============================================================================

app.get('/api/v1/ai/governance', { preHandler: requireAuth }, async () => {
  const logs = store.data.aiAuditLogs;
  const bySourceMap = new Map<string, number>();
  const byDayMap = new Map<string, { conversations: number; tokens: number }>();

  for (const l of logs) {
    bySourceMap.set(l.source, (bySourceMap.get(l.source) ?? 0) + 1);
    const day = l.createdAt.slice(0, 10);
    const cur = byDayMap.get(day) || { conversations: 0, tokens: 0 };
    cur.conversations += 1;
    cur.tokens += l.tokensEstimate;
    byDayMap.set(day, cur);
  }

  return {
    governance: store.data.aiGovernance,
    totalInteractions: logs.length,
    totalTokensEstimate: logs.reduce((a, b) => a + b.tokensEstimate, 0),
    bySource: Array.from(bySourceMap.entries()).map(([source, count]) => ({ source, count })),
    byDay: Array.from(byDayMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, v]) => ({ day, ...v })),
    recentLogs: logs.slice(0, 50)
  };
});

app.put('/api/v1/ai/governance', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const patch = request.body as Partial<AIGovernanceSettings>;
  store.data.aiGovernance = { ...store.data.aiGovernance, ...patch };
  store.save();
  return store.data.aiGovernance;
});

app.get('/api/v1/agent-keys', { preHandler: requireAuth }, async () =>
  store.data.agentApiKeys.map(({ secretHash: _, rawTokenPreview: __, ...clean }) => clean)
);

app.post('/api/v1/agent-keys', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { name, workspaceId, scopes } = request.body as {
    name: string;
    workspaceId: string;
    scopes?: ('read_schema' | 'run_sql' | 'manage_content')[];
  };
  const rawSecret = `wtbi_${crypto.randomBytes(18).toString('hex')}`;
  const entry = {
    id: newId('key'),
    name: name || 'External AI Agent Key',
    keyPrefix: rawSecret.slice(0, 12) + '...',
    workspaceId,
    scopes: scopes || ['read_schema', 'run_sql', 'manage_content'],
    secretHash: hashPassword(rawSecret),
    createdAt: new Date().toISOString()
  };
  store.data.agentApiKeys.unshift(entry);
  store.save();
  const { secretHash: _, ...clean } = entry;
  return { key: clean, rawSecret };
});

app.delete('/api/v1/agent-keys/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { id } = request.params as { id: string };
  store.data.agentApiKeys = store.data.agentApiKeys.filter((k) => k.id !== id);
  store.save();
  return { ok: true };
});

// Official Model Context Protocol (MCP) JSON-RPC 2.0 Endpoint
app.post('/api/v1/mcp', async (request, reply) => {
  if (!store.data.aiGovernance.enableMcpServer) {
    return reply.code(403).send({ error: 'MCP server is disabled in AI Governance settings.' });
  }
  const rpc = request.body as { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  const id = rpc?.id ?? null;

  if (rpc.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'wondertech-bi-mcp', version: '1.0.0' }
      }
    };
  }

  if (rpc.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'list_workspaces',
            description: 'List all client analytics workspaces in WonderTech BI',
            inputSchema: { type: 'object', properties: {} }
          },
          {
            name: 'get_semantic_schema',
            description: 'Get tables, columns, verified relationships, canonical metrics, and glossary definitions for a workspace',
            inputSchema: {
              type: 'object',
              properties: { workspaceId: { type: 'string' } },
              required: ['workspaceId']
            }
          },
          {
            name: 'run_duckdb_sql',
            description: 'Execute a read-only DuckDB SQL query against a workspace and return structured rows',
            inputSchema: {
              type: 'object',
              properties: { workspaceId: { type: 'string' }, sql: { type: 'string' } },
              required: ['workspaceId', 'sql']
            }
          },
          {
            name: 'ask_wonderbot',
            description: 'Ask a plain-English analytics question and get verified SQL, data rows, chart config, and interpretation',
            inputSchema: {
              type: 'object',
              properties: { workspaceId: { type: 'string' }, question: { type: 'string' } },
              required: ['workspaceId', 'question']
            }
          }
        ]
      }
    };
  }

  if (rpc.method === 'tools/call') {
    const toolName = String((rpc.params as { name?: string })?.name || '');
    const args = ((rpc.params as { arguments?: Record<string, unknown> })?.arguments || {}) as Record<string, string>;
    const started = performance.now();
    try {
      let payload: unknown;
      if (toolName === 'list_workspaces') {
        payload = store.data.workspaces;
      } else if (toolName === 'get_semantic_schema') {
        const wsId = args.workspaceId || store.data.workspaces[0]?.id || 'ws_demo_retail';
        payload = {
          tables: await getAllTableSchemas(wsId),
          relationships: store.data.relationships.filter((r) => r.workspaceId === wsId),
          measures: store.data.measures.filter((m) => m.workspaceId === wsId),
          glossary: store.data.glossary.filter((g) => g.workspaceId === wsId)
        };
      } else if (toolName === 'run_duckdb_sql') {
        const wsId = args.workspaceId || store.data.workspaces[0]?.id || 'ws_demo_retail';
        payload = await runRawSql(wsId, args.sql);
      } else if (toolName === 'ask_wonderbot') {
        const wsId = args.workspaceId || store.data.workspaces[0]?.id || 'ws_demo_retail';
        payload = await askAnythingAI({ workspaceId: wsId, question: args.question }, 'mcp-agent@wondertech.bi');
      } else {
        throw new Error(`Unknown MCP tool: ${toolName}`);
      }
      recordAIAudit({
        workspaceId: args.workspaceId || 'ws_demo_retail',
        userEmail: 'mcp-agent@wondertech.bi',
        source: 'mcp',
        prompt: `MCP ${toolName}`,
        sql: args.sql,
        provider: 'Official MCP Server',
        latencyMs: performance.now() - started
      });
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) }
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
});

// ============================================================================
// All 4 Freelance Client Delivery Exports & Public Share Links
// ============================================================================

// Delivery Mode 1: Standalone 100% Offline Interactive HTML (w/ optional AES-256 password)
app.post('/api/v1/workspaces/:workspaceId/dashboards/:id/export/html', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const { password, clientName } = (request.body || {}) as { password?: string; clientName?: string };
  const { filename, html } = await generateOfflineInteractiveHtml(workspaceId, id, { password, clientName });
  reply.header('Content-Type', 'text/html; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${filename}"`);
  return html;
});

// Delivery Mode 2: Multi-sheet Excel Data Pack (.xlsx)
app.get('/api/v1/workspaces/:workspaceId/dashboards/:id/export/xlsx', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const { filename, buffer } = await generateDashboardExcelWorkbook(workspaceId, id);
  reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  reply.header('Content-Disposition', `attachment; filename="${filename}"`);
  return buffer;
});

// Delivery Mode 3: Portable Client Project Bundle (.wtbi.json)
app.get('/api/v1/workspaces/:workspaceId/export/project', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { filename, bundle } = await exportWorkspaceProjectBundle(workspaceId);
  reply.header('Content-Type', 'application/json');
  reply.header('Content-Disposition', `attachment; filename="${filename}"`);
  return bundle;
});

app.post('/api/v1/workspaces/import/project', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  return importWorkspaceProjectBundle(request.body as Record<string, unknown>);
});

// Delivery Mode 4: Live Hosted Client Share Links & Embeds
app.get('/api/v1/workspaces/:workspaceId/shares', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.shareLinks
    .filter((s) => s.workspaceId === workspaceId)
    .map(({ passwordHash: _, ...clean }) => clean);
});

app.post('/api/v1/workspaces/:workspaceId/dashboards/:id/share', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const { title, password, expiresInDays, allowExport } = (request.body || {}) as {
    title?: string;
    password?: string;
    expiresInDays?: number;
    allowExport?: boolean;
  };
  const dash = store.data.dashboards.find((d) => d.id === id);
  const link = {
    id: newId('sh'),
    token: crypto.randomBytes(12).toString('hex'),
    workspaceId,
    dashboardId: id,
    title: title || dash?.name || 'Client Report',
    hasPassword: Boolean(password && password.trim()),
    passwordHash: password && password.trim() ? hashPassword(password.trim()) : undefined,
    expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86400000).toISOString() : undefined,
    allowExport: allowExport ?? true,
    createdAt: new Date().toISOString()
  };
  store.data.shareLinks.unshift(link);
  store.save();
  const { passwordHash: _, ...clean } = link;
  return clean;
});

app.delete('/api/v1/shares/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { id } = request.params as { id: string };
  store.data.shareLinks = store.data.shareLinks.filter((s) => s.id !== id);
  store.save();
  return { ok: true };
});

// Public read-only endpoint for shared client dashboards (no WonderTech login required!)
app.post('/api/v1/public/share/:token', async (request, reply) => {
  const { token } = request.params as { token: string };
  const { password, filters } = (request.body || {}) as {
    password?: string;
    filters?: { column: string; values: string[] }[];
  };
  const share = store.data.shareLinks.find((s) => s.token === token);
  if (!share) return reply.code(404).send({ error: 'Share link not found or revoked' });
  if (share.expiresAt && new Date(share.expiresAt).getTime() < Date.now()) {
    return reply.code(410).send({ error: 'This client share link has expired' });
  }
  if (share.hasPassword) {
    if (!password) return reply.code(401).send({ requiresPassword: true, title: share.title, branding: store.data.branding });
    if (!share.passwordHash || !verifyPassword(password, share.passwordHash)) {
      return reply.code(401).send({ requiresPassword: true, error: 'Incorrect password', title: share.title, branding: store.data.branding });
    }
  }

  const dash = store.data.dashboards.find((d) => d.id === share.dashboardId);
  if (!dash) return reply.code(404).send({ error: 'Dashboard no longer exists' });

  const cardResults: Record<string, unknown> = {};
  for (const page of dash.pages) {
    for (const card of page.cards) {
      if (card.kind !== 'question' || !card.questionId) continue;
      const q = store.data.questions.find((x) => x.id === card.questionId);
      if (!q) continue;
      try {
        const res = await runDashboardFilteredSql(share.workspaceId, q.sql, filters || []);
        cardResults[card.id] = { question: q, result: res };
      } catch {
        // skip
      }
    }
  }

  const slicerValues: Record<string, string[]> = {};
  for (const page of dash.pages) {
    for (const sl of page.slicers) {
      if (slicerValues[sl.column]) continue;
      try {
        const res = await runRawSql(
          share.workspaceId,
          `SELECT DISTINCT CAST(${quoteIdent(sl.column)} AS VARCHAR) AS v FROM ${quoteIdent(sl.table)} WHERE ${quoteIdent(sl.column)} IS NOT NULL ORDER BY 1 LIMIT 2000`
        );
        slicerValues[sl.column] = res.rows.map((r) => String(r.v));
      } catch {
        slicerValues[sl.column] = [];
      }
    }
  }

  return {
    branding: store.data.branding,
    share: { title: share.title, allowExport: share.allowExport },
    dashboard: dash,
    cardResults,
    slicerValues
  };
});

// ============================================================================
// Enterprise Automation: PPTX Export, Key Influencers, Cohort, Alerts, RLS, Cloud Connectors
// ============================================================================

app.post('/api/v1/workspaces/:workspaceId/dashboards/:id/export/pptx', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const dash = store.data.dashboards.find((d) => d.id === id && d.workspaceId === workspaceId);
  if (!dash) return reply.code(404).send({ error: 'Dashboard not found' });
  const buf = await generateDashboardPptxBuffer(workspaceId, dash);
  reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
    .header('Content-Disposition', `attachment; filename="${dash.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_Deck.pptx"`)
    .send(buf);
});

app.post('/api/v1/workspaces/:workspaceId/analytics/key-influencers', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { tableName, targetColumn, direction } = (request.body as {
    tableName?: string;
    targetColumn?: string;
    direction?: 'increase' | 'decrease';
  }) || {};
  if (!tableName || !targetColumn) return reply.code(400).send({ error: 'tableName and targetColumn are required' });
  return computeKeyInfluencers(workspaceId, tableName, targetColumn, direction || 'increase');
});

app.post('/api/v1/workspaces/:workspaceId/analytics/cohort', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { tableName, entityColumn, dateColumn } = (request.body as {
    tableName?: string;
    entityColumn?: string;
    dateColumn?: string;
  }) || {};
  if (!tableName || !entityColumn || !dateColumn) {
    return reply.code(400).send({ error: 'tableName, entityColumn, and dateColumn are required' });
  }
  return computeCohortRetention(workspaceId, tableName, entityColumn, dateColumn);
});

app.get('/api/v1/workspaces/:workspaceId/alerts', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return {
    rules: store.data.alertRules.filter((r) => r.workspaceId === workspaceId),
    events: store.data.alertEvents.filter((e) => e.workspaceId === workspaceId).slice(0, 50)
  };
});

app.post('/api/v1/workspaces/:workspaceId/alerts', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<AlertRule, 'id' | 'workspaceId' | 'createdAt'>;
  const rule: AlertRule = {
    ...body,
    id: newId('alert'),
    workspaceId,
    enabled: body.enabled ?? true,
    createdAt: new Date().toISOString()
  };
  store.data.alertRules.unshift(rule);
  store.save();
  return rule;
});

app.post('/api/v1/workspaces/:workspaceId/alerts/:alertId/run', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, alertId } = request.params as { workspaceId: string; alertId: string };
  const rule = store.data.alertRules.find((r) => r.workspaceId === workspaceId && r.id === alertId);
  if (!rule) return reply.code(404).send({ error: 'Alert rule not found' });
  return evaluateAlertRule(rule);
});

app.delete('/api/v1/workspaces/:workspaceId/alerts/:alertId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, alertId } = request.params as { workspaceId: string; alertId: string };
  store.data.alertRules = store.data.alertRules.filter((r) => !(r.workspaceId === workspaceId && r.id === alertId));
  store.save();
  return { ok: true };
});

app.get('/api/v1/workspaces/:workspaceId/rls', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.rlsRules.filter((r) => r.workspaceId === workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/rls', { preHandler: requireRole(['admin']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<RlsRule, 'id' | 'workspaceId' | 'createdAt'>;
  const rule: RlsRule = {
    ...body,
    id: newId('rls'),
    workspaceId,
    active: body.active ?? true,
    createdAt: new Date().toISOString()
  };
  store.data.rlsRules.unshift(rule);
  store.save();
  return rule;
});

app.delete('/api/v1/workspaces/:workspaceId/rls/:ruleId', { preHandler: requireRole(['admin']) }, async (request) => {
  const { workspaceId, ruleId } = request.params as { workspaceId: string; ruleId: string };
  store.data.rlsRules = store.data.rlsRules.filter((r) => !(r.workspaceId === workspaceId && r.id === ruleId));
  store.save();
  return { ok: true };
});

app.get('/api/v1/workspaces/:workspaceId/cloud-sources', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return store.data.cloudSources.filter((c) => c.workspaceId === workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/cloud-sources', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<CloudConnectorSource, 'id' | 'workspaceId' | 'createdAt'>;
  const src: CloudConnectorSource = {
    ...body,
    id: newId('cloud'),
    workspaceId,
    createdAt: new Date().toISOString()
  };
  store.data.cloudSources.unshift(src);
  store.save();
  const synced = await syncCloudSource(src);
  return { source: src, synced };
});

app.post('/api/v1/workspaces/:workspaceId/cloud-sources/:srcId/sync', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, srcId } = request.params as { workspaceId: string; srcId: string };
  const src = store.data.cloudSources.find((c) => c.workspaceId === workspaceId && c.id === srcId);
  if (!src) return reply.code(404).send({ error: 'Cloud source not found' });
  const synced = await syncCloudSource(src);
  return { source: src, synced };
});

app.delete('/api/v1/workspaces/:workspaceId/cloud-sources/:srcId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, srcId } = request.params as { workspaceId: string; srcId: string };
  store.data.cloudSources = store.data.cloudSources.filter((c) => !(c.workspaceId === workspaceId && c.id === srcId));
  store.save();
  return { ok: true };
});

// Serve production built web app if present (for single-server cloud & Docker hosting!)
const __indexDir = path.dirname(fileURLToPath(import.meta.url));
const webDistPath = path.resolve(__indexDir, '../../web/dist');
if (fs.existsSync(webDistPath)) {
  await app.register(fastifyStatic, {
    root: webDistPath,
    prefix: '/'
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'API route not found' });
    }
    return reply.sendFile('index.html');
  });
}

app.setErrorHandler((err: Error & { statusCode?: number }, _request, reply) => {
  const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
  reply.code(code).send({ error: err.message || 'Internal server error' });
});

// One-time repair of saved period-over-period KPIs (any workspace / dataset): MoM, QoQ and YoY
// must be a % change, not a raw difference of the latest two periods.
{
  let migrated = 0;
  for (const q of store.data.questions) {
    const fix = normalizePeriodChangeSql(q.sql || '');
    if (!fix.changed) continue;
    q.sql = fix.sql;
    q.chartConfig = { ...q.chartConfig, numberFormat: 'percent', yFields: fix.alias ? [fix.alias] : q.chartConfig.yFields };
    q.aiInsight = undefined; // the old insight quoted the raw difference
    q.updatedAt = new Date().toISOString();
    migrated++;
  }
  // AI-generated charts used to get Trendline / Forecast +3 / Spike overlays by default. Keep them only
  // when the chart itself asks for one; user-configured (non-AI) charts are left as they are.
  const asksForOverlay = /\b(forecast|predict|projection|trend ?line|anomal|spike|outlier)/i;
  for (const q of store.data.questions) {
    const a = q.chartConfig?.analytics;
    if (!a || !/autopilot|ai deliverables/i.test(q.collectionName || '')) continue;
    if (!(a.forecastPeriods || a.showTrendline || a.detectAnomalies)) continue;
    if (asksForOverlay.test(`${q.name} ${q.description || ''}`)) continue;
    q.chartConfig = { ...q.chartConfig, analytics: undefined };
    q.updatedAt = new Date().toISOString();
    migrated++;
  }
  if (migrated > 0) {
    store.save();
    console.log(`   Repaired ${migrated} saved visual(s): period-over-period KPIs to % change, unrequested forecast overlays removed.`);
  }
}

app.listen({ port: PORT, host: HOST }).then(async () => {
  // Background: flag legacy fan-out relationships so they are never used for joins
  for (const ws of store.data.workspaces) {
    try {
      const rels = await revalidateWorkspaceRelationships(ws.id);
      const bad = rels.filter((r) => r.valid === false).length;
      if (bad > 0) console.log(`   ⚠ ${ws.name}: ${bad} relationship(s) flagged as fan-out and excluded from joins`);
    } catch (err) {
      console.warn(`   Could not validate relationships for ${ws.name}:`, err instanceof Error ? err.message : err);
    }
  }
  startAlertScheduler();
  console.log(`\n🚀 WonderTech BI API running at http://localhost:${PORT}`);
  console.log(`   Default Login: admin@wondertech.bi / admin123`);
});
