import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';

function extractCookieValue(
  setCookieHeaders: string | string[] | undefined,
  name: string,
): string | null {
  if (!setCookieHeaders) return null;
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  for (const header of list) {
    if (header.startsWith(`${name}=`)) {
      return header.split(';')[0] ?? null;
    }
  }
  return null;
}

describe('Auth integration tests', () => {
  const app = createApp();
  const createdEmails: string[] = [];

  afterAll(async () => {
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({
        where: { email: { in: createdEmails } },
      });
    }
    await prisma.$disconnect();
    await redis.quit();
  });

  it('registers, logs in, rotates refresh token, detects reuse, and revokes sessions', async () => {
    const email = `auth-test-${Date.now()}@syncroom.dev`;
    createdEmails.push(email);

    // 1. Register
    const regRes = await request(app).post('/api/auth/register').send({
      email,
      name: 'Alice Engineer',
      password: 'Password123!',
    });
    expect(regRes.status).toBe(201);
    expect(regRes.body.accessToken).toBeTruthy();
    expect(regRes.body.user.email).toBe(email);
    const cookie1 = extractCookieValue(regRes.headers['set-cookie'], 'syncroom_refresh');
    expect(cookie1).toBeTruthy();

    // 2. Get /me
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${regRes.body.accessToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe(email);

    // 3. Rotate refresh token (cookie1 -> cookie2)
    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [cookie1!]);
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTruthy();
    const cookie2 = extractCookieValue(refreshRes.headers['set-cookie'], 'syncroom_refresh');
    expect(cookie2).toBeTruthy();
    expect(cookie2).not.toBe(cookie1);

    // 4. Replay old cookie1 -> triggers reuse detection and revokes the entire session
    const reuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [cookie1!]);
    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    // 5. Even the legitimate cookie2 is now revoked
    const afterReuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', [cookie2!]);
    expect(afterReuseRes.status).toBe(401);

    // 6. Existing access token for that revoked session is immediately rejected
    const revokedAccessRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${refreshRes.body.accessToken}`);
    expect(revokedAccessRes.status).toBe(401);

    // 7. Fresh login works
    const loginRes = await request(app).post('/api/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);
    const loginCookie = extractCookieValue(loginRes.headers['set-cookie'], 'syncroom_refresh');
    expect(loginCookie).toBeTruthy();

    // 8. List sessions & change password
    const login2Res = await request(app).post('/api/auth/login').send({
      email,
      password: 'Password123!',
    });
    expect(login2Res.status).toBe(200);

    const sessionsRes = await request(app)
      .get('/api/auth/sessions')
      .set('Authorization', `Bearer ${login2Res.body.accessToken}`);
    expect(sessionsRes.status).toBe(200);
    expect(sessionsRes.body.sessions.length).toBeGreaterThanOrEqual(2);

    const changePwRes = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${login2Res.body.accessToken}`)
      .send({
        currentPassword: 'Password123!',
        newPassword: 'NewPassword456!',
      });
    expect(changePwRes.status).toBe(200);
    expect(changePwRes.body.revokedOtherSessions).toBeGreaterThanOrEqual(1);

    // Old session access token should be revoked
    const oldSessionCheck = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);
    expect(oldSessionCheck.status).toBe(401);

    // Logout current session
    const login2Cookie = extractCookieValue(login2Res.headers['set-cookie'], 'syncroom_refresh');
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', [login2Cookie!]);
    expect(logoutRes.status).toBe(200);
  });

  it('blocks wrong password with 401 and duplicates on register with 409', async () => {
    const email = `auth-dup-${Date.now()}@syncroom.dev`;
    createdEmails.push(email);

    await request(app).post('/api/auth/register').send({
      email,
      name: 'Bob',
      password: 'Password123!',
    });

    const dup = await request(app).post('/api/auth/register').send({
      email,
      name: 'Bob',
      password: 'Password123!',
    });
    expect(dup.status).toBe(409);

    const wrongPw = await request(app).post('/api/auth/login').send({
      email,
      password: 'WrongPassword!',
    });
    expect(wrongPw.status).toBe(401);
  });
});
