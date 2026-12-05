import { redis } from '../../src/lib/redis';
import { generateOpaqueToken, hashOpaqueToken, signAccessToken, verifyAccessToken } from '../../src/lib/tokens';
import { consumeTokenBucket } from '../../src/middleware/rateLimit';

describe('Auth & Rate Limit unit tests', () => {
  afterAll(async () => {
    await redis.quit();
  });

  it('signs and verifies access JWT tokens', () => {
    const token = signAccessToken({
      sub: '00000000-0000-0000-0000-000000000001',
      email: 'alice@syncroom.dev',
      sessionId: '00000000-0000-0000-0000-000000000002',
      isSystemAdmin: false,
    });

    const decoded = verifyAccessToken(token);
    expect(decoded.sub).toBe('00000000-0000-0000-0000-000000000001');
    expect(decoded.email).toBe('alice@syncroom.dev');
    expect(decoded.sessionId).toBe('00000000-0000-0000-0000-000000000002');
    expect(decoded.isSystemAdmin).toBe(false);
  });

  it('rejects tampered JWT tokens', () => {
    const token = signAccessToken({
      sub: 'user-1',
      email: 'alice@syncroom.dev',
      sessionId: 'session-1',
      isSystemAdmin: false,
    });
    const tampered = `${token.slice(0, -4)}abcd`;
    expect(() => verifyAccessToken(tampered)).toThrow();
  });

  it('generates opaque tokens with deterministic SHA-256 hashes', () => {
    const { raw, hash } = generateOpaqueToken();
    expect(raw.length).toBeGreaterThanOrEqual(32);
    expect(hash).toBe(hashOpaqueToken(raw));
    expect(hash).not.toBe(raw);
  });

  it('enforces token bucket rate limits in Redis', async () => {
    const key = `syncroom:rl:unit:${Date.now()}`;
    await redis.del(key);

    const first = await consumeTokenBucket(key, 2, 60);
    const second = await consumeTokenBucket(key, 2, 60);
    const third = await consumeTokenBucket(key, 2, 60);

    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);
    expect(third.allowed).toBe(false);
    expect(third.resetMs).toBeGreaterThan(0);

    await redis.del(key);
  });
});
