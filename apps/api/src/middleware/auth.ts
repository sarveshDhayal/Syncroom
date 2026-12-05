import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { isRedisReady, redis } from '../lib/redis';
import { verifyAccessToken } from '../lib/tokens';
import { AppError } from './errorHandler';

export interface AuthContext {
  userId: string;
  email: string;
  sessionId: string;
  isSystemAdmin: boolean;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export async function isSessionRevoked(sessionId: string): Promise<boolean> {
  if (isRedisReady()) {
    try {
      const [revoked, active] = await redis.mget(
        `syncroom:session:revoked:${sessionId}`,
        `syncroom:session:active:${sessionId}`,
      );
      if (revoked === '1') return true;
      if (active === '1') return false;
    } catch {
      // Fall through to DB check
    }
  }

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { revokedAt: true },
  });

  if (!session || session.revokedAt !== null) {
    return true;
  }

  if (isRedisReady()) {
    await redis.set(`syncroom:session:active:${sessionId}`, '1', 'EX', 60).catch(() => {});
  }

  return false;
}

export async function markSessionRevokedInCache(sessionId: string, ttlSeconds: number): Promise<void> {
  if (!isRedisReady()) return;
  await Promise.all([
    redis.del(`syncroom:session:active:${sessionId}`).catch(() => {}),
    redis.set(`syncroom:session:revoked:${sessionId}`, '1', 'EX', ttlSeconds).catch(() => {}),
  ]);
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing Bearer authorization token');
    }

    const token = header.slice('Bearer '.length).trim();
    const payload = verifyAccessToken(token);

    if (await isSessionRevoked(payload.sessionId)) {
      throw new AppError(401, 'SESSION_REVOKED', 'Session has been revoked');
    }

    req.auth = {
      userId: payload.sub,
      email: payload.email,
      sessionId: payload.sessionId,
      isSystemAdmin: payload.isSystemAdmin,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireSystemAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    return;
  }
  if (!req.auth.isSystemAdmin) {
    next(new AppError(403, 'FORBIDDEN', 'Operations admin access required'));
    return;
  }
  next();
}
