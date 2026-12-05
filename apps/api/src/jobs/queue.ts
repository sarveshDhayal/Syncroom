import { Queue, Worker } from 'bullmq';
import { logger } from '../lib/logger';
import { prisma } from '../lib/prisma';
import { createRedisClient } from '../lib/redis';

let maintenanceQueue: Queue | null = null;
let maintenanceWorker: Worker | null = null;

export function startBackgroundJobs(): void {
  if (maintenanceQueue) return;

  const queueConn = createRedisClient('bullmq-queue');
  const workerConn = createRedisClient('bullmq-worker');

  maintenanceQueue = new Queue('syncroom-maintenance', {
    connection: queueConn,
  });

  maintenanceWorker = new Worker(
    'syncroom-maintenance',
    async (job) => {
      if (job.name === 'cleanup-expired-tokens') {
        const deleted = await prisma.refreshToken.deleteMany({
          where: {
            expiresAt: { lt: new Date(Date.now() - 24 * 3600 * 1000) },
          },
        });
        logger.info({ deletedCount: deleted.count }, 'Cleaned up expired refresh tokens');
      }
    },
    { connection: workerConn },
  );

  maintenanceWorker.on('failed', (job, err) => {
    logger.warn({ jobName: job?.name, err: err.message }, 'Background job failed');
  });

  void maintenanceQueue
    .add(
      'cleanup-expired-tokens',
      {},
      {
        repeat: { every: 3600_000 },
        removeOnComplete: true,
        removeOnFail: 25,
      },
    )
    .catch((err) => logger.warn({ err }, 'Failed to schedule maintenance job'));
}

export async function stopBackgroundJobs(): Promise<void> {
  if (maintenanceWorker) {
    await maintenanceWorker.close().catch(() => {});
    maintenanceWorker = null;
  }
  if (maintenanceQueue) {
    await maintenanceQueue.close().catch(() => {});
    maintenanceQueue = null;
  }
}
