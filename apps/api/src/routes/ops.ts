import { Router } from 'express';
import type { OpsSnapshot } from '@syncroom/shared';
import { env } from '../config/env';
import { checkDatabaseHealth, prisma } from '../lib/prisma';
import { checkRedisHealth, isRedisReady, redis } from '../lib/redis';
import { getLocalLatencyStats } from '../metrics/prometheus';
import { requireAuth, requireSystemAdmin } from '../middleware/auth';
import { getRateLimitHits } from '../middleware/rateLimit';
import { getIO } from '../socket/ioRef';

interface InstanceMetricPayload {
  instanceId: string;
  connections: number;
  messagesPerSecond: number;
  p50: number;
  p95: number;
  p99: number;
  sampleCount: number;
  errorRate: number;
}

export const opsRouter = Router();

opsRouter.use(requireAuth, requireSystemAdmin);

opsRouter.get('/snapshot', async (_req, res, next) => {
  try {
    const [postgresUp, redisUp, activeWorkspaces, topChannelsRaw] = await Promise.all([
      checkDatabaseHealth(),
      checkRedisHealth(),
      prisma.workspace.count(),
      prisma.channel.findMany({
        where: { type: { not: 'DM' } },
        select: {
          id: true,
          name: true,
          workspace: { select: { name: true } },
          _count: { select: { messages: true } },
        },
        orderBy: { messages: { _count: 'desc' } },
        take: 8,
      }),
    ]);

    const connectedClientsByInstance: Record<string, number> = {};
    const localStats = getLocalLatencyStats();
    const localConnections = getIO()?.engine.clientsCount ?? 0;

    let messagesPerSecond = localStats.messagesPerSecond;
    let p50 = localStats.p50;
    let p95 = localStats.p95;
    let p99 = localStats.p99;
    let sampleCount = localStats.sampleCount;
    let errorRate = localStats.errorRate;
    let rateLimitHits = getRateLimitHits();

    if (isRedisReady()) {
      const keys = await redis.keys('syncroom:ops:instance:*').catch(() => []);
      if (keys.length > 0) {
        const rawList = await redis.mget(...keys).catch(() => []);
        const parsed: InstanceMetricPayload[] = [];
        for (const item of rawList) {
          if (!item) continue;
          try {
            parsed.push(JSON.parse(item) as InstanceMetricPayload);
          } catch {
            // ignore
          }
        }
        if (parsed.length > 0) {
          messagesPerSecond = 0;
          let totalSamples = 0;
          let weightedP50 = 0;
          let weightedP95 = 0;
          let weightedP99 = 0;
          let maxErrorRate = 0;

          for (const inst of parsed) {
            connectedClientsByInstance[inst.instanceId] = inst.connections;
            messagesPerSecond += inst.messagesPerSecond;
            totalSamples += inst.sampleCount;
            weightedP50 += inst.p50 * Math.max(inst.sampleCount, 1);
            weightedP95 = Math.max(weightedP95, inst.p95);
            weightedP99 = Math.max(weightedP99, inst.p99);
            maxErrorRate = Math.max(maxErrorRate, inst.errorRate);
          }

          const weightDiv = parsed.reduce((acc, i) => acc + Math.max(i.sampleCount, 1), 0);
          p50 = Number((weightedP50 / Math.max(weightDiv, 1)).toFixed(2));
          p95 = Number(weightedP95.toFixed(2));
          p99 = Number(weightedP99.toFixed(2));
          sampleCount = totalSamples;
          errorRate = maxErrorRate;
          messagesPerSecond = Number(messagesPerSecond.toFixed(2));
        }
      }

      const redisHits = await redis.get('syncroom:metrics:rate_limit_hits').catch(() => null);
      if (redisHits) {
        rateLimitHits = Math.max(rateLimitHits, Number(redisHits) || 0);
      }
    }

    if (!(env.INSTANCE_ID in connectedClientsByInstance)) {
      connectedClientsByInstance[env.INSTANCE_ID] = localConnections;
    }

    const connectedClientsTotal = Object.values(connectedClientsByInstance).reduce(
      (sum, c) => sum + c,
      0,
    );

    const snapshot: OpsSnapshot = {
      timestamp: new Date().toISOString(),
      instanceId: env.INSTANCE_ID,
      connectedClientsTotal,
      connectedClientsByInstance,
      messagesPerSecond,
      deliveryLatencyMs: { p50, p95, p99, sampleCount },
      errorRate,
      rateLimitHits,
      health: {
        postgres: postgresUp ? 'up' : 'down',
        redis: redisUp ? 'up' : 'down',
      },
      activeWorkspaces,
      topChannels: topChannelsRaw.map((c) => ({
        channelId: c.id,
        channelName: c.name,
        workspaceName: c.workspace.name,
        messageCount: c._count.messages,
      })),
    };

    res.status(200).json(snapshot);
  } catch (err) {
    next(err);
  }
});
