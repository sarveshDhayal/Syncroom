import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { AppError } from '../middleware/errorHandler';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  sessionId: string;
  isSystemAdmin: boolean;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(
    {
      email: payload.email,
      sessionId: payload.sessionId,
      isSystemAdmin: payload.isSystemAdmin,
    },
    env.JWT_ACCESS_SECRET,
    {
      subject: payload.sub,
      expiresIn: env.JWT_ACCESS_TTL_SECONDS,
      issuer: 'syncroom-api',
      audience: 'syncroom-client',
    },
  );
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: 'syncroom-api',
      audience: 'syncroom-client',
    }) as jwt.JwtPayload;

    if (!decoded.sub || typeof decoded.sessionId !== 'string' || typeof decoded.email !== 'string') {
      throw new AppError(401, 'INVALID_TOKEN', 'Malformed access token');
    }

    return {
      sub: decoded.sub,
      email: decoded.email,
      sessionId: decoded.sessionId,
      isSystemAdmin: Boolean(decoded.isSystemAdmin),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
  }
}

export function generateOpaqueToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString('base64url');
  const hash = hashOpaqueToken(raw);
  return { raw, hash };
}

export function hashOpaqueToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}
