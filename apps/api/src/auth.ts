import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { User, UserRole } from '@wondertech/shared';
import { store } from './store.js';

const DEFAULT_DEV_SECRET = 'wondertech-bi-dev-secret-change-in-production';
export const IS_PRODUCTION = process.env.NODE_ENV === 'production';

function resolveJwtSecret(): string {
  const configured = (process.env.JWT_SECRET || '').trim();
  const weak = !configured || configured === DEFAULT_DEV_SECRET || configured.length < 32;
  if (weak && IS_PRODUCTION) {
    // Fail loudly: with a public default secret anyone can mint an admin token.
    throw new Error(
      'JWT_SECRET must be set to a random value of at least 32 characters when NODE_ENV=production ' +
        '(for example: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))").'
    );
  }
  if (weak) {
    console.warn('⚠  JWT_SECRET is unset or weak. This is fine for local development only; set a strong secret before deploying.');
  }
  return configured || DEFAULT_DEV_SECRET;
}

const JWT_SECRET = resolveJwtSecret();
const JWT_EXPIRES_IN = (process.env.JWT_EXPIRES_IN || '7d').trim() as jwt.SignOptions['expiresIn'];

export interface AuthTokenPayload {
  userId: string;
  email: string;
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: User;
  }
}

export const VALID_ROLES: readonly UserRole[] = ['admin', 'editor', 'viewer'];
export const MIN_PASSWORD_LENGTH = 8;

export function signUserToken(user: User): string {
  const payload: AuthTokenPayload = {
    userId: user.id,
    email: user.email,
    role: user.role
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN, algorithm: 'HS256' });
}

export function verifyPassword(plain: string, hash: string): boolean {
  try {
    return bcrypt.compareSync(plain, hash);
  } catch {
    return false;
  }
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, 10);
}

export function sanitizeUser(u: { id: string; email: string; name: string; role: UserRole; createdAt: string }): User {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    createdAt: u.createdAt
  };
}

// ============================================================================
// Workspace isolation
// ============================================================================

/**
 * Admins have explicit administrative visibility across workspaces (including recovery of legacy unowned workspaces).
 * Ordinary authenticated users (editor / viewer) may ONLY access workspaces they explicitly own (`ws.ownerId === user.id`).
 * Legacy workspaces with missing `ownerId` are strictly isolated from non-admin users until an admin assigns ownership.
 */
export function canAccessWorkspace(user: User | undefined, workspaceId: string): boolean {
  if (!user) return false;
  const ws = store.data.workspaces.find((w) => w.id === workspaceId);
  if (!ws) return false;
  if (user.role === 'admin') return true;
  return Boolean(ws.ownerId) && ws.ownerId === user.id;
}

/** Detect legacy seeded default admin whose password is still the publicly known default `admin123`. */
export function isInsecureDefaultAdmin(user: { email: string; role: UserRole; passwordHash: string }): boolean {
  return user.role === 'admin' && user.email.toLowerCase() === 'admin@wondertech.bi' && verifyPassword('admin123', user.passwordHash);
}

/** The workspace a request targets: `:workspaceId`, an agent session's workspace, a share link's workspace, or `workspaceId` in the body. */
function targetWorkspaceId(request: FastifyRequest): string | undefined {
  const params = (request.params || {}) as Record<string, unknown>;
  if (typeof params.workspaceId === 'string') return params.workspaceId;
  if (typeof params.sessionId === 'string' && request.url.includes('/api/v1/agent/')) {
    return store.data.agentSessions.find((s) => s.id === params.sessionId)?.workspaceId ?? `__missing_session__`;
  }
  if (typeof params.id === 'string' && request.url.includes('/api/v1/shares/')) {
    return store.data.shareLinks.find((s) => s.id === params.id)?.workspaceId ?? `__missing_share__`;
  }
  // Dashboard-scoped routes (/api/v1/dashboards/:dashboardId/...) carry no workspace in the path: resolve the
  // dashboard's owning workspace so the same access + row-level-security checks apply (design edits, exports).
  if (typeof params.dashboardId === 'string') {
    return store.data.dashboards.find((d) => d.id === params.dashboardId)?.workspaceId ?? `__missing_dashboard__`;
  }
  const body = request.body as Record<string, unknown> | undefined;
  if (body && typeof body === 'object' && typeof body.workspaceId === 'string') return body.workspaceId;
  return undefined;
}

// ============================================================================
// Row-level security gate
// ============================================================================

/**
 * Routes that apply row-level security themselves (engine-level TEMP VIEW filters) or expose no row data.
 * A user with active RLS rules on a workspace gets 403 on every other workspace data route, so no
 * endpoint can leak rows the rules hide (exports, AI chat, previews, profiling, DAX, analytics...).
 */
const RLS_SAFE_ROUTES = new Set<string>([
  'GET /api/v1/workspaces/:workspaceId/tables',
  'GET /api/v1/workspaces/:workspaceId/model',
  'GET /api/v1/workspaces/:workspaceId/dashboards',
  'GET /api/v1/workspaces/:workspaceId/dashboards/:id',
  'GET /api/v1/workspaces/:workspaceId/questions',
  'POST /api/v1/workspaces/:workspaceId/query/sql',
  'POST /api/v1/workspaces/:workspaceId/query/visual',
  'GET /api/v1/workspaces/:workspaceId/chat-sessions',
  'POST /api/v1/workspaces/:workspaceId/chat-sessions',
  'DELETE /api/v1/workspaces/:workspaceId/chat-sessions/:sessionId',
  'GET /api/v1/workspaces/:workspaceId/glossary',
  'GET /api/v1/workspaces/:workspaceId/rls',
  'GET /api/v1/workspaces/:workspaceId/ai/starters',
  'GET /api/v1/workspaces/:workspaceId/semantic/model',
  'POST /api/v1/workspaces/:workspaceId/semantic/metrics'
]);

export function getActiveRlsRulesForUser(workspaceId: string, user?: User | null): { table: string; column: string; values: string[] }[] {
  if (!user || user.role === 'admin') return [];
  return store.data.rlsRules
    .filter((r) => {
      if (r.workspaceId !== workspaceId || !r.active) return false;
      const emailHit = (r.appliesToEmails || []).some((e) => e.toLowerCase() === user.email.toLowerCase());
      const roleHit = (r.appliesToRoles || []).includes(user.role);
      return emailHit || roleHit;
    })
    .map((r) => ({ table: r.tableName, column: r.columnName, values: r.values || [] }));
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    reply.code(401).send({ error: 'Authentication required' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  let decoded: AuthTokenPayload;
  try {
    decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as AuthTokenPayload;
  } catch {
    reply.code(401).send({ error: 'Invalid or expired token' });
    return;
  }
  const found = store.data.users.find((u) => u.id === decoded.userId);
  if (!found) {
    reply.code(401).send({ error: 'User not found' });
    return;
  }
  // Role always comes from the store, so a demoted user loses rights immediately (not when the token expires).
  request.authUser = sanitizeUser(found);

  const wsId = targetWorkspaceId(request);
  if (wsId !== undefined) {
    if (!canAccessWorkspace(request.authUser, wsId)) {
      reply.code(404).send({ error: 'Workspace not found' });
      return;
    }
    if (getActiveRlsRulesForUser(wsId, request.authUser).length > 0) {
      const routeKey = `${request.method} ${request.routeOptions?.url ?? ''}`;
      if (!RLS_SAFE_ROUTES.has(routeKey)) {
        reply.code(403).send({ error: 'Row-level security restricts your access in this workspace; this feature is not available to you.' });
        return;
      }
    }
  }
}

export function requireRole(allowed: UserRole[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(request, reply);
    if (reply.sent) return;
    if (!request.authUser || !allowed.includes(request.authUser.role)) {
      reply.code(403).send({ error: 'Insufficient permissions for this action' });
    }
  };
}

// ============================================================================
// Rate limiting (in-memory, per process — put a shared limiter in front when running several replicas)
// ============================================================================

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: { windowMs: number; max: number }) {
  const buckets = new Map<string, Bucket>();
  let lastSweep = Date.now();
  return {
    /** Returns seconds until retry when the key is over its limit, otherwise 0 (and counts the hit). */
    hit(key: string): number {
      const now = Date.now();
      if (now - lastSweep > options.windowMs) {
        for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
        lastSweep = now;
      }
      const b = buckets.get(key);
      if (!b || b.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + options.windowMs });
        return 0;
      }
      b.count++;
      if (b.count > options.max) return Math.max(1, Math.ceil((b.resetAt - now) / 1000));
      return 0;
    },
    reset(key: string): void {
      buckets.delete(key);
    }
  };
}

export function rateLimitPreHandler(limiter: ReturnType<typeof createRateLimiter>, keyOf: (request: FastifyRequest) => string) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const retryAfter = limiter.hit(keyOf(request));
    if (retryAfter > 0) {
      reply.header('Retry-After', String(retryAfter));
      reply.code(429).send({ error: `Too many requests. Try again in ${retryAfter} seconds.` });
    }
  };
}
