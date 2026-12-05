import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { logger } from './lib/logger';
import { openApiSpec } from './lib/swagger';
import { httpRequestsTotal, metricsRegistry, recordHttpMetric } from './metrics/prometheus';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { createRateLimiter } from './middleware/rateLimit';
import { requestIdMiddleware } from './middleware/requestId';
import { attachmentsRouter } from './routes/attachments';
import { authRouter } from './routes/auth';
import { channelsRouter } from './routes/channels';
import { documentsRouter } from './routes/documents';
import { healthRouter } from './routes/health';
import { opsRouter } from './routes/ops';
import { tasksRouter } from './routes/tasks';
import { workspacesRouter } from './routes/workspaces';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);

  app.use(
    pinoHttp({
      logger,
      customProps: (req) => ({
        requestId: req.requestId,
        instanceId: env.INSTANCE_ID,
      }),
      autoLogging: {
        ignore: (req) => req.url === '/healthz' || req.url === '/metrics',
      },
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: false,
    }),
  );

  const allowedOrigins = env.WEB_ORIGIN.split(',').map((o) => o.trim());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error('Not allowed by CORS'));
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(cookieParser());

  app.use((req, res, next) => {
    res.on('finish', () => {
      if (req.path !== '/healthz' && req.path !== '/metrics') {
        const route = req.route?.path ? String(req.route.path) : req.path;
        httpRequestsTotal.inc({
          method: req.method,
          route,
          status: String(res.statusCode),
        });
        recordHttpMetric(res.statusCode);
      }
    });
    next();
  });

  app.use(healthRouter);
  app.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', metricsRegistry.contentType);
    res.send(await metricsRegistry.metrics());
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
  app.get('/api/docs.json', (_req, res) => res.json(openApiSpec));

  const apiLimiter = createRateLimiter({
    name: 'api',
    max: env.RATE_LIMIT_API_MAX,
    windowSeconds: env.RATE_LIMIT_API_WINDOW_SEC,
    keyBy: 'userOrIp',
  });

  app.use('/api', apiLimiter);
  app.use('/api/auth', authRouter);
  app.use('/api/workspaces', workspacesRouter);
  app.use('/api', channelsRouter);
  app.use('/api', attachmentsRouter);
  app.use('/api', documentsRouter);
  app.use('/api', tasksRouter);
  app.use('/api/ops', opsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
