import './loadEnv.js';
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
  AISummaryResponse,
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
import { runTableDeepProfile } from './profilingEngine.js';
import {
  createValidationRule,
  deleteValidationRule,
  listValidationRules,
  listValidationRuns,
  runValidationSuite,
  updateValidationRule,
  type CreateValidationRuleInput
} from './validationEngine.js';
import {
  analyzeCalculatedColumnDependencies,
  buildSchemaColumnMap,
  previewExpressionOnTable,
  validateAndCompileExpression,
  type CalculatedColumnDef
} from './expressionEngine.js';
import { analyzeJoin, executeIntelligentJoin } from './joinEngine.js';
import {
  archivePipeline,
  cancelPipelineRun,
  checkPipelineStaleness,
  createPipeline,
  executePipeline,
  generateAutopilotPipeline,
  getNodeRegistryMetadata,
  getPipeline,
  listDatasetLineage,
  listPipelines,
  listPipelineRuns,
  listPipelineVersions,
  previewPipelineNode,
  revertPipelineToVersion,
  updatePipeline,
  validatePipelineGraph
} from './pipelineEngine.js';
import {
  createPolicy,
  listPolicies,
  updatePolicy
} from './autopilotPolicyEngine.js';
import {
  analyzeAndCreateAutopilotPlan,
  approveAutopilotPlan,
  cancelAutopilotExecution,
  checkAutopilotPlanStaleness,
  executeAutopilotPlan,
  getAutopilotExecution,
  getAutopilotPlan,
  listAutopilotExecutions,
  listAutopilotPlans,
  listAutopilotPlanVersions,
  rejectAutopilotPlan,
  updateAutopilotPlan,
  validateAutopilotPlanSteps
} from './autopilotEngine.js';
import {
  deleteCustomWorkspaceAsset,
  ensureVisualAssetLibrary,
  readVisualAssetBuffer,
  searchVisualAssets,
  uploadCustomWorkspaceAsset
} from './visualAssetService.js';
import {
  applyVisualDesignPrompt,
  listThemes,
  recommendVisualDesignForWorkspace,
  saveCustomTheme
} from './visualIntelligenceEngine.js';
import { validateDesignConfig } from './visualValidation.js';
import { normalizeActions, normalizeFindings, stripMarkdown } from './insightEngine.js';
import { suggestGroupings } from './valueGrouping.js';
import {
  exportOfflineHtmlZipPackage,
  exportThemedOfflineHtml,
  exportVisualStyledExcel
} from './visualExportEngine.js';
import { analyzeWorkspaceRelationships } from './relationshipEngine.js';
import {
  analyzeColumnStandardization,
  applyColumnStandardization,
  listStandardizationDictionaries,
  saveStandardizationDictionary
} from './standardizationEngine.js';
import { reconcileFinancialMetrics } from './semanticEngine.js';
import {
  createSavedChatInsight,
  deleteSavedChatInsight,
  listSavedChatInsights,
  promoteChatInsightToDashboard,
  refreshChatInsight,
  removeChatInsightFromDashboard,
  updateSavedChatInsight
} from './chatInsightsService.js';
import {
  DASHBOARD_TEMPLATES,
  SEMANTIC_ICON_REGISTRY,
  type DashboardDesignConfig,
  type VisualAssetType,
  type VisualIndustryDomain,
  type VisualRole
} from '@wondertech/shared';
import {
  recordPrepStep,
  replayPrepSteps,
  generateDashboardPptxBuffer,
  computeKeyInfluencers,
  computeCohortRetention,
  evaluateAlertRule,
  startAlertScheduler,
  syncCloudSource
} from './enterpriseEngine.js';
import { store, newId, getUploadsDir } from './store.js';
import {
  encryptSecret,
  redactSecrets,
  SecretConfigError,
  SecretDecryptionError
} from './secrets.js';
import {
  signUserToken,
  verifyPassword,
  hashPassword,
  sanitizeUser,
  requireAuth,
  requireRole,
  canAccessWorkspace,
  isInsecureDefaultAdmin,
  getActiveRlsRulesForUser,
  createRateLimiter,
  rateLimitPreHandler,
  IS_PRODUCTION,
  VALID_ROLES,
  MIN_PASSWORD_LENGTH
} from './auth.js';
import {
  getAllTableSchemas,
  escapeSqlLiteral,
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
import { generateDatasetProblemStatement } from './problemStatementEngine.js';
import { assertPublicHttpUrl } from './netGuard.js';
import { listVault, forgetVaultEntry } from './sourceVault.js';
import { getSemanticModel, computeMetrics, metricSql } from './semanticEngine.js';
import {
  compileVisualQuery,
  compileVisualCountQuery,
  runDashboardFilteredSql,
  explainSpikeOrDrop,
  applyDataPrepTransform,
  runGuidedAutoClean,
  getPrepHistory,
  undoPrepStep,
  redoPrepStep,
  restorePrepHistoryStep,
  restoreTableOriginal,
  normalizePeriodChangeSql
} from './queryEngine.js';
import {
  runWorkspaceHealthAudit,
  previewPrepTransform,
  inspectFindingRows,
  exportPrepRecipeSql,
  generateAdvancedCleaningSuggestions,
  isQueryOnlySql,
  type WonderPrepOp
} from './dataPrepEngine.js';
import {
  analyzeWorkspaceEnrichments,
  previewEnrichmentSuggestion,
  applyEnrichmentSuggestion
} from './enrichmentEngine.js';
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
  certifiedFiguresForWorkspace,
  generateDashboardExecutiveBrief,
  aiSuggestGrouping,
  semanticSearchWorkspace,
  recordAIAudit
} from './aiAnalyst.js';
import {
  generateOfflineInteractiveHtml,
  generateDashboardExcelWorkbook,
  generateSingleQueryHtml,
  generateSingleQueryExcelWorkbook,
  exportWorkspaceProjectBundle,
  importWorkspaceProjectBundle,
  type SingleQueryExportInput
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

// CORS: CORS_ORIGINS="https://bi.example.com,https://admin.example.com". In production without it, only the
// same origin (the bundled web app) may call the API; in development any origin is allowed.
const corsOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
await app.register(cors, {
  origin: corsOrigins.length > 0 ? corsOrigins : !IS_PRODUCTION,
  credentials: true
});

// Security headers on every response
app.addHook('onSend', async (request, reply, payload) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (IS_PRODUCTION) reply.header('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  // Share / embed pages are meant to be framed by client sites; everything else is not.
  if (!request.url.startsWith('/share') && !request.url.startsWith('/embed') && !request.url.startsWith('/api/v1/public/')) {
    reply.header('X-Frame-Options', 'SAMEORIGIN');
  }
  return payload;
});

// Must be registered before any route: Fastify binds a route's error handler when the route is declared.
// DuckDB / validation errors are caused by the request (bad SQL, unknown table, wrong type): report them as 400
// with DuckDB's message so analysts can fix their query. Anything else is a server fault: log it with an id and,
// in production, never send internal details (stack traces, file paths) to the client.
const CLIENT_ERROR_RE =
  /^(Catalog|Binder|Parser|Conversion|Invalid Input|Invalid Error|Constraint|Out of Range|Not implemented|Dependency|Permission|Syntax) Error|^Only a single read-only|^Reading files|^Under row-level security|^SQL query is empty|^SQL has an unterminated|^Unsupported WonderPrep|^Custom SQL|^This transform compiles|^A source table is required|^At least one key column|^Select at least|^Nothing to (undo|redo)|^Requested history step|^Cannot restore|^Only local file paths|^Only data files|^Files inside|^This path is outside|^Zero-copy local file attach|^Glob patterns|^File not found|^Directory not found|^Workspace not found|^Invalid .wtbi|^No preserved original|^Query timed out|^Unknown metric|^Metric "|^Period column|^Breakdown column|^metricColumn or metricId|^No suitable categorical|^Table \S+ not found/;
app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, request, reply) => {
  let code = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
  if (err instanceof SecretConfigError || err instanceof SecretDecryptionError) {
    code = 503;
  } else if (code === 500 && CLIENT_ERROR_RE.test(err.message || '')) {
    code = 400;
  }
  const safeMsg = redactSecrets(err.message || 'Request failed');
  if (code >= 500) {
    const errorId = crypto.randomBytes(6).toString('hex');
    console.error(`[${errorId}] ${request.method} ${request.url} failed:`, safeMsg);
    if (err instanceof SecretConfigError || err instanceof SecretDecryptionError) {
      return reply.code(code).send({ error: safeMsg, errorId });
    }
    return reply.code(code).send({
      error: IS_PRODUCTION ? `Internal server error (reference ${errorId})` : safeMsg || 'Internal server error',
      errorId
    });
  }
  return reply.code(code).send({ error: safeMsg });
});

// POST/PUT without a JSON body arrive as undefined: normalise to {} so handlers never crash destructuring it.
app.addHook('preValidation', async (request) => {
  if ((request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH') && (request.body === undefined || request.body === null)) {
    request.body = {};
  }
});

class HttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}
const badRequest = (message: string) => new HttpError(400, message);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** Validate user-supplied dashboard filters: [{ column, values[], table? }] */
function parseFilters(raw: unknown): { column: string; values: string[]; table?: string }[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw badRequest('filters must be an array');
  return raw.map((f, i) => {
    const o = (f || {}) as { column?: unknown; values?: unknown; table?: unknown };
    if (!isNonEmptyString(o.column)) throw badRequest(`filters[${i}].column is required`);
    if (!Array.isArray(o.values)) throw badRequest(`filters[${i}].values must be an array`);
    return {
      column: o.column,
      values: o.values.slice(0, 5000).map((v) => String(v)),
      ...(isNonEmptyString(o.table) ? { table: o.table } : {})
    };
  });
}

// Rate limits (per process)
const loginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const registerLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
const shareUnlockLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const aiLimiter = createRateLimiter({ windowMs: 60 * 1000, max: Number(process.env.AI_RATE_LIMIT_PER_MINUTE || 30) });
const mcpLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 120 });
const aiRateLimit = rateLimitPreHandler(aiLimiter, (req) => `ai:${req.authUser?.id ?? req.ip}`);
const withAiLimit = (role?: ('admin' | 'editor' | 'viewer')[]) => ({
  preHandler: [role ? requireRole(role) : requireAuth, aiRateLimit]
});
const SELF_REGISTRATION_ENABLED =
  process.env.ALLOW_SELF_REGISTRATION !== undefined ? process.env.ALLOW_SELF_REGISTRATION === 'true' : !IS_PRODUCTION;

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
  uptimeSec: Math.round(process.uptime()),
  timestamp: new Date().toISOString()
}));

app.get('/api/v1/branding', async () => store.data.branding);

// ============================================================================
// Authentication & Users (RBAC — Mobile & Web JWT Ready)
// ============================================================================

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

app.post('/api/v1/auth/login', async (request, reply) => {
  const { email, password } = request.body as { email?: unknown; password?: unknown };
  if (!isNonEmptyString(email) || typeof password !== 'string' || !password) {
    return reply.code(400).send({ error: 'Email and password are required' });
  }
  const limiterKey = `${request.ip}|${email.trim().toLowerCase()}`;
  const retryAfter = loginLimiter.hit(limiterKey);
  if (retryAfter > 0) {
    reply.header('Retry-After', String(retryAfter));
    return reply.code(429).send({ error: `Too many sign-in attempts. Try again in ${retryAfter} seconds.` });
  }
  const user = store.data.users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return reply.code(401).send({ error: 'Invalid email or password' });
  }
  // Never allow login with the known default `admin123` credential in production.
  if (IS_PRODUCTION && isInsecureDefaultAdmin(user)) {
    return reply.code(403).send({
      error:
        'Default administrator password is disabled in production. Rotate it via POST /api/v1/auth/bootstrap using ADMIN_BOOTSTRAP_TOKEN.'
    });
  }
  loginLimiter.reset(limiterKey);
  const clean = sanitizeUser(user);
  return { token: signUserToken(clean), user: clean };
});

app.get('/api/v1/auth/bootstrap-status', async () => {
  const hasAdmin = store.data.users.some((u) => u.role === 'admin');
  const insecureDefault = store.data.users.some((u) => isInsecureDefaultAdmin(u));
  return {
    initialized: hasAdmin && !insecureDefault,
    requiresBootstrap: !hasAdmin || (IS_PRODUCTION && insecureDefault),
    insecureDefaultAdminDetected: insecureDefault
  };
});

/**
 * Single-use secure administrator bootstrap (and safe remediation of legacy `admin123` in production).
 * Requires `ADMIN_BOOTSTRAP_TOKEN` (>= 24 random characters) verified via constant-time comparison.
 */
app.post('/api/v1/auth/bootstrap', async (request, reply) => {
  const retryAfter = registerLimiter.hit(`bootstrap:${request.ip}`);
  if (retryAfter > 0) return reply.code(429).send({ error: `Too many bootstrap attempts. Try again in ${retryAfter} seconds.` });

  const configuredToken = (process.env.ADMIN_BOOTSTRAP_TOKEN || '').trim();
  if (!configuredToken || configuredToken.length < 24) {
    return reply.code(503).send({
      error: 'Administrator bootstrap is not configured. Set ADMIN_BOOTSTRAP_TOKEN (>= 24 random chars) in the server environment.'
    });
  }

  const { token, email, password, name } = (request.body || {}) as {
    token?: unknown;
    email?: unknown;
    password?: unknown;
    name?: unknown;
  };
  if (typeof token !== 'string' || !token) {
    return reply.code(401).send({ error: 'Bootstrap token is required.' });
  }
  const a = Buffer.from(token, 'utf-8');
  const b = Buffer.from(configuredToken, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return reply.code(401).send({ error: 'Invalid bootstrap token.' });
  }

  const insecureDefault = store.data.users.find((u) => isInsecureDefaultAdmin(u));
  const hasAnyAdmin = store.data.users.some((u) => u.role === 'admin');

  if ((store.data.bootstrapCompleted || hasAnyAdmin) && !insecureDefault) {
    return reply.code(403).send({ error: 'Administrator bootstrap has already been completed and cannot be reused.' });
  }

  if (typeof password !== 'string' || password.length < 12 || password === 'admin123') {
    return reply.code(400).send({ error: 'Bootstrap administrator password must be at least 12 characters and must not be "admin123".' });
  }

  if (insecureDefault) {
    // Safe in-place remediation: preserve existing admin ID & workspace ownership, rotate email/password.
    if (isNonEmptyString(email) && EMAIL_RE.test(email.trim())) {
      insecureDefault.email = email.trim();
    }
    if (isNonEmptyString(name)) {
      insecureDefault.name = name.trim().slice(0, 120);
    }
    insecureDefault.passwordHash = hashPassword(password);
    store.data.bootstrapCompleted = true;
    store.save();
    const clean = sanitizeUser(insecureDefault);
    return { token: signUserToken(clean), user: clean, remediated: true };
  }

  if (!isNonEmptyString(email) || !EMAIL_RE.test(email.trim()) || !isNonEmptyString(name)) {
    return reply.code(400).send({ error: 'Valid name, email, and strong password (>= 12 chars) are required.' });
  }

  const adminUser = {
    id: newId('usr'),
    email: email.trim(),
    name: name.trim().slice(0, 120),
    role: 'admin' as const,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString()
  };
  store.data.users.push(adminUser);
  store.data.bootstrapCompleted = true;
  store.save();
  const clean = sanitizeUser(adminUser);
  return { token: signUserToken(clean), user: clean, remediated: false };
});

app.post('/api/v1/auth/register', async (request, reply) => {
  if (IS_PRODUCTION && store.data.users.length === 0) {
    return reply.code(403).send({
      error: 'Initial administrator must be created via POST /api/v1/auth/bootstrap with ADMIN_BOOTSTRAP_TOKEN.'
    });
  }
  if (!SELF_REGISTRATION_ENABLED && store.data.users.length > 0) {
    return reply.code(403).send({ error: 'Self-registration is disabled. Ask an administrator for an account.' });
  }
  const retryAfter = registerLimiter.hit(request.ip);
  if (retryAfter > 0) return reply.code(429).send({ error: `Too many registrations. Try again in ${retryAfter} seconds.` });
  const { email, password, name } = request.body as { email?: unknown; password?: unknown; name?: unknown };
  if (!isNonEmptyString(email) || typeof password !== 'string' || !isNonEmptyString(name)) {
    return reply.code(400).send({ error: 'Name, email, and password are required' });
  }
  if (!EMAIL_RE.test(email.trim())) return reply.code(400).send({ error: 'Enter a valid email address' });
  if (password.length < MIN_PASSWORD_LENGTH) {
    return reply.code(400).send({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
  }
  if (store.data.users.some((u) => u.email.toLowerCase() === email.trim().toLowerCase())) {
    return reply.code(409).send({ error: 'Email already registered' });
  }
  const newUser = {
    id: newId('usr'),
    email: email.trim(),
    name: name.trim().slice(0, 120),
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
    email?: unknown;
    name?: unknown;
    password?: unknown;
    role?: unknown;
  };
  if (!isNonEmptyString(email) || typeof password !== 'string' || !isNonEmptyString(name)) {
    return reply.code(400).send({ error: 'Name, email, and password are required' });
  }
  if (!EMAIL_RE.test(email.trim())) return reply.code(400).send({ error: 'Enter a valid email address' });
  if (password.length < MIN_PASSWORD_LENGTH) {
    return reply.code(400).send({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
  }
  if (role !== undefined && !VALID_ROLES.includes(role as 'admin')) {
    return reply.code(400).send({ error: `Role must be one of: ${VALID_ROLES.join(', ')}` });
  }
  if (store.data.users.some((u) => u.email.toLowerCase() === email.trim().toLowerCase())) {
    return reply.code(409).send({ error: 'Email already registered' });
  }
  const created = {
    id: newId('usr'),
    email: email.trim(),
    name: name.trim().slice(0, 120),
    role: (role as 'admin' | 'editor' | 'viewer') || 'viewer',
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
  if (!store.data.users.some((u) => u.id === id)) return reply.code(404).send({ error: 'User not found' });
  store.data.users = store.data.users.filter((u) => u.id !== id);
  store.save();
  return { ok: true };
});

// ============================================================================
// White-Label Branding & AI Provider Settings
// ============================================================================

app.put('/api/v1/settings/branding', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const updates = request.body as Partial<BrandingSettings>;
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw badRequest('Branding settings must be an object');
  const allowedKeys = new Set(Object.keys(store.data.branding));
  const clean = Object.fromEntries(Object.entries(updates).filter(([k]) => allowedKeys.has(k))) as Partial<BrandingSettings>;
  store.data.branding = { ...store.data.branding, ...clean };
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
  const keep = (v: string | undefined, old: string | undefined) =>
    v !== undefined && v !== '__KEEP__' && v.trim() !== '' ? encryptSecret(v.trim()) : old;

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
        nextKeys[id] = encryptSecret(incoming.trim());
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
  const visible = store.data.workspaces.filter((ws) => canAccessWorkspace(request.authUser, ws.id));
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
  const user = request.authUser;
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
  store.data.prepSteps = store.data.prepSteps.filter((s) => s.workspaceId !== workspaceId);
  store.data.glossary = store.data.glossary.filter((g) => g.workspaceId !== workspaceId);
  store.data.shareLinks = store.data.shareLinks.filter((s) => s.workspaceId !== workspaceId);
  store.data.alertRules = store.data.alertRules.filter((r) => r.workspaceId !== workspaceId);
  store.data.rlsRules = store.data.rlsRules.filter((r) => r.workspaceId !== workspaceId);
  store.data.cloudSources = store.data.cloudSources.filter((c) => c.workspaceId !== workspaceId);
  store.data.externalConnections = store.data.externalConnections.filter((c) => c.workspaceId !== workspaceId);
  store.data.agentApiKeys = store.data.agentApiKeys.filter((k) => k.workspaceId !== workspaceId);
  if (store.data.prepHistory) delete store.data.prepHistory[workspaceId];
  delete store.data.nodePositions[workspaceId];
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
  const user = request.authUser;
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

app.post('/api/v1/workspaces/:workspaceId/senior-reports/generate', withAiLimit(['admin', 'editor']), async (request) => {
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
  // ORDER BY rowid: DuckDB scans in parallel, so LIMIT/OFFSET without an order can repeat or skip rows between
  // pages. rowid follows the table's stored order (which prep steps preserve). Views have no rowid: plain scan.
  const page = (ordered: boolean) =>
    runRawSql(workspaceId, `SELECT * FROM ${quoteIdent(table)}${ordered ? ' ORDER BY rowid' : ''} LIMIT ${lim} OFFSET ${off}`, { maxRows: lim });
  const [res, cntRes] = await Promise.all([
    page(true).catch(() => page(false)),
    runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${quoteIdent(table)}`, { maxRows: 1 })
  ]);
  return {
    ...res,
    totalSourceRows: Number(cntRes.rows[0]?.cnt ?? res.rowCount)
  };
});

/**
 * Distinct values of one column over the WHOLE table (not the visible page), with row counts, for the column
 * filter menu. Values are rendered with CAST(... AS VARCHAR), exactly the form filter_rows compares against, so a
 * filter built from this list always matches (dates/timestamps included). Search runs in DuckDB.
 */
app.get('/api/v1/workspaces/:workspaceId/tables/:table/columns/:column/values', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, table, column } = request.params as { workspaceId: string; table: string; column: string };
  const { search, limit } = request.query as { search?: string; limit?: string };
  const lim = Math.min(2000, Math.max(10, Number(limit || 500)));
  const schemas = await getAllTableSchemas(workspaceId);
  const schema = schemas.find((s) => s.name === table);
  if (!schema || !schema.columns.some((c) => c.name === column)) return reply.code(404).send({ error: 'Column not found.' });
  const t = quoteIdent(table);
  const c = quoteIdent(column);
  const term = String(search || '').trim().slice(0, 200);
  const where = term ? ` AND CAST(${c} AS VARCHAR) ILIKE ${escapeSqlLiteral(`%${term}%`)}` : '';
  const [vals, stats] = await Promise.all([
    runRawSql(workspaceId, `SELECT CAST(${c} AS VARCHAR) AS v, COUNT(*) AS n FROM ${t} WHERE ${c} IS NOT NULL${where} GROUP BY 1 ORDER BY n DESC, v ASC LIMIT ${lim + 1}`, { maxRows: lim + 1 }),
    runRawSql(workspaceId, `SELECT COUNT(*) AS total, COUNT(${c}) AS non_null, approx_count_distinct(${c}) AS approx_distinct FROM ${t}`, { maxRows: 1 })
  ]);
  const rows = vals.rows.slice(0, lim);
  const s0 = stats.rows[0] || {};
  const total = Number(s0.total ?? 0);
  return {
    table,
    column,
    search: term || undefined,
    values: rows.map((r) => ({ value: String(r.v), count: Number(r.n) })),
    /** More distinct values exist than were returned (the menu must not assume it saw every value). */
    truncated: vals.rows.length > lim,
    totalRows: total,
    nullCount: total - Number(s0.non_null ?? 0),
    approxDistinct: Number(s0.approx_distinct ?? rows.length)
  };
});

/** Suggested groupings for a column's values (domain rules, shared prefixes, optional validated AI grouping). */
app.get('/api/v1/workspaces/:workspaceId/tables/:table/columns/:column/group-suggestions', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, table, column } = request.params as { workspaceId: string; table: string; column: string };
  const { ai } = request.query as { ai?: string };
  const schema = (await getAllTableSchemas(workspaceId)).find((s) => s.name === table);
  if (!schema || !schema.columns.some((c) => c.name === column)) return reply.code(404).send({ error: 'Column not found.' });
  const res = await suggestGroupings(workspaceId, table, column);
  if (ai === '1') {
    const aiSug = await aiSuggestGrouping(column, res.values).catch(() => null);
    if (aiSug) res.suggestions.push(aiSug);
  }
  return res;
});

app.delete('/api/v1/workspaces/:workspaceId/tables/:table', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, table } = request.params as { workspaceId: string; table: string };
  await executeStatement(workspaceId, `DROP TABLE IF EXISTS ${quoteIdent(table)}`);
  forgetVaultEntry(workspaceId, table);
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

  const cleanupSaved = () => {
    for (const f of savedFiles) {
      try {
        fs.unlinkSync(f.tempPath);
      } catch {
        // ignore
      }
    }
  };
  try {
    for await (const part of parts) {
      if (part.type === 'field') {
        if (part.fieldname === 'mode' && (part.value === 'append' || part.value === 'separate')) {
          formMode = part.value;
        }
        if (part.fieldname === 'targetTable' && typeof part.value === 'string' && part.value.trim()) {
          formTargetTable = part.value.trim();
        }
      } else if (part.type === 'file') {
        const rawExt = path.extname(path.basename(part.filename || 'dataset.csv')).toLowerCase();
        const ext = /^\.[a-z0-9]{1,10}$/.test(rawExt) ? rawExt : '.csv';
        const tempPath = path.join(getUploadsDir(), `${newId('up')}${ext}`);
        // Register before streaming so a failed/aborted stream is still cleaned up
        savedFiles.push({ originalName: path.basename(part.filename || 'dataset.csv'), tempPath });
        // Stream to disk with backpressure (never buffers a multi-GB file in memory)
        await pipeline(part.file, fs.createWriteStream(tempPath));
        if (part.file.truncated) {
          cleanupSaved();
          return reply.code(413).send({ error: `${part.filename} exceeds the 50 GB per-file upload limit` });
        }
      }
    }
  } catch (err) {
    cleanupSaved();
    throw err;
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
  const requested = Number(rows);
  if (!Number.isFinite(requested)) throw badRequest('rows must be a number');
  const count = Math.floor(Math.min(200_000_000, Math.max(1000, requested)));
  const cleanName = sanitizeTableName(String(tableName || 'benchmark_sales'));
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

// Data Quality Audit & Power Query Prep (WonderPrep Engine)
app.get('/api/v1/workspaces/:workspaceId/cleaning-suggestions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return generateAdvancedCleaningSuggestions(workspaceId);
});

app.get('/api/v1/workspaces/:workspaceId/prep/audit', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { table } = (request.query as { table?: string }) || {};
  return runWorkspaceHealthAudit(workspaceId, table || undefined);
});

// Phase 2: Deep Table & Column Profiling (Explicit Exact vs Sampled, Histograms, Frequencies, PII, Date Gaps)
app.get('/api/v1/workspaces/:workspaceId/prep/profile', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const q = (request.query as { table?: string; mode?: 'auto' | 'exact' | 'sampled'; bins?: string; topN?: string }) || {};
  if (!isNonEmptyString(q.table)) throw badRequest('Query parameter "table" is required.');
  const mode = q.mode === 'exact' || q.mode === 'sampled' ? q.mode : 'auto';
  const histogramBins = q.bins ? Math.max(2, Math.min(30, Number(q.bins) || 12)) : 12;
  const topN = q.topN ? Math.max(3, Math.min(50, Number(q.topN) || 10)) : 10;
  return runTableDeepProfile(workspaceId, q.table.trim(), { mode, histogramBins, topN });
});

// Phase 2: User-Defined Data Validation Rules Framework
app.get('/api/v1/workspaces/:workspaceId/prep/validation-rules', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { table } = (request.query as { table?: string }) || {};
  return { rules: listValidationRules(workspaceId, table || undefined) };
});

app.post('/api/v1/workspaces/:workspaceId/prep/validation-rules', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as CreateValidationRuleInput;
  try {
    const rule = createValidationRule(workspaceId, body);
    return { rule };
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.put('/api/v1/workspaces/:workspaceId/prep/validation-rules/:ruleId', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, ruleId } = request.params as { workspaceId: string; ruleId: string };
  const body = (request.body || {}) as Partial<CreateValidationRuleInput>;
  const rule = updateValidationRule(workspaceId, ruleId, body);
  if (!rule) return reply.code(404).send({ error: 'Validation rule not found.' });
  return { rule };
});

app.delete('/api/v1/workspaces/:workspaceId/prep/validation-rules/:ruleId', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, ruleId } = request.params as { workspaceId: string; ruleId: string };
  const deleted = deleteValidationRule(workspaceId, ruleId);
  if (!deleted) return reply.code(404).send({ error: 'Validation rule not found.' });
  return { ok: true };
});

app.post('/api/v1/workspaces/:workspaceId/prep/validation-rules/run', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { tableName?: string; ruleIds?: string[]; sampleLimit?: number };
  return runValidationSuite(workspaceId, {
    tableName: body.tableName || undefined,
    ruleIds: Array.isArray(body.ruleIds) ? body.ruleIds : undefined,
    sampleLimit: typeof body.sampleLimit === 'number' ? Math.min(100, Math.max(0, body.sampleLimit)) : 25
  });
});

app.get('/api/v1/workspaces/:workspaceId/prep/validation-runs', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { limit } = (request.query as { limit?: string }) || {};
  return { runs: listValidationRuns(workspaceId, limit ? Math.min(50, Math.max(1, Number(limit) || 20)) : 20) };
});

// ============================================================================
// Phase 3A: Safe AST Expression Engine Endpoints
// ============================================================================

app.post('/api/v1/workspaces/:workspaceId/prep/expressions/validate', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { tableName?: string; expression?: string; columns?: { name: string; type: string }[] };
  if (!isNonEmptyString(body.expression)) throw badRequest('expression is required.');
  let cols = body.columns;
  if (!cols && isNonEmptyString(body.tableName)) {
    const desc = await runRawSql(workspaceId, `DESCRIBE ${quoteIdent(body.tableName.trim())}`, { maxRows: 1000 });
    cols = desc.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }));
  }
  return validateAndCompileExpression(body.expression, buildSchemaColumnMap(cols || []));
});

app.post('/api/v1/workspaces/:workspaceId/prep/expressions/preview', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { tableName?: string; outputColumnName?: string; expression?: string; sampleLimit?: number };
  if (!isNonEmptyString(body.tableName) || !isNonEmptyString(body.expression)) {
    throw badRequest('tableName and expression are required.');
  }
  return previewExpressionOnTable(
    workspaceId,
    body.tableName.trim(),
    (body.outputColumnName || 'calculated_col').trim(),
    body.expression,
    { sampleLimit: body.sampleLimit }
  );
});

app.post('/api/v1/workspaces/:workspaceId/prep/expressions/dependencies', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { tableName?: string; definitions?: CalculatedColumnDef[] };
  if (!isNonEmptyString(body.tableName) || !Array.isArray(body.definitions)) {
    throw badRequest('tableName and definitions array are required.');
  }
  const desc = await runRawSql(workspaceId, `DESCRIBE ${quoteIdent(body.tableName.trim())}`, { maxRows: 1000 });
  const baseCols = desc.rows.map((r) => ({ name: String(r.column_name), type: String(r.column_type) }));
  return analyzeCalculatedColumnDependencies(body.definitions, baseCols);
});

// ============================================================================
// Phase 3B: Join Intelligence Endpoints
// ============================================================================

app.post('/api/v1/workspaces/:workspaceId/prep/joins/analyze', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Parameters<typeof analyzeJoin>[1];
  try {
    return await analyzeJoin(workspaceId, body);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.post('/api/v1/workspaces/:workspaceId/prep/joins/execute', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Parameters<typeof executeIntelligentJoin>[1];
  try {
    return await executeIntelligentJoin(workspaceId, body);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

// ============================================================================
// Phase 3C/D/E: Executable Visual DAG Pipeline, Versioning & Lineage Endpoints
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/prep/pipelines/node-registry', { preHandler: requireAuth }, async () => {
  return { nodes: getNodeRegistryMetadata() };
});

app.get('/api/v1/workspaces/:workspaceId/prep/pipelines', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { includeArchived } = (request.query as { includeArchived?: string }) || {};
  return { pipelines: listPipelines(workspaceId, includeArchived === 'true') };
});

app.post('/api/v1/workspaces/:workspaceId/prep/pipelines', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Parameters<typeof createPipeline>[1];
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  try {
    const pipeline = await createPipeline(workspaceId, { ...body, user });
    const validation = validatePipelineGraph(pipeline.nodes, pipeline.edges);
    return { pipeline, validation };
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.post('/api/v1/workspaces/:workspaceId/prep/pipelines/from-autopilot', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { tableName?: string; outputTable?: string };
  if (!isNonEmptyString(body.tableName)) throw badRequest('tableName is required.');
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  return generateAutopilotPipeline(workspaceId, body.tableName.trim(), { outputTable: body.outputTable, user });
});

app.get('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  const pipeline = getPipeline(workspaceId, pipelineId);
  if (!pipeline) return reply.code(404).send({ error: 'Pipeline not found.' });
  const validation = validatePipelineGraph(pipeline.nodes, pipeline.edges);
  return { pipeline, validation };
});

app.put('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  const body = (request.body || {}) as Parameters<typeof updatePipeline>[2];
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  const pipeline = await updatePipeline(workspaceId, pipelineId, { ...body, user });
  if (!pipeline) return reply.code(404).send({ error: 'Pipeline not found.' });
  const validation = validatePipelineGraph(pipeline.nodes, pipeline.edges);
  return { pipeline, validation };
});

app.delete('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  const ok = archivePipeline(workspaceId, pipelineId);
  if (!ok) return reply.code(404).send({ error: 'Pipeline not found.' });
  return { ok: true };
});

app.post('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/validate', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  const pipeline = getPipeline(workspaceId, pipelineId);
  if (!pipeline) return reply.code(404).send({ error: 'Pipeline not found.' });
  return validatePipelineGraph(pipeline.nodes, pipeline.edges);
});

app.get('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/staleness', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  if (!getPipeline(workspaceId, pipelineId)) return reply.code(404).send({ error: 'Pipeline not found.' });
  return checkPipelineStaleness(workspaceId, pipelineId);
});

app.post('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/preview-node', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  const body = (request.body || {}) as { nodeId?: string; sampleLimit?: number };
  if (!isNonEmptyString(body.nodeId)) throw badRequest('nodeId is required.');
  try {
    return await previewPipelineNode(workspaceId, pipelineId, body.nodeId.trim(), body.sampleLimit ?? 25);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.post('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/run', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  const body = (request.body || {}) as { allowStale?: boolean };
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  try {
    return await executePipeline(workspaceId, pipelineId, { triggeredBy: user, allowStale: Boolean(body.allowStale) });
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.post('/api/v1/workspaces/:workspaceId/prep/pipelines/runs/:runId/cancel', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, runId } = request.params as { workspaceId: string; runId: string };
  return { ok: cancelPipelineRun(workspaceId, runId) };
});

app.get('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/runs', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  return { runs: listPipelineRuns(workspaceId, pipelineId, 25) };
});

app.get('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/versions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  return { versions: listPipelineVersions(workspaceId, pipelineId) };
});

app.post('/api/v1/workspaces/:workspaceId/prep/pipelines/:pipelineId/revert', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, pipelineId } = request.params as { workspaceId: string; pipelineId: string };
  const body = (request.body || {}) as { version?: number };
  if (typeof body.version !== 'number') throw badRequest('Numeric version is required.');
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  const pipeline = await revertPipelineToVersion(workspaceId, pipelineId, body.version, user);
  if (!pipeline) return reply.code(404).send({ error: 'Pipeline or target version not found.' });
  return { pipeline };
});

app.get('/api/v1/workspaces/:workspaceId/prep/lineage', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { table } = (request.query as { table?: string }) || {};
  return { lineage: listDatasetLineage(workspaceId, table || undefined) };
});

// ============================================================================
// Phase 4: Governed Autopilot, Editable Plans, Policies, Approvals & Verification
// ============================================================================

app.post('/api/v1/workspaces/:workspaceId/autopilot/analyze', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Parameters<typeof analyzeAndCreateAutopilotPlan>[1];
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  const plan = await analyzeAndCreateAutopilotPlan(workspaceId, { ...body, user });
  return { plan };
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/plans', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return { plans: listAutopilotPlans(workspaceId) };
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  const plan = getAutopilotPlan(workspaceId, planId);
  if (!plan) return reply.code(404).send({ error: 'Autopilot plan not found.' });
  return { plan, validation: validateAutopilotPlanSteps(plan.steps) };
});

app.put('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  const body = (request.body || {}) as Parameters<typeof updateAutopilotPlan>[2];
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  try {
    return await updateAutopilotPlan(workspaceId, planId, { ...body, user });
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId/versions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  return { versions: listAutopilotPlanVersions(workspaceId, planId) };
});

app.post('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId/validate', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  const plan = getAutopilotPlan(workspaceId, planId);
  if (!plan) return reply.code(404).send({ error: 'Autopilot plan not found.' });
  return validateAutopilotPlanSteps(plan.steps);
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId/staleness', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  if (!getAutopilotPlan(workspaceId, planId)) return reply.code(404).send({ error: 'Autopilot plan not found.' });
  return checkAutopilotPlanStaleness(workspaceId, planId);
});

app.post('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId/approve', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  const body = (request.body || {}) as { comment?: string };
  const user = (request as unknown as { user?: { email?: string } }).user?.email || 'editor';
  try {
    return approveAutopilotPlan(workspaceId, planId, user, body.comment);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.post('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId/reject', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  const body = (request.body || {}) as { reason?: string };
  const user = (request as unknown as { user?: { email?: string } }).user?.email || 'editor';
  try {
    return rejectAutopilotPlan(workspaceId, planId, user, body.reason);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.post('/api/v1/workspaces/:workspaceId/autopilot/plans/:planId/execute', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, planId } = request.params as { workspaceId: string; planId: string };
  const body = (request.body || {}) as { idempotencyKey?: string };
  const user = (request as unknown as { user?: { email?: string } }).user?.email;
  try {
    return await executeAutopilotPlan(workspaceId, planId, { triggeredBy: user, idempotencyKey: body.idempotencyKey });
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/executions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { planId } = (request.query as { planId?: string }) || {};
  return { executions: listAutopilotExecutions(workspaceId, planId || undefined) };
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/executions/:executionId', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, executionId } = request.params as { workspaceId: string; executionId: string };
  const execution = getAutopilotExecution(workspaceId, executionId);
  if (!execution) return reply.code(404).send({ error: 'Autopilot execution not found.' });
  return { execution };
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/executions/:executionId/verification', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, executionId } = request.params as { workspaceId: string; executionId: string };
  const execution = getAutopilotExecution(workspaceId, executionId);
  if (!execution) return reply.code(404).send({ error: 'Autopilot execution not found.' });
  return { verificationReport: execution.verificationReport || null };
});

app.post('/api/v1/workspaces/:workspaceId/autopilot/executions/:executionId/cancel', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, executionId } = request.params as { workspaceId: string; executionId: string };
  return { ok: cancelAutopilotExecution(workspaceId, executionId) };
});

app.get('/api/v1/workspaces/:workspaceId/autopilot/policies', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return { policies: listPolicies(workspaceId) };
});

app.post('/api/v1/workspaces/:workspaceId/autopilot/policies', { preHandler: requireRole(['admin']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Parameters<typeof createPolicy>[1];
  const actor = (request as unknown as { user?: { email?: string } }).user?.email || 'admin';
  try {
    return { policy: createPolicy(workspaceId, body, actor) };
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.put('/api/v1/workspaces/:workspaceId/autopilot/policies/:policyId', { preHandler: requireRole(['admin']) }, async (request, reply) => {
  const { workspaceId, policyId } = request.params as { workspaceId: string; policyId: string };
  const body = (request.body || {}) as Parameters<typeof updatePolicy>[2];
  const actor = (request as unknown as { user?: { email?: string } }).user?.email || 'admin';
  const policy = updatePolicy(workspaceId, policyId, body, actor);
  if (!policy) return reply.code(404).send({ error: 'Autopilot policy not found.' });
  return { policy };
});

// ============================================================================
// Visual Intelligence, Centralized Asset Library, Themes & Unified Exports
// ============================================================================

ensureVisualAssetLibrary();

app.get('/api/v1/workspaces/:workspaceId/visual/assets', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const q = (request.query as { category?: VisualIndustryDomain; type?: VisualAssetType; role?: VisualRole; query?: string }) || {};
  return {
    assets: searchVisualAssets({
      workspaceId,
      category: q.category || undefined,
      type: q.type || undefined,
      role: q.role || undefined,
      query: q.query || undefined
    })
  };
});

app.get('/api/v1/workspaces/:workspaceId/visual/assets/:assetId/file', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, assetId } = request.params as { workspaceId: string; assetId: string };
  const loaded = readVisualAssetBuffer(assetId, workspaceId);
  if (!loaded) return reply.code(404).send({ error: 'Visual asset not found.' });
  reply.header('Content-Type', loaded.asset.mimeType);
  reply.header('Cache-Control', 'private, max-age=3600');
  return reply.send(loaded.buffer);
});

app.post('/api/v1/workspaces/:workspaceId/visual/assets/upload', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as {
    name?: string;
    filename?: string;
    dataBase64?: string;
    category?: VisualIndustryDomain;
    visualRoles?: VisualRole[];
    altText?: string;
    tags?: string[];
  };
  if (!isNonEmptyString(body.dataBase64)) throw badRequest('dataBase64 is required.');
  const rawB64 = body.dataBase64.replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(rawB64, 'base64');
  try {
    const asset = uploadCustomWorkspaceAsset(workspaceId, {
      name: body.name || body.filename || 'Custom Asset',
      originalFilename: body.filename || 'upload.png',
      buffer,
      category: body.category,
      visualRoles: body.visualRoles,
      altText: body.altText,
      tags: body.tags
    });
    return { asset };
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.delete('/api/v1/workspaces/:workspaceId/visual/assets/:assetId', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, assetId } = request.params as { workspaceId: string; assetId: string };
  const ok = deleteCustomWorkspaceAsset(workspaceId, assetId);
  if (!ok) return reply.code(404).send({ error: 'Custom workspace asset not found (built-in platform assets cannot be deleted).' });
  return { ok: true };
});

app.get('/api/v1/workspaces/:workspaceId/visual/themes', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return {
    themes: listThemes(workspaceId),
    templates: DASHBOARD_TEMPLATES,
    icons: SEMANTIC_ICON_REGISTRY.map(({ id, label, lucideName, category }) => ({ id, label, lucideName, category }))
  };
});

app.post('/api/v1/workspaces/:workspaceId/visual/themes', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Parameters<typeof saveCustomTheme>[1];
  try {
    return { theme: saveCustomTheme(workspaceId, body) };
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
});

app.post('/api/v1/workspaces/:workspaceId/visual/recommend', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { objective?: string; tableNames?: string[]; preferredMode?: 'light' | 'dark' };
  return recommendVisualDesignForWorkspace(workspaceId, body);
});

app.post('/api/v1/workspaces/:workspaceId/visual/apply-prompt', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { currentConfig?: DashboardDesignConfig; instruction?: string };
  if (!body.currentConfig || !isNonEmptyString(body.instruction)) {
    throw badRequest('currentConfig and instruction are required.');
  }
  return applyVisualDesignPrompt(workspaceId, body.currentConfig, body.instruction);
});

// Regenerate the structured decision brief from live visuals + certified metrics, or pin a Quick Summary to it.
app.post('/api/v1/dashboards/:dashboardId/executive-brief', withAiLimit(['admin', 'editor']), async (request, reply) => {
  const { dashboardId } = request.params as { dashboardId: string };
  const dash = store.data.dashboards.find((d) => d.id === dashboardId);
  if (!dash) return reply.code(404).send({ error: 'Dashboard not found.' });
  const body = (request.body || {}) as { pin?: Partial<AISummaryResponse> };
  if (body.pin && typeof body.pin === 'object') {
    const p = body.pin;
    const findings = normalizeFindings(p.findings);
    const actions = normalizeActions(p.actions);
    if (findings.length === 0 && actions.length === 0) throw badRequest('Nothing to pin: the summary has no findings or actions.');
    const now = new Date().toISOString();
    dash.executiveBrief = {
      headline: stripMarkdown(p.headline).slice(0, 220) || dash.name,
      verdict: stripMarkdown(p.verdict).slice(0, 700),
      findings,
      actions,
      kpis: (Array.isArray(p.kpis) ? p.kpis : []).slice(0, 10).map((k) => ({ label: stripMarkdown(k?.label).slice(0, 60), value: stripMarkdown(k?.value).slice(0, 40), kind: k?.kind })),
      providerUsed: stripMarkdown(p.providerUsed).slice(0, 80) || 'Pinned summary',
      verified: p.verified === true,
      generatedAt: now,
      source: 'pinned',
      scopeNote: p.scopeNote ? stripMarkdown(p.scopeNote).slice(0, 200) : undefined
    };
    dash.updatedAt = now;
    store.save();
    return { executiveBrief: dash.executiveBrief };
  }
  return { executiveBrief: await generateDashboardExecutiveBrief(dashboardId, request.authUser?.email) };
});

app.put('/api/v1/dashboards/:dashboardId/design', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { dashboardId } = request.params as { dashboardId: string };
  const dash = store.data.dashboards.find((d) => d.id === dashboardId);
  if (!dash) return reply.code(404).send({ error: 'Dashboard not found.' });
  const body = (request.body || {}) as { designConfig?: DashboardDesignConfig };
  if (!body.designConfig) throw badRequest('designConfig is required.');

  const nextVersion = (dash.designConfig?.version ?? 0) + 1;
  const now = new Date().toISOString();
  // Design configs feed exported HTML/CSS: reject anything that is not a plain color, id, number or known option.
  const saved: DashboardDesignConfig = { ...validateDesignConfig(body.designConfig), version: nextVersion, updatedAt: now };
  if (!Array.isArray(dash.designHistory)) dash.designHistory = [];
  if (dash.designConfig) {
    dash.designHistory.unshift({
      version: dash.designConfig.version ?? 1,
      savedAt: dash.designConfig.updatedAt || now,
      config: structuredClone(dash.designConfig)
    });
    dash.designHistory = dash.designHistory.slice(0, 20);
  }
  dash.designConfig = saved;
  dash.updatedAt = now;
  store.save();
  return { dashboard: dash };
});

app.post('/api/v1/dashboards/:dashboardId/design/restore', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { dashboardId } = request.params as { dashboardId: string };
  const dash = store.data.dashboards.find((d) => d.id === dashboardId);
  if (!dash) return reply.code(404).send({ error: 'Dashboard not found.' });
  const body = (request.body || {}) as { version?: number };
  const found = (dash.designHistory || []).find((h) => h.version === body.version);
  if (!found) return reply.code(404).send({ error: 'Design version not found.' });
  dash.designConfig = { ...structuredClone(found.config), version: (dash.designConfig?.version ?? 1) + 1, updatedAt: new Date().toISOString() };
  dash.updatedAt = new Date().toISOString();
  store.save();
  return { dashboard: dash };
});

app.get('/api/v1/dashboards/:dashboardId/export/themed-html', { preHandler: requireAuth }, async (request, reply) => {
  const { dashboardId } = request.params as { dashboardId: string };
  const q = (request.query as { printMode?: string; orientation?: 'portrait' | 'landscape' }) || {};
  const res = await exportThemedOfflineHtml(dashboardId, {
    printMode: q.printMode === 'true',
    orientation: q.orientation === 'portrait' ? 'portrait' : 'landscape'
  });
  reply.header('Content-Type', 'text/html; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${res.filename}"`);
  return reply.send(res.html);
});

app.get('/api/v1/dashboards/:dashboardId/export/offline-zip', { preHandler: requireAuth }, async (request, reply) => {
  const { dashboardId } = request.params as { dashboardId: string };
  const res = await exportOfflineHtmlZipPackage(dashboardId);
  reply.header('Content-Type', 'application/zip');
  reply.header('Content-Disposition', `attachment; filename="${res.filename}"`);
  return reply.send(res.buffer);
});

app.get('/api/v1/dashboards/:dashboardId/export/styled-excel', { preHandler: requireAuth }, async (request, reply) => {
  const { dashboardId } = request.params as { dashboardId: string };
  const res = await exportVisualStyledExcel(dashboardId);
  reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  reply.header('Content-Disposition', `attachment; filename="${res.filename}"`);
  return reply.send(res.buffer);
});

// Preview builds a staging copy (writes to the _wt_preview schema), so it needs edit rights.
app.post('/api/v1/workspaces/:workspaceId/prep/preview', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as WonderPrepOp & { _label?: string };
  if (!isNonEmptyString((body as { type?: unknown }).type)) throw badRequest('A transform "type" is required.');
  return previewPrepTransform(workspaceId, body, body._label);
});

app.post('/api/v1/workspaces/:workspaceId/prep/inspect-finding', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as {
    tableName: string;
    columnName?: string;
    detector: string;
    recommendedOp?: Record<string, unknown>;
    limit?: number;
  };
  if (!isNonEmptyString(body.tableName) || !isNonEmptyString(body.detector)) throw badRequest('tableName and detector are required.');
  return inspectFindingRows(workspaceId, body);
});

app.post('/api/v1/workspaces/:workspaceId/prep/auto-clean', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as {
    tableName?: string;
    mode?: 'safe_only' | 'selected' | 'all';
    findingIds?: string[];
    quarantine?: boolean;
  };
  const result = await runGuidedAutoClean(workspaceId, body);
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return result;
});

app.get('/api/v1/workspaces/:workspaceId/prep/export-sql', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return exportPrepRecipeSql(workspaceId);
});

// Power BI Smart Enrichment & Modeling Engine (Date Tables, Calculated Columns, Measures, Star Schema & Reshaping)
app.get('/api/v1/workspaces/:workspaceId/prep/enrichments', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return analyzeWorkspaceEnrichments(workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/prep/enrichments/preview', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const suggestion = request.body as Parameters<typeof previewEnrichmentSuggestion>[1];
  return previewEnrichmentSuggestion(workspaceId, suggestion);
});

app.post('/api/v1/workspaces/:workspaceId/prep/enrichments/apply', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as
    | { suggestion?: Parameters<typeof applyEnrichmentSuggestion>[1]; suggestions?: Parameters<typeof applyEnrichmentSuggestion>[1][] }
    | Parameters<typeof applyEnrichmentSuggestion>[1];
  const list =
    'suggestions' in body && Array.isArray(body.suggestions)
      ? body.suggestions
      : 'suggestion' in body && body.suggestion
        ? [body.suggestion]
        : [body as Parameters<typeof applyEnrichmentSuggestion>[1]];
  const results = [];
  for (const item of list) {
    results.push(await applyEnrichmentSuggestion(workspaceId, item));
  }
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return list.length === 1 ? results[0] : { ok: true, appliedCount: results.length, results };
});

app.post('/api/v1/workspaces/:workspaceId/prep', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Parameters<typeof applyDataPrepTransform>[1] & { _label?: string; _skipRecord?: boolean };
  if (!isNonEmptyString((body as { type?: unknown }).type)) throw badRequest('A transform "type" is required.');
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

// Save a query as a table: the result of a SELECT (e.g. stacking monthly sheets) becomes a real workspace table
// that dashboards, slicers, Autopilot and AI chat can use. Runs as a recorded custom_sql step, so it is
// snapshotted (undo / restore) and replayed with the rest of the prep recipe.
app.post('/api/v1/workspaces/:workspaceId/tables/from-query', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { sql?: string; tableName?: string; replace?: boolean };
  const sql = String(body.sql || '').trim().replace(/;+\s*$/, '');
  if (!sql) throw badRequest('Write a SELECT query first.');
  if (!isQueryOnlySql(sql)) throw badRequest('Only a single SELECT / WITH query can be saved as a table.');
  const tableName = sanitizeTableName(String(body.tableName || '').trim());
  if (!tableName) throw badRequest('Give the new table a name.');
  if (/^(dim_date|_wt_|s_\d)/i.test(tableName)) throw badRequest(`"${tableName}" is reserved. Pick another name.`);
  const existing = await listTables(workspaceId);
  const exists = existing.some((t) => t.toLowerCase() === tableName.toLowerCase());
  if (exists && !body.replace) {
    return reply.code(409).send({ error: `A table named "${tableName}" already exists.`, exists: true, tableName });
  }
  // A query that reads the table it replaces would read its own half-written output.
  if (exists && new RegExp(`(^|[^A-Za-z0-9_])"?${tableName}"?([^A-Za-z0-9_]|$)`, 'i').test(sql)) {
    throw badRequest(`The query reads "${tableName}" itself, so it cannot replace it. Save it under a new name.`);
  }
  const label = `${exists ? 'Replace' : 'Create'} table "${tableName}" from SQL query`;
  const op = { type: 'custom_sql', sql, outputTable: tableName } as unknown as Parameters<typeof applyDataPrepTransform>[1];
  await applyDataPrepTransform(workspaceId, op, label);
  recordPrepStep(workspaceId, label, op as unknown as Record<string, unknown>, 'ok');
  // Link the new table to the calendar (date -> dim_date.date_key) and to dimensions by key, like an upload.
  const profile = await profileTable(workspaceId, tableName);
  const linked: string[] = [];
  if (existing.includes('dim_date')) {
    const dateCol = profile.columns.find((c) => /^DATE$/i.test(c.type) && /date|day/i.test(c.name)) || profile.columns.find((c) => /^DATE$/i.test(c.type));
    const already = store.data.relationships.some((r) => r.workspaceId === workspaceId && r.fromTable === tableName && r.toTable === 'dim_date');
    if (dateCol && !already) {
      const [checked] = await validateRelationships(workspaceId, [
        { id: newId('rel'), workspaceId, fromTable: tableName, fromColumn: dateCol.name, toTable: 'dim_date', toColumn: 'date_key', cardinality: 'many-to-one', joinType: 'LEFT', isAutoDetected: true, active: true }
      ]);
      if (checked && checked.valid !== false) {
        store.data.relationships.push(checked);
        linked.push(`${tableName}.${dateCol.name} -> dim_date.date_key`);
      }
    }
  }
  for (const rel of await autoDetectRelationships(workspaceId).catch(() => [])) {
    if (rel.fromTable !== tableName && rel.toTable !== tableName) continue;
    const dup = store.data.relationships.some(
      (e) => e.workspaceId === workspaceId && ((e.fromTable === rel.fromTable && e.fromColumn === rel.fromColumn && e.toTable === rel.toTable && e.toColumn === rel.toColumn) || (e.fromTable === rel.toTable && e.fromColumn === rel.toColumn && e.toTable === rel.fromTable && e.toColumn === rel.fromColumn))
    );
    if (!dup) {
      store.data.relationships.push({ ...rel, workspaceId });
      linked.push(`${rel.fromTable}.${rel.fromColumn} -> ${rel.toTable}.${rel.toColumn}`);
    }
  }
  store.save();
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return { tableName, replaced: exists, rowCount: profile.rowCount, columns: profile.columns.map((c) => ({ name: c.name, type: c.type })), relationships: linked };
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
  const idx = Number(index ?? 0);
  if (!Number.isInteger(idx) || idx < 0) throw badRequest('index must be a non-negative integer');
  const res = await restorePrepHistoryStep(workspaceId, idx);
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return res;
});

// Source vault: untouched originals of every prepared table (any size), restorable after any number of steps
app.get('/api/v1/workspaces/:workspaceId/prep/originals', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return Object.entries(listVault(workspaceId)).map(([table, e]) => ({
    table,
    kind: e.kind,
    rowCount: e.rowCount,
    columns: e.columns,
    bytes: e.bytes,
    preservedAt: e.preservedAt,
    origin: e.origin
  }));
});

app.post('/api/v1/workspaces/:workspaceId/prep/restore-original', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { table } = (request.body || {}) as { table?: unknown };
  if (!isNonEmptyString(table)) throw badRequest('table is required');
  const res = await restoreTableOriginal(workspaceId, table);
  await revalidateWorkspaceRelationships(workspaceId).catch(() => undefined);
  return res;
});

// Dynamic Dataset-Aware AI Power Query Suggestions & Natural-Language AI Transform
app.get('/api/v1/workspaces/:workspaceId/prep/ai-suggestions', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return getDynamicPowerQuerySuggestions(workspaceId);
});

app.post('/api/v1/workspaces/:workspaceId/prep/ai-transform', withAiLimit(['admin', 'editor']), async (request, reply) => {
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
    .map((c) => ({ ...c, password: '', hasPassword: Boolean(c.password) }));
});

app.post('/api/v1/workspaces/:workspaceId/connections/test', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<ExternalConnection, 'id' | 'workspaceId' | 'createdAt'>;
  return testExternalConnection({ ...body, id: 'test', workspaceId, createdAt: '' });
});

app.post('/api/v1/workspaces/:workspaceId/connections', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<ExternalConnection, 'id' | 'workspaceId' | 'createdAt'> & { importTables?: string[] };
  if (!isNonEmptyString(body.name) || !isNonEmptyString(body.type)) throw badRequest('Connection name and type are required.');
  if (!['postgres', 'mysql', 'sqlite'].includes(String(body.type))) throw badRequest('Connection type must be postgres, mysql or sqlite.');
  const encryptedPassword = body.password && body.password.trim() ? encryptSecret(body.password.trim()) : undefined;
  const conn: ExternalConnection = {
    id: newId('conn'),
    workspaceId,
    name: body.name,
    type: body.type,
    host: body.host,
    port: body.port,
    database: body.database,
    username: body.username,
    password: encryptedPassword,
    ssl: body.ssl,
    createdAt: new Date().toISOString()
  };
  store.data.externalConnections.push(conn);
  store.save();

  let importedTables: Awaited<ReturnType<typeof importExternalTablesToDuckDB>> = [];
  if (body.importTables && body.importTables.length > 0) {
    importedTables = await importExternalTablesToDuckDB(workspaceId, conn, body.importTables);
  }
  return { connection: { ...conn, password: '', hasPassword: Boolean(conn.password) }, importedTables };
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
  const body = (request.body || {}) as { autoAcceptStrong?: boolean };
  const autoAcceptStrong = body.autoAcceptStrong !== false;
  const intelligence = await analyzeWorkspaceRelationships(workspaceId);
  const existing = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
  const samePair = (a: TableRelationship, b: TableRelationship) =>
    (a.fromTable === b.fromTable && a.fromColumn === b.fromColumn && a.toTable === b.toTable && a.toColumn === b.toColumn) ||
    (a.fromTable === b.toTable && a.fromColumn === b.toColumn && a.toTable === b.fromTable && a.toColumn === b.fromColumn);

  let added = 0;
  let updated = 0;
  const unreviewedCandidates: TableRelationship[] = [];

  for (const d of intelligence.relationships) {
    const match = existing.find((e) => samePair(e, d));
    if (match) {
      match.cardinality = d.cardinality;
      match.valid = d.valid;
      match.warning = d.warning;
      match.confidence = d.confidence;
      match.tier = d.tier;
      match.strategies = d.strategies;
      match.evidence = d.evidence;
      match.bridgeTable = d.bridgeTable;
      match.compositeKeys = d.compositeKeys;
      if (d.cardinality === 'many-to-many') match.active = false;
      updated++;
    } else if (autoAcceptStrong && d.tier === 'strong' && d.valid && d.cardinality !== 'many-to-many') {
      store.data.relationships.push({ ...d, status: 'accepted', active: true });
      added++;
    } else {
      unreviewedCandidates.push(d);
    }
  }
  store.save();
  return {
    added,
    updated,
    removedInvalid: 0,
    summary: intelligence.summary,
    tiers: intelligence.tiers,
    candidates: unreviewedCandidates,
    bridgeTables: intelligence.summary.bridgeTables,
    relationships: store.data.relationships.filter((r) => r.workspaceId === workspaceId)
  };
});

// ============================================================================
// Major Correction Milestone Routes:
// 1. Relationship Intelligence   2. Semantic Standardization
// 3. Financial Reconciliation    4. Persisted Chat-to-Dashboard Insights
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/relationships/intelligence', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const intelligence = await analyzeWorkspaceRelationships(workspaceId);
  const existing = store.data.relationships.filter((r) => r.workspaceId === workspaceId);
  const samePair = (a: TableRelationship, b: TableRelationship) =>
    (a.fromTable === b.fromTable && a.fromColumn === b.fromColumn && a.toTable === b.toTable && a.toColumn === b.toColumn) ||
    (a.fromTable === b.toTable && a.fromColumn === b.toColumn && a.toTable === b.fromTable && a.toColumn === b.fromColumn);
  const candidates = intelligence.relationships.filter((d) => !existing.some((e) => samePair(e, d)));
  return {
    ...intelligence,
    candidates,
    acceptedRelationships: existing
  };
});

app.post('/api/v1/workspaces/:workspaceId/relationships/accept', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Partial<TableRelationship> & { confirmManyToMany?: boolean };
  if (!body.fromTable || !body.fromColumn || !body.toTable || !body.toColumn) {
    return reply.code(400).send({ error: 'fromTable, fromColumn, toTable, and toColumn are required.' });
  }
  if (body.cardinality === 'many-to-many' && !body.confirmManyToMany) {
    return reply.code(400).send({
      error: 'Many-to-many relationships require explicit confirmation (confirmManyToMany: true) due to row multiplication / fan-out risk.'
    });
  }
  const existing = store.data.relationships.find(
    (r) =>
      r.workspaceId === workspaceId &&
      ((r.fromTable === body.fromTable && r.fromColumn === body.fromColumn && r.toTable === body.toTable && r.toColumn === body.toColumn) ||
        (r.fromTable === body.toTable && r.fromColumn === body.toColumn && r.toTable === body.fromTable && r.toColumn === body.fromColumn))
  );
  if (existing) {
    existing.status = 'accepted';
    existing.joinType = body.joinType || existing.joinType || 'LEFT';
    existing.active = body.cardinality === 'many-to-many' ? Boolean(body.confirmManyToMany) : true;
    store.save();
    return { relationship: existing, alreadyExisted: true };
  }
  const created: TableRelationship = {
    id: newId('rel'),
    workspaceId,
    fromTable: body.fromTable,
    fromColumn: body.fromColumn,
    toTable: body.toTable,
    toColumn: body.toColumn,
    cardinality: body.cardinality || 'many-to-one',
    joinType: body.joinType || 'LEFT',
    overlapPercent: body.overlapPercent,
    isAutoDetected: Boolean(body.isAutoDetected),
    active: body.cardinality === 'many-to-many' ? Boolean(body.confirmManyToMany) : true,
    valid: body.valid !== false,
    warning: body.warning,
    compositeKeys: body.compositeKeys,
    confidence: body.confidence,
    tier: body.tier,
    strategies: body.strategies,
    bridgeTable: body.bridgeTable,
    evidence: body.evidence,
    status: 'accepted'
  };
  store.data.relationships.push(created);
  store.save();
  return { relationship: created, alreadyExisted: false };
});

app.post('/api/v1/workspaces/:workspaceId/relationships/preview', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as {
    leftTable?: string;
    rightTable?: string;
    keys?: { leftColumn: string; rightColumn: string }[];
    joinType?: 'INNER' | 'LEFT' | 'RIGHT' | 'FULL' | 'CROSS';
  };
  if (!body.leftTable || !body.rightTable || !Array.isArray(body.keys) || body.keys.length === 0) {
    return reply.code(400).send({ error: 'leftTable, rightTable, and keys are required.' });
  }
  return analyzeJoin(workspaceId, {
    leftTable: body.leftTable,
    rightTable: body.rightTable,
    keys: body.keys,
    joinType: body.joinType || 'LEFT'
  });
});

app.post('/api/v1/workspaces/:workspaceId/prep/standardize/analyze', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as { tableName?: string; columnName?: string; dictionaryId?: string; maxDistinct?: number };
  if (!body.tableName || !body.columnName) {
    return reply.code(400).send({ error: 'tableName and columnName are required.' });
  }
  return analyzeColumnStandardization(workspaceId, body.tableName, body.columnName, {
    dictionaryId: body.dictionaryId,
    maxDistinct: body.maxDistinct
  });
});

app.post('/api/v1/workspaces/:workspaceId/prep/standardize/apply', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as {
    tableName?: string;
    columnName?: string;
    mappings?: { rawValue?: string; originalValue?: string; canonicalValue: string }[];
    preserveRawColumn?: boolean;
  };
  if (!body.tableName || !body.columnName || !Array.isArray(body.mappings)) {
    return reply.code(400).send({ error: 'tableName, columnName, and mappings array are required.' });
  }
  const normalizedMappings = body.mappings
    .map((m) => ({ originalValue: m.originalValue ?? m.rawValue ?? '', canonicalValue: m.canonicalValue }))
    .filter((m) => m.originalValue !== '' && m.canonicalValue !== '');
  return applyColumnStandardization(workspaceId, body.tableName, body.columnName, normalizedMappings, {
    preserveRawColumn: body.preserveRawColumn
  });
});

app.get('/api/v1/workspaces/:workspaceId/prep/standardize/dictionaries', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return { dictionaries: listStandardizationDictionaries(workspaceId) };
});

app.post('/api/v1/workspaces/:workspaceId/prep/standardize/dictionaries', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as {
    id?: string;
    name?: string;
    domain?: string;
    columnHints?: string[];
    mappings?: Record<string, string[]>;
    protectedDistinctValues?: string[];
  };
  if (!body.name || !body.mappings) {
    return reply.code(400).send({ error: 'name and mappings are required.' });
  }
  const saved = saveStandardizationDictionary(workspaceId, {
    id: body.id,
    name: body.name,
    domain: body.domain || 'custom',
    columnHints: body.columnHints || [],
    mappings: body.mappings,
    protectedDistinctValues: body.protectedDistinctValues
  });
  return { dictionary: saved };
});

app.get('/api/v1/workspaces/:workspaceId/semantic/reconcile', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return reconcileFinancialMetrics(workspaceId);
});

app.get('/api/v1/workspaces/:workspaceId/chat-insights', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return { insights: listSavedChatInsights(workspaceId) };
});

app.post('/api/v1/workspaces/:workspaceId/chat-insights', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Record<string, unknown>;
  if (!body.originalQuestion && !body.title) {
    return reply.code(400).send({ error: 'title or originalQuestion is required.' });
  }
  const user = (request as { user?: User }).user;
  const insight = createSavedChatInsight({
    workspaceId,
    title: String(body.title || body.originalQuestion || 'Saved Chat Insight'),
    description: body.description ? String(body.description) : undefined,
    kind: (body.kind as 'chart' | 'kpi' | 'table' | 'insight' | 'chart_and_insight') || 'chart',
    mode: body.mode === 'snapshot' ? 'snapshot' : 'live',
    originalQuestion: String(body.originalQuestion || body.title || ''),
    sql: body.sql ? String(body.sql) : undefined,
    chartConfig: body.chartConfig as SavedQuestion['chartConfig'],
    insightText: body.insightText ? String(body.insightText) : undefined,
    snapshotRows: Array.isArray(body.snapshotRows) ? (body.snapshotRows as Record<string, unknown>[]) : undefined,
    snapshotColumns: Array.isArray(body.snapshotColumns) ? (body.snapshotColumns as { name: string; type: string }[]) : undefined,
    sourceTables: Array.isArray(body.sourceTables) ? body.sourceTables.map(String) : [],
    verified: body.verified !== false,
    verificationWarnings: Array.isArray(body.verificationWarnings) ? body.verificationWarnings.map(String) : undefined
  });
  let promotion;
  if (body.dashboardId) {
    promotion = promoteChatInsightToDashboard(workspaceId, insight.id, String(body.dashboardId), {
      pageId: body.pageId ? String(body.pageId) : undefined
    });
  }
  return { insight, promotion };
});

app.put('/api/v1/workspaces/:workspaceId/chat-insights/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const patch = (request.body || {}) as Record<string, unknown>;
  const updated = updateSavedChatInsight(workspaceId, id, patch);
  if (!updated) return reply.code(404).send({ error: 'Saved chat insight not found.' });
  return { insight: updated };
});

app.delete('/api/v1/workspaces/:workspaceId/chat-insights/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const ok = deleteSavedChatInsight(workspaceId, id);
  if (!ok) return reply.code(404).send({ error: 'Saved chat insight not found.' });
  return { deleted: true, id };
});

app.post('/api/v1/workspaces/:workspaceId/chat-insights/:id/promote', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const body = (request.body || {}) as { dashboardId?: string; pageId?: string; forceDuplicate?: boolean };
  if (!body.dashboardId) return reply.code(400).send({ error: 'dashboardId is required.' });
  try {
    return promoteChatInsightToDashboard(workspaceId, id, body.dashboardId, {
      pageId: body.pageId,
      forceDuplicate: body.forceDuplicate
    });
  } catch (err) {
    return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/v1/workspaces/:workspaceId/chat-insights/:id/dashboards/:dashboardId', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, id, dashboardId } = request.params as { workspaceId: string; id: string; dashboardId: string };
  return removeChatInsightFromDashboard(workspaceId, id, dashboardId);
});

app.post('/api/v1/workspaces/:workspaceId/chat-insights/:id/refresh', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  try {
    return await refreshChatInsight(workspaceId, id);
  } catch (err) {
    return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
  }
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
  const { workspaceId, relId } = request.params as { workspaceId: string; relId: string };
  store.data.relationships = store.data.relationships.filter((r) => !(r.workspaceId === workspaceId && r.id === relId));
  store.save();
  return { ok: true };
});

app.put('/api/v1/workspaces/:workspaceId/model/positions', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const positions = request.body as TableNodePosition[];
  if (!Array.isArray(positions)) throw badRequest('positions must be an array');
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
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  store.data.measures = store.data.measures.filter((m) => !(m.workspaceId === workspaceId && m.id === id));
  store.save();
  return { ok: true };
});

// ============================================================================
// Query Execution (Visual AST, SQL, Filtered Dashboard Query & Explain Spike)
// ============================================================================

app.post('/api/v1/workspaces/:workspaceId/query/visual', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const ast = request.body as VisualQueryAST;
  const rls = getActiveRlsRulesForUser(workspaceId, request.authUser);
  const sql = compileVisualQuery(workspaceId, ast);
  const isRawBrowse = (!ast.dimensions || ast.dimensions.length === 0) && (!ast.metrics || ast.metrics.length === 0);
  if (isRawBrowse) {
    const countSql = compileVisualCountQuery(workspaceId, ast);
    const [res, cntRes] = await Promise.all([
      runRawSql(workspaceId, sql, { maxRows: Math.min(5000, ast.limit || 1000), rls }),
      runRawSql(workspaceId, countSql, { maxRows: 1, rls })
    ]);
    return {
      ...res,
      totalSourceRows: Number(cntRes.rows[0]?.cnt ?? res.rowCount)
    };
  }
  return runRawSql(workspaceId, sql, { rls });
});

app.post('/api/v1/workspaces/:workspaceId/query/sql', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { sql, filters } = request.body as {
    sql?: unknown;
    filters?: unknown;
  };
  if (!isNonEmptyString(sql)) throw badRequest('SQL query is required.');
  const cleanFilters = parseFilters(filters);
  // Row-level security is enforced inside the engine (per-connection TEMP VIEWs), whatever the SQL looks like.
  const rls = getActiveRlsRulesForUser(workspaceId, request.authUser);
  if (cleanFilters.length > 0) {
    return runDashboardFilteredSql(workspaceId, sql, cleanFilters, { rls });
  }
  // Run COUNT(*) alongside the query so totalSourceRows reflects the real row count
  // (not just the capped page size), like the raw-browse path does at /query/visual.
  const trimmedSql = sql.trim().replace(/;+\s*$/, '');
  const countSql = `SELECT COUNT(*) AS cnt FROM (${trimmedSql}) AS _wt_count`;
  const [res, cntRes] = await Promise.all([
    runRawSql(workspaceId, sql, { rls }),
    runRawSql(workspaceId, countSql, { maxRows: 1 }).catch(() => ({ rows: [] }))
  ]);
  return {
    ...res,
    totalSourceRows: Number(cntRes.rows[0]?.cnt ?? res.rowCount)
  };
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

// ============================================================================
// Semantic Metric Engine: certified definitions, deterministic values, calculation lineage
// ============================================================================

app.get('/api/v1/workspaces/:workspaceId/semantic/model', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { refresh } = request.query as { refresh?: string };
  const model = await getSemanticModel(workspaceId, { force: refresh === '1' });
  return {
    fingerprint: model.fingerprint,
    engineVersion: model.engineVersion,
    builtAt: model.builtAt,
    tables: model.tables,
    statusRule: model.statusRule,
    warnings: model.warnings,
    metrics: model.metrics.map(({ derive: _d, ...m }) => ({ ...m, sql: metricSql(model, m.id) }))
  };
});

app.post('/api/v1/workspaces/:workspaceId/semantic/metrics', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { metricIds, filters } = request.body as { metricIds?: unknown; filters?: unknown };
  if (metricIds !== undefined && (!Array.isArray(metricIds) || metricIds.some((m) => typeof m !== 'string'))) throw badRequest('metricIds must be a list of metric ids');
  const rls = getActiveRlsRulesForUser(workspaceId, request.authUser);
  return computeMetrics(workspaceId, metricIds as string[] | undefined, { filters: parseFilters(filters), rls });
});

app.get('/api/v1/workspaces/:workspaceId/questions/:id/calculation', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const q = store.data.questions.find((x) => x.workspaceId === workspaceId && x.id === id);
  if (!q) return reply.code(404).send({ error: 'Question not found' });
  if (!q.calculation) return { certified: false, sql: q.sql, note: 'This visual is not a certified metric; its SQL is shown as saved.' };
  // Recompute now so the lineage shows whether the stored value is still current for the latest data.
  const now = await computeMetrics(workspaceId, [q.calculation.metricId], { rls: getActiveRlsRulesForUser(workspaceId, request.authUser) });
  return { certified: true, stored: q.calculation, current: now.results[0] };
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
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const idx = store.data.questions.findIndex((q) => q.id === id && q.workspaceId === workspaceId);
  if (idx === -1) return reply.code(404).send({ error: 'Question not found' });
  const existing = store.data.questions[idx];
  store.data.questions[idx] = {
    ...existing,
    ...(request.body as Partial<SavedQuestion>),
    id: existing.id,
    workspaceId: existing.workspaceId,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString()
  };
  store.save();
  return store.data.questions[idx];
});

app.delete('/api/v1/workspaces/:workspaceId/questions/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  store.data.questions = store.data.questions.filter((q) => !(q.workspaceId === workspaceId && q.id === id));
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

  // Also include distinct slicer values for fast dashboard load (row-level security applies to these too)
  const rls = getActiveRlsRulesForUser(workspaceId, request.authUser);
  const slicerValues: Record<string, string[]> = {};
  for (const page of enrichedDash.pages) {
    for (const sl of page.slicers) {
      if (slicerValues[sl.column]) continue;
      try {
        if (sl.column.startsWith('__month__:')) {
          const realCol = sl.column.slice('__month__:'.length);
          const res = await runRawSql(
            workspaceId,
            `SELECT DISTINCT strftime(TRY_CAST(${quoteIdent(realCol)} AS DATE), '%Y-%m') AS v FROM ${quoteIdent(sl.table)} WHERE TRY_CAST(${quoteIdent(realCol)} AS DATE) IS NOT NULL ORDER BY 1 DESC LIMIT 200`,
            { rls }
          );
          slicerValues[sl.column] = res.rows.map((r) => String(r.v));
        } else {
          const res = await runRawSql(
            workspaceId,
            `SELECT DISTINCT CAST(${quoteIdent(sl.column)} AS VARCHAR) AS v FROM ${quoteIdent(sl.table)} WHERE ${quoteIdent(sl.column)} IS NOT NULL ORDER BY 1 LIMIT 2000`,
            { rls }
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
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  const idx = store.data.dashboards.findIndex((d) => d.id === id && d.workspaceId === workspaceId);
  if (idx === -1) return reply.code(404).send({ error: 'Dashboard not found' });
  const patch = request.body as Partial<Dashboard>;
  if (patch.pages !== undefined && !Array.isArray(patch.pages)) throw badRequest('pages must be an array');
  const existing = store.data.dashboards[idx];
  // Design config and its history are managed by /api/v1/dashboards/:dashboardId/design (validated + versioned).
  // A full-dashboard save may echo the current design back unchanged; any other design change must be valid.
  delete (patch as Partial<Dashboard>).designHistory;
  // The structured brief is generated/pinned through /api/v1/dashboards/:dashboardId/executive-brief only.
  delete (patch as Partial<Dashboard>).executiveBrief;
  if (patch.designConfig !== undefined && JSON.stringify(patch.designConfig) !== JSON.stringify(existing.designConfig)) {
    patch.designConfig = patch.designConfig === null ? undefined : validateDesignConfig(patch.designConfig);
  }
  store.data.dashboards[idx] = {
    ...existing,
    ...patch,
    id: existing.id,
    workspaceId: existing.workspaceId,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString()
  };
  store.save();
  return store.data.dashboards[idx];
});

app.delete('/api/v1/workspaces/:workspaceId/dashboards/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  store.data.dashboards = store.data.dashboards.filter((d) => !(d.workspaceId === workspaceId && d.id === id));
  store.data.shareLinks = store.data.shareLinks.filter((sh) => !(sh.workspaceId === workspaceId && sh.dashboardId === id));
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

// No brief from the client: profile every table and write a detailed problem statement Autopilot can run.
app.post('/api/v1/workspaces/:workspaceId/agent/generate-problem-statement', withAiLimit(['admin', 'editor']), async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  try {
    return await generateDatasetProblemStatement(workspaceId);
  } catch (err) {
    return reply.code(400).send({ error: err instanceof Error ? err.message : 'Could not generate a problem statement' });
  }
});

app.put('/api/v1/workspaces/:workspaceId/problem-statement', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { problemStatement } = (request.body || {}) as { problemStatement?: string };
  const ws = store.data.workspaces.find((w) => w.id === workspaceId);
  if (!ws) throw badRequest('Workspace not found.');
  if (typeof problemStatement !== 'string') throw badRequest('problemStatement must be text.');
  ws.problemStatement = problemStatement.slice(0, 60000);
  ws.updatedAt = new Date().toISOString();
  store.save();
  return { ok: true };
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

app.post('/api/v1/workspaces/:workspaceId/agent/start', withAiLimit(['admin', 'editor']), async (request) => {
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
  const { approvedIds, approvedEnrichmentIds } = request.body as {
    approvedIds: string[];
    approvedEnrichmentIds?: string[];
  };
  return approveStage1Cleaning(sessionId, approvedIds || [], approvedEnrichmentIds);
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

app.post('/api/v1/ai/ask', withAiLimit(), async (request) => {
  const body = request.body as AskAIRequest;
  if (!isNonEmptyString(body.workspaceId) || !isNonEmptyString(body.question)) throw badRequest('workspaceId and question are required.');
  return askAnythingAI(body, request.authUser?.email);
});

app.get('/api/v1/workspaces/:workspaceId/ai/starters', { preHandler: requireAuth }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  return { prompts: await getStarterPromptsForWorkspace(workspaceId) };
});

app.post('/api/v1/ai/sql-generate', withAiLimit(), async (request) => {
  const { workspaceId, prompt } = request.body as { workspaceId: string; prompt: string };
  if (!isNonEmptyString(workspaceId) || !isNonEmptyString(prompt)) throw badRequest('workspaceId and prompt are required.');
  return generateSqlWithAI(workspaceId, prompt, request.authUser?.email);
});

app.post('/api/v1/ai/sql-debug', withAiLimit(), async (request) => {
  const { workspaceId, sql, error } = request.body as { workspaceId: string; sql: string; error: string };
  if (!isNonEmptyString(workspaceId) || !isNonEmptyString(sql)) throw badRequest('workspaceId and sql are required.');
  return debugSqlWithAI(workspaceId, sql, error, request.authUser?.email);
});

app.post('/api/v1/ai/summarize', withAiLimit(), async (request) => {
  const { workspaceId, title, rows, columns, visuals, dashboardId, filtersActive } = request.body as {
    workspaceId: string;
    title: string;
    rows?: Record<string, unknown>[];
    columns?: { name: string; type: string }[];
    visuals?: { title?: unknown; chartType?: unknown; rows?: unknown; columns?: unknown }[];
    dashboardId?: string;
    filtersActive?: boolean;
  };
  if (!isNonEmptyString(workspaceId)) throw badRequest('workspaceId is required.');
  // Per-visual digests (bounded) give the engine real segment structure instead of one flattened table.
  const digests = (Array.isArray(visuals) ? visuals : []).slice(0, 20).map((v) => ({
    title: String(v?.title ?? 'Visual').slice(0, 160),
    chartType: typeof v?.chartType === 'string' ? v.chartType : undefined,
    rows: (Array.isArray(v?.rows) ? (v.rows as Record<string, unknown>[]) : []).slice(0, 60),
    columns: (Array.isArray(v?.columns) ? (v.columns as { name: string; type: string }[]) : []).slice(0, 40)
  }));
  let certified: Awaited<ReturnType<typeof certifiedFiguresForWorkspace>> = [];
  let scopeNote: string | undefined;
  if (isNonEmptyString(dashboardId)) {
    const dash = store.data.dashboards.find((d) => d.id === dashboardId && d.workspaceId === workspaceId);
    if (!dash) throw badRequest('Dashboard not found in this workspace.');
    // Certified metrics are whole-dataset figures: mixing them with slicer-filtered visuals would mislead.
    if (filtersActive) scopeNote = 'Reflects the current slicer selection; certified whole-dataset metrics are excluded.';
    else certified = await certifiedFiguresForWorkspace(workspaceId);
  }
  return summarizeDataWithAI(
    workspaceId,
    String(title || 'Dashboard').slice(0, 160),
    Array.isArray(rows) ? rows.slice(0, 500) : [],
    Array.isArray(columns) ? columns : [],
    request.authUser?.email,
    { visuals: digests, certified, scopeNote }
  );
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
  if (!isNonEmptyString(body.term) || !isNonEmptyString(body.definition)) throw badRequest('term and definition are required.');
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
  const { workspaceId, id } = request.params as { workspaceId: string; id: string };
  store.data.glossary = store.data.glossary.filter((g) => !(g.workspaceId === workspaceId && g.id === id));
  store.save();
  return { ok: true };
});

// ============================================================================
// AI Governance, Audit Logs & Usage Stats + Official MCP Server & Agent API
// ============================================================================

app.get('/api/v1/ai/governance', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  // Only audit entries from workspaces this user can open
  const logs = store.data.aiAuditLogs.filter(
    (l) => request.authUser?.role === 'admin' || !l.workspaceId || canAccessWorkspace(request.authUser, l.workspaceId)
  );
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

app.put('/api/v1/ai/governance', { preHandler: requireRole(['admin']) }, async (request) => {
  const patch = request.body as Partial<AIGovernanceSettings>;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw badRequest('Governance settings must be an object');
  store.data.aiGovernance = { ...store.data.aiGovernance, ...patch };
  store.save();
  return store.data.aiGovernance;
});

app.get('/api/v1/agent-keys', { preHandler: requireRole(['admin', 'editor']) }, async (request) =>
  store.data.agentApiKeys
    .filter((k) => canAccessWorkspace(request.authUser, k.workspaceId))
    .map(({ secretHash: _, rawTokenPreview: __, ...clean }) => clean)
);

app.post('/api/v1/agent-keys', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { name, workspaceId, scopes } = request.body as {
    name: string;
    workspaceId: string;
    scopes?: ('read_schema' | 'run_sql' | 'manage_content')[];
  };
  if (!isNonEmptyString(workspaceId)) throw badRequest('workspaceId is required for an agent key.');
  const validScopes = ['read_schema', 'run_sql', 'manage_content'];
  if (scopes !== undefined && (!Array.isArray(scopes) || scopes.some((sc) => !validScopes.includes(sc)))) {
    throw badRequest(`scopes must be a list of: ${validScopes.join(', ')}`);
  }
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

app.delete('/api/v1/agent-keys/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { id } = request.params as { id: string };
  const key = store.data.agentApiKeys.find((k) => k.id === id);
  if (!key || !canAccessWorkspace(request.authUser, key.workspaceId)) return reply.code(404).send({ error: 'Agent key not found' });
  store.data.agentApiKeys = store.data.agentApiKeys.filter((k) => k.id !== id);
  store.save();
  return { ok: true };
});

// Official Model Context Protocol (MCP) JSON-RPC 2.0 Endpoint
/**
 * MCP callers authenticate with an Agent API key ("Authorization: Bearer wtbi_..."), created in AI Governance.
 * A key is bound to one workspace and its scopes; there is no unauthenticated access.
 */
function authenticateAgentKey(header: string | undefined): (typeof store.data.agentApiKeys)[number] | null {
  if (!header || !header.startsWith('Bearer ')) return null;
  const raw = header.slice('Bearer '.length).trim();
  if (!raw.startsWith('wtbi_') || raw.length < 20) return null;
  const prefix = raw.slice(0, 12) + '...';
  for (const k of store.data.agentApiKeys) {
    if (k.keyPrefix === prefix && verifyPassword(raw, k.secretHash)) return k;
  }
  return null;
}

app.post('/api/v1/mcp', async (request, reply) => {
  if (!store.data.aiGovernance.enableMcpServer) {
    return reply.code(403).send({ error: 'MCP server is disabled in AI Governance settings.' });
  }
  const retryAfter = mcpLimiter.hit(`mcp:${request.ip}`);
  if (retryAfter > 0) return reply.code(429).send({ error: `Too many requests. Try again in ${retryAfter} seconds.` });
  const agentKey = authenticateAgentKey(request.headers.authorization);
  if (!agentKey) {
    return reply.code(401).send({ error: 'MCP requires an Agent API key: send "Authorization: Bearer wtbi_..." (create one in AI Governance).' });
  }
  if (!store.data.workspaces.some((w) => w.id === agentKey.workspaceId)) {
    return reply.code(403).send({ error: 'The workspace for this Agent API key no longer exists.' });
  }
  const keyScopes = new Set<string>(agentKey.scopes || []);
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
      // Every tool is pinned to the key's workspace; another workspaceId is refused, never silently used.
      if (args.workspaceId && args.workspaceId !== agentKey.workspaceId) {
        throw new Error('This Agent API key is not authorised for that workspace.');
      }
      const needScope = (scope: string) => {
        if (!keyScopes.has(scope)) throw new Error(`This Agent API key lacks the "${scope}" scope.`);
      };
      let payload: unknown;
      if (toolName === 'list_workspaces') {
        needScope('read_schema');
        payload = store.data.workspaces
          .filter((w) => w.id === agentKey.workspaceId)
          .map(({ id: wid, name, clientName, description, industry }) => ({ id: wid, name, clientName, description, industry }));
      } else if (toolName === 'get_semantic_schema') {
        needScope('read_schema');
        const wsId = agentKey.workspaceId;
        payload = {
          tables: await getAllTableSchemas(wsId),
          relationships: store.data.relationships.filter((r) => r.workspaceId === wsId),
          measures: store.data.measures.filter((m) => m.workspaceId === wsId),
          glossary: store.data.glossary.filter((g) => g.workspaceId === wsId)
        };
      } else if (toolName === 'run_duckdb_sql') {
        needScope('run_sql');
        if (!isNonEmptyString(args.sql)) throw new Error('sql is required.');
        payload = await runRawSql(agentKey.workspaceId, args.sql);
      } else if (toolName === 'ask_wonderbot') {
        needScope('run_sql');
        if (!isNonEmptyString(args.question)) throw new Error('question is required.');
        payload = await askAnythingAI({ workspaceId: agentKey.workspaceId, question: args.question }, 'mcp-agent@wondertech.bi');
      } else {
        throw new Error(`Unknown MCP tool: ${toolName}`);
      }
      agentKey.lastUsedAt = new Date().toISOString();
      recordAIAudit({
        workspaceId: agentKey.workspaceId,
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
  return importWorkspaceProjectBundle(request.body as Record<string, unknown>, request.authUser?.id);
});

// Single-Query / Individual Visual Exports (Interactive HTML, PDF-Print & Multi-Sheet Excel)
app.post('/api/v1/workspaces/:workspaceId/queries/export/html', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Partial<SingleQueryExportInput>;
  if (!body.title && !body.sql) throw badRequest('title or sql is required');
  let rows = Array.isArray(body.rows) ? body.rows : [];
  let columns = Array.isArray(body.columns) ? body.columns : [];
  let executionMs = body.executionMs ?? 0;
  if (rows.length === 0 && body.sql) {
    const res = await runRawSql(workspaceId, body.sql, { rls: getActiveRlsRulesForUser(workspaceId, request.authUser) });
    rows = res.rows;
    columns = res.columns;
    executionMs = res.executionMs;
  }
  const { filename, html } = await generateSingleQueryHtml({
    workspaceId,
    title: body.title || 'Query Report',
    subtitle: body.subtitle,
    sql: body.sql || '',
    chartConfig: body.chartConfig || { chartType: 'table', yFields: [], palette: 'powerbi', numberFormat: 'number' },
    rows,
    columns,
    insight: body.insight,
    thinkingSteps: body.thinkingSteps,
    executionMs,
    clientName: body.clientName,
    password: body.password,
    printMode: body.printMode
  });
  reply.header('Content-Type', 'text/html; charset=utf-8');
  if (!body.printMode) {
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
  }
  return html;
});

app.post('/api/v1/workspaces/:workspaceId/queries/export/xlsx', { preHandler: requireAuth }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as Partial<SingleQueryExportInput>;
  let rows = Array.isArray(body.rows) ? body.rows : [];
  let columns = Array.isArray(body.columns) ? body.columns : [];
  let executionMs = body.executionMs ?? 0;
  if (rows.length === 0 && body.sql) {
    const res = await runRawSql(workspaceId, body.sql, { rls: getActiveRlsRulesForUser(workspaceId, request.authUser) });
    rows = res.rows;
    columns = res.columns;
    executionMs = res.executionMs;
  }
  const { filename, buffer } = await generateSingleQueryExcelWorkbook({
    workspaceId,
    title: body.title || 'Query Report',
    subtitle: body.subtitle,
    sql: body.sql || '',
    chartConfig: body.chartConfig || { chartType: 'table', yFields: [], palette: 'powerbi', numberFormat: 'number' },
    rows,
    columns,
    insight: body.insight,
    thinkingSteps: body.thinkingSteps,
    executionMs,
    clientName: body.clientName
  });
  reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  reply.header('Content-Disposition', `attachment; filename="${filename}"`);
  return buffer;
});

// Individual Query Live Shareable URL (just like Dashboard Share Links!)
app.post('/api/v1/workspaces/:workspaceId/queries/share', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = (request.body || {}) as {
    title?: string;
    sql: string;
    chartConfig?: SavedQuestion['chartConfig'];
    insight?: string;
    thinkingSteps?: string[];
    password?: string;
    expiresInDays?: number;
    allowExport?: boolean;
  };
  if (!body.sql || !body.sql.trim()) throw badRequest('sql is required to create a live share link');
  const days = body.expiresInDays === undefined || body.expiresInDays === null ? undefined : Number(body.expiresInDays);
  if (days !== undefined && (!Number.isFinite(days) || days <= 0 || days > 3650)) {
    throw badRequest('expiresInDays must be between 1 and 3650');
  }
  const now = new Date().toISOString();
  const reportTitle = (typeof body.title === 'string' && body.title.trim()) || 'Shared Analysis Report';
  const q: SavedQuestion = {
    id: newId('q'),
    workspaceId,
    collectionName: 'Shared Individual Reports',
    name: reportTitle,
    description: Array.isArray(body.thinkingSteps) && body.thinkingSteps.length > 0 ? body.thinkingSteps.join('\n') : '',
    mode: 'sql',
    sql: body.sql.trim(),
    chartConfig: body.chartConfig || { chartType: 'table', title: reportTitle, yFields: [], palette: 'powerbi', numberFormat: 'number' },
    aiInsight: body.insight || '',
    createdAt: now,
    updatedAt: now
  };
  store.data.questions.unshift(q);

  const link = {
    id: newId('sh'),
    token: crypto.randomBytes(12).toString('hex'),
    workspaceId,
    dashboardId: '',
    kind: 'query' as const,
    questionId: q.id,
    title: reportTitle,
    hasPassword: Boolean(body.password && body.password.trim()),
    passwordHash: body.password && body.password.trim() ? hashPassword(body.password.trim()) : undefined,
    expiresAt: days ? new Date(Date.now() + days * 86400000).toISOString() : undefined,
    allowExport: body.allowExport ?? true,
    createdAt: now
  };
  store.data.shareLinks.unshift(link);
  store.save();
  const { passwordHash: _, ...clean } = link;
  return clean;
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
  const dash = store.data.dashboards.find((d) => d.id === id && d.workspaceId === workspaceId);
  if (!dash) throw new HttpError(404, 'Dashboard not found');
  const days = expiresInDays === undefined || expiresInDays === null ? undefined : Number(expiresInDays);
  if (days !== undefined && (!Number.isFinite(days) || days <= 0 || days > 3650)) throw badRequest('expiresInDays must be between 1 and 3650');
  const link = {
    id: newId('sh'),
    token: crypto.randomBytes(12).toString('hex'),
    workspaceId,
    dashboardId: id,
    title: (typeof title === 'string' && title.trim()) || dash.name || 'Client Report',
    hasPassword: Boolean(password && password.trim()),
    passwordHash: password && password.trim() ? hashPassword(password.trim()) : undefined,
    expiresAt: days ? new Date(Date.now() + days * 86400000).toISOString() : undefined,
    allowExport: allowExport ?? true,
    createdAt: new Date().toISOString()
  };
  store.data.shareLinks.unshift(link);
  store.save();
  const { passwordHash: _, ...clean } = link;
  return clean;
});

app.delete('/api/v1/shares/:id', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { id } = request.params as { id: string };
  const link = store.data.shareLinks.find((sh) => sh.id === id);
  if (!link || !canAccessWorkspace(request.authUser, link.workspaceId)) return reply.code(404).send({ error: 'Share link not found' });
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
  const share = typeof token === 'string' && token.length <= 128 ? store.data.shareLinks.find((s) => s.token === token) : undefined;
  if (!share) return reply.code(404).send({ error: 'Share link not found or revoked' });
  if (share.expiresAt && new Date(share.expiresAt).getTime() < Date.now()) {
    return reply.code(410).send({ error: 'This client share link has expired' });
  }
  if (share.hasPassword) {
    if (!password) return reply.code(401).send({ requiresPassword: true, title: share.title, branding: store.data.branding });
    const limiterKey = `share:${request.ip}|${share.id}`;
    const retryAfter = shareUnlockLimiter.hit(limiterKey);
    if (retryAfter > 0) {
      reply.header('Retry-After', String(retryAfter));
      return reply.code(429).send({ requiresPassword: true, error: `Too many attempts. Try again in ${retryAfter} seconds.`, title: share.title });
    }
    if (typeof password !== 'string' || !share.passwordHash || !verifyPassword(password, share.passwordHash)) {
      return reply.code(401).send({ requiresPassword: true, error: 'Incorrect password', title: share.title, branding: store.data.branding });
    }
    shareUnlockLimiter.reset(limiterKey);
  }

  // Individual Query Live Share Link (runs live DuckDB SQL & returns visual + full insight + data!)
  if (share.kind === 'query' && share.questionId) {
    const q = store.data.questions.find((x) => x.id === share.questionId && x.workspaceId === share.workspaceId);
    if (!q) return reply.code(404).send({ error: 'Shared query no longer exists' });
    const res = await runRawSql(share.workspaceId, q.sql);
    return {
      branding: store.data.branding,
      share: { title: share.title, allowExport: share.allowExport, kind: 'query' },
      kind: 'query',
      queryReport: {
        question: q,
        result: res
      }
    };
  }

  // A share only ever exposes its own dashboard, from its own workspace.
  const dash = store.data.dashboards.find((d) => d.id === share.dashboardId && d.workspaceId === share.workspaceId);
  if (!dash) return reply.code(404).send({ error: 'Dashboard no longer exists' });
  const publicFilters = parseFilters(filters);

  const cardResults: Record<string, unknown> = {};
  for (const page of dash.pages) {
    for (const card of page.cards) {
      if (card.kind !== 'question' || !card.questionId) continue;
      const q = store.data.questions.find((x) => x.id === card.questionId && x.workspaceId === share.workspaceId);
      if (!q) continue;
      try {
        const res = await runDashboardFilteredSql(share.workspaceId, q.sql, publicFilters);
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
  // Never send stored auth headers (API tokens) back to the browser
  return store.data.cloudSources
    .filter((c) => c.workspaceId === workspaceId)
    .map((c) => ({ ...c, authHeader: undefined, hasAuthHeader: Boolean(c.authHeader) }));
});

app.post('/api/v1/workspaces/:workspaceId/cloud-sources', { preHandler: requireRole(['admin', 'editor']) }, async (request) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const body = request.body as Omit<CloudConnectorSource, 'id' | 'workspaceId' | 'createdAt'>;
  if (!isNonEmptyString(body.url) || !isNonEmptyString(body.kind)) throw badRequest('Connector kind and url are required.');
  await assertPublicHttpUrl(body.url.trim()).catch((err: Error) => {
    throw badRequest(err.message);
  });
  const encryptedAuthHeader = body.authHeader && body.authHeader.trim() ? encryptSecret(body.authHeader.trim()) : undefined;
  const src: CloudConnectorSource = {
    ...body,
    authHeader: encryptedAuthHeader,
    id: newId('cloud'),
    workspaceId,
    createdAt: new Date().toISOString()
  };
  store.data.cloudSources.unshift(src);
  store.save();
  const synced = await syncCloudSource(src);
  return { source: { ...src, authHeader: undefined, hasAuthHeader: Boolean(src.authHeader) }, synced };
});

app.post('/api/v1/workspaces/:workspaceId/cloud-sources/:srcId/sync', { preHandler: requireRole(['admin', 'editor']) }, async (request, reply) => {
  const { workspaceId, srcId } = request.params as { workspaceId: string; srcId: string };
  const src = store.data.cloudSources.find((c) => c.workspaceId === workspaceId && c.id === srcId);
  if (!src) return reply.code(404).send({ error: 'Cloud source not found' });
  const synced = await syncCloudSource(src);
  return { source: { ...src, authHeader: undefined, hasAuthHeader: Boolean(src.authHeader) }, synced };
});

// Admin-only explicit recovery for legacy unowned workspaces
app.put('/api/v1/admin/workspaces/:workspaceId/owner', { preHandler: requireRole(['admin']) }, async (request, reply) => {
  const { workspaceId } = request.params as { workspaceId: string };
  const { ownerId } = (request.body || {}) as { ownerId?: unknown };
  if (!isNonEmptyString(ownerId)) throw badRequest('ownerId is required.');
  const ws = store.data.workspaces.find((w) => w.id === workspaceId);
  if (!ws) return reply.code(404).send({ error: 'Workspace not found' });
  const targetUser = store.data.users.find((u) => u.id === ownerId.trim());
  if (!targetUser) return reply.code(404).send({ error: 'Target owner user not found' });
  ws.ownerId = targetUser.id;
  ws.updatedAt = new Date().toISOString();
  store.save();
  return { ok: true, workspaceId: ws.id, ownerId: ws.ownerId, ownerEmail: targetUser.email };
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

if (IS_PRODUCTION) {
  const defaultAdmin = store.data.users.find((u) => u.email.toLowerCase() === 'admin@wondertech.bi');
  if (defaultAdmin && verifyPassword('admin123', defaultAdmin.passwordHash)) {
    console.warn('⚠  SECURITY: the default admin@wondertech.bi / admin123 account is still active. Change its password or delete it now.');
  }
}

app.listen({ port: PORT, host: HOST }).then(async () => {
  // Background: flag legacy fan-out relationships so they are never used for joins,
  // and drop dry-run staging tables orphaned by a crash or restart.
  for (const ws of store.data.workspaces) {
    await executeStatement(ws.id, 'DROP SCHEMA IF EXISTS _wt_preview CASCADE').catch(() => undefined);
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
  if (!IS_PRODUCTION) console.log(`   Default Login: admin@wondertech.bi / admin123`);
});
