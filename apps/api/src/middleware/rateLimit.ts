import type { NextFunction, Request, Response } from 'express';
import { logger } from '../lib/logger';
import { isRedisReady, redis } from '../lib/redis';
import { verifyAccessToken } from '../lib/tokens';

// Atomic Redis token-bucket Lua script.
// KEYS[1]: bucket key
// ARGV[1]: capacity (max tokens)
// ARGV[2]: refill rate (tokens per millisecond)
// ARGV[3]: current timestamp in ms
// ARGV[4]: ttl in seconds
const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])

local data = redis.call("HMGET", key, "tokens", "last_refill")
local tokens = tonumber(data[1])
local last_refill = tonumber(data[2])

if tokens == nil then
  tokens = capacity
  last_refill = now
else
  local elapsed = math.max(0, now - last_refill)
  tokens = math.min(capacity, tokens + elapsed * rate)
  last_refill = now
end

local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end

redis.call("HMSET", key, "tokens", tokens, "last_refill", last_refill)
redis.call("EXPIRE", key, ttl)

local reset_ms = 0
if allowed == 0 then
  reset_ms = math.ceil((1 - tokens) / rate)
end

return { allowed, math.floor(tokens), reset_ms }
`;

export interface TokenBucketResult {
  allowed: boolean;
  remaining: number;
  resetMs: number;
}

let rateLimitHitCount = 0;

export function getRateLimitHits(): number {
  return rateLimitHitCount;
}

export async function consumeTokenBucket(
  bucketKey: string,
  capacity: number,
  windowSeconds: number,
): Promise<TokenBucketResult> {
  if (!isRedisReady()) {
    // Graceful degradation if Redis is temporarily unavailable
    return { allowed: true, remaining: capacity, resetMs: 0 };
  }

  const ratePerMs = capacity / (windowSeconds * 1000);
  const now = Date.now();
  const ttl = Math.max(windowSeconds * 2, 10);

  try {
    const result = (await redis.eval(
      TOKEN_BUCKET_LUA,
      1,
      bucketKey,
      String(capacity),
      String(ratePerMs),
      String(now),
      String(ttl),
    )) as [number, number, number];

    const allowed = result[0] === 1;
    if (!allowed) {
      rateLimitHitCount += 1;
      await redis.incr('syncroom:metrics:rate_limit_hits').catch(() => {});
    }

    return {
      allowed,
      remaining: Math.max(0, result[1]),
      resetMs: Math.max(0, result[2]),
    };
  } catch (err) {
    logger.warn({ err, bucketKey }, 'Rate limit Redis eval failed; failing open');
    return { allowed: true, remaining: capacity, resetMs: 0 };
  }
}

export interface RateLimitOptions {
  name: string;
  max: number;
  windowSeconds: number;
  keyBy?: 'ip' | 'userOrIp';
}

export function createRateLimiter(options: RateLimitOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let userId = req.auth?.userId;
    if (!userId && options.keyBy === 'userOrIp') {
      const header = req.headers.authorization;
      if (header?.startsWith('Bearer ')) {
        try {
          userId = verifyAccessToken(header.slice('Bearer '.length).trim()).sub;
        } catch {
          // Fall back to IP key if token is absent or invalid
        }
      }
    }
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const subject = options.keyBy === 'userOrIp' && userId ? `u:${userId}` : `ip:${ip}`;
    const key = `syncroom:rl:${options.name}:${subject}`;

    const result = await consumeTokenBucket(key, options.max, options.windowSeconds);

    res.setHeader('X-RateLimit-Limit', String(options.max));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((Date.now() + result.resetMs) / 1000)));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.resetMs / 1000))));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please slow down.',
        },
        requestId: req.requestId,
      });
      return;
    }

    next();
  };
}
