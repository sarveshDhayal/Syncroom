import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';

describe('Health endpoints', () => {
  const app = createApp();

  afterAll(async () => {
    await prisma.$disconnect();
    await redis.quit();
  });

  it('GET /healthz returns 200 ok', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('syncroom-api');
  });

  it('GET /readyz returns 200 ready when Postgres and Redis are up', async () => {
    const res = await request(app).get('/readyz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    expect(res.body.checks.postgres).toBe('up');
    expect(res.body.checks.redis).toBe('up');
  });
});
