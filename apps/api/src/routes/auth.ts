import argon2 from 'argon2';
import { Router } from 'express';
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  updateProfileSchema,
} from '@syncroom/shared';
import { env } from '../config/env';
import { recordAuditLog } from '../lib/audit';
import { parseUuidParam } from '../lib/params';
import { prisma } from '../lib/prisma';
import { generateOpaqueToken, hashOpaqueToken, signAccessToken } from '../lib/tokens';
import { markSessionRevokedInCache, requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { createRateLimiter } from '../middleware/rateLimit';

export const REFRESH_COOKIE_NAME = 'syncroom_refresh';

function setRefreshCookie(res: import('express').Response, rawToken: string): void {
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/auth',
    maxAge: env.JWT_REFRESH_TTL_SECONDS * 1000,
  });
}

function clearRefreshCookie(res: import('express').Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/auth',
  });
}

function serializeUser(user: {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  isSystemAdmin: boolean;
  createdAt: Date;
}) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    isSystemAdmin: user.isSystemAdmin,
    createdAt: user.createdAt.toISOString(),
  };
}

export const authRouter = Router();

const authRateLimiter = createRateLimiter({
  name: 'auth',
  max: env.RATE_LIMIT_AUTH_MAX,
  windowSeconds: env.RATE_LIMIT_AUTH_WINDOW_SEC,
  keyBy: 'ip',
});

authRouter.post('/register', authRateLimiter, async (req, res, next) => {
  try {
    const input = registerSchema.parse(req.body);

    const existing = await prisma.user.findUnique({ where: { email: input.email } });
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    const { raw: rawRefresh, hash: refreshHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_SECONDS * 1000);
    const ipAddress = req.ip || req.socket.remoteAddress || null;
    const userAgent = req.headers['user-agent']?.slice(0, 255) || null;

    const { user, session } = await prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          email: input.email,
          name: input.name,
          passwordHash,
        },
      });

      const createdSession = await tx.session.create({
        data: {
          userId: createdUser.id,
          ipAddress,
          userAgent,
        },
      });

      await tx.refreshToken.create({
        data: {
          sessionId: createdSession.id,
          tokenHash: refreshHash,
          expiresAt,
        },
      });

      await recordAuditLog(
        {
          actorId: createdUser.id,
          action: 'auth.register',
          targetType: 'user',
          targetId: createdUser.id,
          ipAddress,
        },
        tx,
      );

      return { user: createdUser, session: createdSession };
    });

    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      sessionId: session.id,
      isSystemAdmin: user.isSystemAdmin,
    });

    setRefreshCookie(res, rawRefresh);

    res.status(201).json({
      user: serializeUser(user),
      accessToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authRateLimiter, async (req, res, next) => {
  try {
    const input = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: input.email } });

    if (!user) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const valid = await argon2.verify(user.passwordHash, input.password);
    if (!valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const { raw: rawRefresh, hash: refreshHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_SECONDS * 1000);
    const ipAddress = req.ip || req.socket.remoteAddress || null;
    const userAgent = req.headers['user-agent']?.slice(0, 255) || null;

    const session = await prisma.$transaction(async (tx) => {
      const createdSession = await tx.session.create({
        data: {
          userId: user.id,
          ipAddress,
          userAgent,
        },
      });

      await tx.refreshToken.create({
        data: {
          sessionId: createdSession.id,
          tokenHash: refreshHash,
          expiresAt,
        },
      });

      await recordAuditLog(
        {
          actorId: user.id,
          action: 'auth.login',
          targetType: 'session',
          targetId: createdSession.id,
          ipAddress,
        },
        tx,
      );

      return createdSession;
    });

    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      sessionId: session.id,
      isSystemAdmin: user.isSystemAdmin,
    });

    setRefreshCookie(res, rawRefresh);

    res.status(200).json({
      user: serializeUser(user),
      accessToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', authRateLimiter, async (req, res, next) => {
  try {
    const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      throw new AppError(401, 'MISSING_REFRESH_TOKEN', 'Refresh token cookie is required');
    }

    const tokenHash = hashOpaqueToken(rawToken);
    const existing = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        session: {
          include: { user: true },
        },
      },
    });

    if (!existing) {
      clearRefreshCookie(res);
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid');
    }

    const ipAddress = req.ip || req.socket.remoteAddress || null;

    // Reuse detection: token was already rotated/revoked or its parent session was revoked
    if (existing.revokedAt !== null || existing.session.revokedAt !== null) {
      const now = new Date();
      await prisma.$transaction(async (tx) => {
        await tx.session.update({
          where: { id: existing.sessionId },
          data: { revokedAt: existing.session.revokedAt ?? now },
        });
        await tx.refreshToken.updateMany({
          where: { sessionId: existing.sessionId, revokedAt: null },
          data: { revokedAt: now },
        });
        await recordAuditLog(
          {
            actorId: existing.session.userId,
            action: 'auth.refresh_reuse_detected',
            targetType: 'session',
            targetId: existing.sessionId,
            metadata: { tokenId: existing.id },
            ipAddress,
          },
          tx,
        );
      });

      await markSessionRevokedInCache(existing.sessionId, env.JWT_ACCESS_TTL_SECONDS);
      clearRefreshCookie(res);
      throw new AppError(
        401,
        'TOKEN_REUSE_DETECTED',
        'Refresh token reuse detected; session revoked',
      );
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      await prisma.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });
      clearRefreshCookie(res);
      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh token has expired');
    }

    const { raw: nextRaw, hash: nextHash } = generateOpaqueToken();
    const nextExpiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_SECONDS * 1000);
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      const created = await tx.refreshToken.create({
        data: {
          sessionId: existing.sessionId,
          tokenHash: nextHash,
          expiresAt: nextExpiresAt,
        },
      });

      await tx.refreshToken.update({
        where: { id: existing.id },
        data: {
          revokedAt: now,
          replacedById: created.id,
        },
      });

      await tx.session.update({
        where: { id: existing.sessionId },
        data: { lastActiveAt: now },
      });
    });

    const user = existing.session.user;
    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      sessionId: existing.sessionId,
      isSystemAdmin: user.isSystemAdmin,
    });

    setRefreshCookie(res, nextRaw);

    res.status(200).json({
      user: serializeUser(user),
      accessToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (typeof rawToken === 'string' && rawToken.length > 0) {
      const tokenHash = hashOpaqueToken(rawToken);
      const token = await prisma.refreshToken.findUnique({ where: { tokenHash } });
      if (token) {
        const now = new Date();
        await prisma.$transaction([
          prisma.session.update({
            where: { id: token.sessionId },
            data: { revokedAt: now },
          }),
          prisma.refreshToken.updateMany({
            where: { sessionId: token.sessionId, revokedAt: null },
            data: { revokedAt: now },
          }),
        ]);
        await markSessionRevokedInCache(token.sessionId, env.JWT_ACCESS_TTL_SECONDS);
      }
    }

    clearRefreshCookie(res);
    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.auth!.userId } });
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }
    res.status(200).json({ user: serializeUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.patch('/me', requireAuth, async (req, res, next) => {
  try {
    const input = updateProfileSchema.parse(req.body);
    const user = await prisma.user.update({
      where: { id: req.auth!.userId },
      data: {
        name: input.name,
        avatarUrl: input.avatarUrl,
      },
    });
    res.status(200).json({ user: serializeUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/change-password', requireAuth, async (req, res, next) => {
  try {
    const input = changePasswordSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.auth!.userId } });
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }

    const valid = await argon2.verify(user.passwordHash, input.currentPassword);
    if (!valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
    }

    const newHash = await argon2.hash(input.newPassword, { type: argon2.argon2id });
    const now = new Date();
    const otherSessions = await prisma.session.findMany({
      where: {
        userId: user.id,
        id: { not: req.auth!.sessionId },
        revokedAt: null,
      },
      select: { id: true },
    });

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash: newHash },
      });

      if (otherSessions.length > 0) {
        const ids = otherSessions.map((s) => s.id);
        await tx.session.updateMany({
          where: { id: { in: ids } },
          data: { revokedAt: now },
        });
        await tx.refreshToken.updateMany({
          where: { sessionId: { in: ids }, revokedAt: null },
          data: { revokedAt: now },
        });
      }

      await recordAuditLog(
        {
          actorId: user.id,
          action: 'auth.change_password',
          targetType: 'user',
          targetId: user.id,
          metadata: { revokedOtherSessions: otherSessions.length },
          ipAddress: req.ip || null,
        },
        tx,
      );
    });

    await Promise.all(
      otherSessions.map((s) => markSessionRevokedInCache(s.id, env.JWT_ACCESS_TTL_SECONDS)),
    );

    res.status(200).json({ success: true, revokedOtherSessions: otherSessions.length });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/sessions', requireAuth, async (req, res, next) => {
  try {
    const sessions = await prisma.session.findMany({
      where: { userId: req.auth!.userId },
      orderBy: { lastActiveAt: 'desc' },
      take: 25,
    });

    res.status(200).json({
      sessions: sessions.map((s) => ({
        id: s.id,
        userAgent: s.userAgent,
        ipAddress: s.ipAddress,
        revokedAt: s.revokedAt?.toISOString() ?? null,
        createdAt: s.createdAt.toISOString(),
        lastActiveAt: s.lastActiveAt.toISOString(),
        current: s.id === req.auth!.sessionId,
      })),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.delete('/sessions/:sessionId', requireAuth, async (req, res, next) => {
  try {
    const sessionId = parseUuidParam(req.params.sessionId, 'sessionId');
    const session = await prisma.session.findUnique({ where: { id: sessionId } });
    if (!session || session.userId !== req.auth!.userId) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Session not found');
    }

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.session.update({
        where: { id: sessionId },
        data: { revokedAt: session.revokedAt ?? now },
      });
      await tx.refreshToken.updateMany({
        where: { sessionId, revokedAt: null },
        data: { revokedAt: now },
      });
      await recordAuditLog(
        {
          actorId: req.auth!.userId,
          action: 'auth.session_revoked',
          targetType: 'session',
          targetId: sessionId,
          ipAddress: req.ip || null,
        },
        tx,
      );
    });

    await markSessionRevokedInCache(sessionId, env.JWT_ACCESS_TTL_SECONDS);

    if (sessionId === req.auth!.sessionId) {
      clearRefreshCookie(res);
    }

    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});
