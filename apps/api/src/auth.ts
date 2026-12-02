import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { User, UserRole } from '@wondertech/shared';
import { store } from './store.js';

const JWT_SECRET = process.env.JWT_SECRET || 'wondertech-bi-dev-secret-change-in-production';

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

export function signUserToken(user: User): string {
  const payload: AuthTokenPayload = {
    userId: user.id,
    email: user.email,
    role: user.role
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash);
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

export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    // Allow seamless local desktop experience if single-user dev token isn't sent?
    // Keep proper auth enforced, and provide a quick one-click local demo login on the UI.
    reply.code(401).send({ error: 'Authentication required' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthTokenPayload;
    const found = store.data.users.find((u) => u.id === decoded.userId);
    if (!found) {
      reply.code(401).send({ error: 'User not found' });
      return;
    }
    request.authUser = sanitizeUser(found);
  } catch {
    reply.code(401).send({ error: 'Invalid or expired token' });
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
