import { Router } from 'express';
import { env } from '../config/env';
import { checkDatabaseHealth } from '../lib/prisma';
import { checkRedisHealth } from '../lib/redis';

export const healthRouter = Router();

let shuttingDown = false;

export function setShuttingDown(value: boolean): void {
  shuttingDown = value;
}

healthRouter.get('/healthz', (_req, res) => {
  if (shuttingDown) {
    res.status(503).json({
      status: 'shutting_down',
      service: 'syncroom-api',
      instanceId: env.INSTANCE_ID,
    });
    return;
  }

  res.status(200).json({
    status: 'ok',
    service: 'syncroom-api',
    instanceId: env.INSTANCE_ID,
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

healthRouter.get('/readyz', async (_req, res) => {
  if (shuttingDown) {
    res.status(503).json({
      status: 'shutting_down',
      instanceId: env.INSTANCE_ID,
      checks: { postgres: 'down', redis: 'down' },
    });
    return;
  }

  const [postgresOk, redisOk] = await Promise.all([checkDatabaseHealth(), checkRedisHealth()]);
  const allReady = postgresOk && redisOk;

  res.status(allReady ? 200 : 503).json({
    status: allReady ? 'ready' : 'degraded',
    service: 'syncroom-api',
    instanceId: env.INSTANCE_ID,
    checks: {
      postgres: postgresOk ? 'up' : 'down',
      redis: redisOk ? 'up' : 'down',
    },
  });
});
