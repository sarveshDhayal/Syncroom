import http from 'http';
import { createApp } from './app';
import { env } from './config/env';
import { startBackgroundJobs, stopBackgroundJobs } from './jobs/queue';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { redis } from './lib/redis';
import { startInstanceMetricsPublisher, stopInstanceMetricsPublisher } from './metrics/prometheus';
import { setShuttingDown } from './routes/health';
import { createSocketServer } from './socket';
import { createYjsServer } from './yjs/yjsServer';

async function bootstrap() {
  const app = createApp();
  const server = http.createServer(app);
  const yjsHandle = await createYjsServer(server);
  const socketHandle = await createSocketServer(server);

  startInstanceMetricsPublisher(() => socketHandle.io.engine.clientsCount);
  startBackgroundJobs();

  server.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, instanceId: env.INSTANCE_ID, env: env.NODE_ENV },
      'Syncroom API server listening',
    );
  });

  let isClosing = false;
  const shutdown = async (signal: string) => {
    if (isClosing) return;
    isClosing = true;
    setShuttingDown(true);
    logger.info({ signal, instanceId: env.INSTANCE_ID }, 'Graceful shutdown initiated');

    const forceTimer = setTimeout(() => {
      logger.error('Forced exit after shutdown timeout');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    try {
      stopInstanceMetricsPublisher();
      await stopBackgroundJobs();
      await yjsHandle.close();
      await socketHandle.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await prisma.$disconnect();
      await redis.quit();
      logger.info('Sockets, Yjs rooms, background jobs, database, and Redis connections closed');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during shutdown cleanup');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.fatal({ err }, 'Failed to start Syncroom API');
  process.exit(1);
});
