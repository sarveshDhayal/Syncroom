import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';

describe('Operations & Metrics integration tests', () => {
  const app = createApp();
  const createdEmails: string[] = [];

  afterAll(async () => {
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    }
    await prisma.$disconnect();
    await redis.quit();
  });

  it('blocks non-admin users from /api/ops/snapshot, allows system admins, and exposes Prometheus /metrics', async () => {
    const memberEmail = `ops-member-${Date.now()}@syncroom.dev`;
    const adminEmail = `ops-admin-${Date.now()}@syncroom.dev`;
    createdEmails.push(memberEmail, adminEmail);

    const memberReg = await request(app).post('/api/auth/register').send({
      email: memberEmail,
      name: 'Regular Member',
      password: 'Password123!',
    });

    const memberRes = await request(app)
      .get('/api/ops/snapshot')
      .set('Authorization', `Bearer ${memberReg.body.accessToken}`);
    expect(memberRes.status).toBe(403);

    await request(app).post('/api/auth/register').send({
      email: adminEmail,
      name: 'Ops Admin',
      password: 'Password123!',
    });
    await prisma.user.update({
      where: { email: adminEmail },
      data: { isSystemAdmin: true },
    });

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: adminEmail,
      password: 'Password123!',
    });

    const opsRes = await request(app)
      .get('/api/ops/snapshot')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`);
    expect(opsRes.status).toBe(200);
    expect(opsRes.body.health.postgres).toBe('up');
    expect(opsRes.body.health.redis).toBe('up');
    expect(typeof opsRes.body.connectedClientsTotal).toBe('number');

    const metricsRes = await request(app).get('/metrics');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.text).toContain('syncroom_ws_connections');
    expect(metricsRes.text).toContain('syncroom_messages_persisted_total');
  });
});
