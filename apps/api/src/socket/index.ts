import type http from 'http';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import {
  backfillRequestSchema,
  markReadSchema,
  PRESENCE_STATUSES,
  sendMessageSchema,
} from '@syncroom/shared';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { createRedisClient, isRedisReady, redis } from '../lib/redis';
import { verifyAccessToken } from '../lib/tokens';
import { recordMessageMetric } from '../metrics/prometheus';
import { isSessionRevoked } from '../middleware/auth';
import { consumeTokenBucket } from '../middleware/rateLimit';
import {
  advanceDeliveryState,
  assertChannelAccess,
  getBackfillMessages,
  markChannelRead,
  sendMessage,
} from '../services/messageService';
import { getUserWorkspaceIds, setUserPresence } from '../services/presenceService';
import { setIO } from './ioRef';

interface SocketUserData {
  userId: string;
  email: string;
  sessionId: string;
}

const channelJoinSchema = z.object({ channelId: z.string().uuid() });
const ackDeliveredSchema = z.object({ messageId: z.string().uuid() });
const typingSchema = z.object({ channelId: z.string().uuid() });
const presenceHeartbeatSchema = z.object({
  status: z.enum(PRESENCE_STATUSES).default('online'),
});
const socketMarkReadSchema = markReadSchema.extend({
  channelId: z.string().uuid(),
});

export interface SocketServerHandle {
  io: Server;
  close: () => Promise<void>;
}

export async function createSocketServer(httpServer: http.Server): Promise<SocketServerHandle> {
  const allowedOrigins = env.WEB_ORIGIN.split(',').map((o) => o.trim());

  const io = new Server(httpServer, {
    cors: {
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error('CORS blocked'));
      },
      credentials: true,
    },
    pingInterval: 15_000,
    pingTimeout: 10_000,
    maxHttpBufferSize: 100 * 1024, // 100 KB max per Socket.IO frame
    transports: ['websocket', 'polling'],
    destroyUpgrade: false,
  });

  let isClosing = false;

  const pubClient = createRedisClient('socket-adapter-pub');
  const subClient = createRedisClient('socket-adapter-sub');

  // Wait briefly for Redis adapter clients if Redis is available, without crashing startup if down
  let readyTimeout: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      Promise.all([
        new Promise<void>((resolve) =>
          pubClient.status === 'ready' ? resolve() : pubClient.once('ready', () => resolve()),
        ),
        new Promise<void>((resolve) =>
          subClient.status === 'ready' ? resolve() : subClient.once('ready', () => resolve()),
        ),
      ]),
      new Promise<void>((resolve) => {
        readyTimeout = setTimeout(resolve, 2000);
      }),
    ]);
    if (readyTimeout) clearTimeout(readyTimeout);
    io.adapter(createAdapter(pubClient, subClient));
    logger.info({ instanceId: env.INSTANCE_ID }, 'Socket.IO Redis adapter attached');
  } catch (err) {
    if (readyTimeout) clearTimeout(readyTimeout);
    logger.warn({ err }, 'Socket.IO Redis adapter setup deferred');
  }

  // Authenticate every socket handshake via JWT + session check
  io.use(async (socket, next) => {
    try {
      const authHeader = socket.handshake.headers.authorization;
      const rawToken =
        (typeof socket.handshake.auth?.token === 'string' && socket.handshake.auth.token) ||
        (authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : null);

      if (!rawToken) {
        next(new Error('UNAUTHORIZED: missing token'));
        return;
      }

      const payload = verifyAccessToken(rawToken);
      if (await isSessionRevoked(payload.sessionId)) {
        next(new Error('UNAUTHORIZED: session revoked'));
        return;
      }

      socket.data = {
        userId: payload.sub,
        email: payload.email,
        sessionId: payload.sessionId,
      } satisfies SocketUserData;

      next();
    } catch {
      next(new Error('UNAUTHORIZED: invalid token'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const user = socket.data as SocketUserData;
    logger.debug({ userId: user.userId, socketId: socket.id }, 'Socket connected');

    // Register all event handlers SYNCHRONOUSLY before any async room/presence setup
    socket.on('workspace:join', async (raw, ack) => {
      try {
        const { workspaceId } = z.object({ workspaceId: z.string().uuid() }).parse(raw);
        const ids = await getUserWorkspaceIds(user.userId);
        if (!ids.includes(workspaceId)) {
          ack?.({ ok: false, error: 'FORBIDDEN' });
          return;
        }
        await socket.join(`workspace:${workspaceId}`);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'INVALID_PAYLOAD' });
      }
    });

    socket.on('channel:join', async (raw, ack) => {
      try {
        const { channelId } = channelJoinSchema.parse(raw);
        await assertChannelAccess(user.userId, channelId);
        await socket.join(`channel:${channelId}`);
        ack?.({ ok: true, channelId });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'FORBIDDEN' });
      }
    });

    socket.on('channel:leave', async (raw, ack) => {
      try {
        const { channelId } = channelJoinSchema.parse(raw);
        await socket.leave(`channel:${channelId}`);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'INVALID_PAYLOAD' });
      }
    });

    socket.on('message:send', async (raw, ack) => {
      const startedAt = process.hrtime.bigint();
      try {
        const input = sendMessageSchema.parse(raw);

        // Per-connection/user flood protection in Redis
        const rl = await consumeTokenBucket(
          `syncroom:rl:msg:u:${user.userId}`,
          env.RATE_LIMIT_MSG_MAX,
          env.RATE_LIMIT_MSG_WINDOW_SEC,
        );
        if (!rl.allowed) {
          ack?.({ ok: false, error: 'RATE_LIMITED', retryAfterMs: rl.resetMs });
          return;
        }

        // Persist to Postgres BEFORE acknowledging or broadcasting
        const result = await sendMessage({
          userId: user.userId,
          channelId: input.channelId,
          clientMessageId: input.clientMessageId,
          content: input.content,
          parentId: input.parentId,
          attachmentIds: input.attachmentIds,
        });

        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
        recordMessageMetric(elapsedMs);

        if (!result.duplicate) {
          io.to(`channel:${input.channelId}`).emit('message:new', result.message);
        }

        ack?.({
          ok: true,
          duplicate: result.duplicate,
          deliveryState: 'ACCEPTED',
          message: result.message,
        });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'SEND_FAILED' });
      }
    });

    socket.on('message:ack_delivered', async (raw) => {
      try {
        const { messageId } = ackDeliveredSchema.parse(raw);
        const updated = await advanceDeliveryState(user.userId, messageId, 'DELIVERED');
        if (updated) {
          io.to(`channel:${updated.channelId}`).emit('message:state', updated);
        }
      } catch {
        // Ignore malformed ack frames
      }
    });

    socket.on('message:read', async (raw, ack) => {
      try {
        const input = socketMarkReadSchema.parse(raw);
        const receipt = await markChannelRead(user.userId, input.channelId, input.seq);
        io.to(`channel:${input.channelId}`).emit('channel:read_receipt', receipt);
        ack?.({ ok: true, receipt });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'READ_FAILED' });
      }
    });

    socket.on('backfill:request', async (raw, ack) => {
      try {
        const input = backfillRequestSchema.parse(raw);
        const channels = await getBackfillMessages(user.userId, input.channels);
        ack?.({ ok: true, channels });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'BACKFILL_FAILED' });
      }
    });

    socket.on('typing:start', async (raw) => {
      try {
        const { channelId } = typingSchema.parse(raw);
        await assertChannelAccess(user.userId, channelId);
        if (isRedisReady()) {
          await redis
            .set(`syncroom:typing:${channelId}:${user.userId}`, '1', 'EX', 5)
            .catch(() => {});
        }
        socket.to(`channel:${channelId}`).emit('typing:update', {
          channelId,
          userId: user.userId,
          isTyping: true,
        });
      } catch {
        // Ignore unauthorized typing events
      }
    });

    socket.on('typing:stop', async (raw) => {
      try {
        const { channelId } = typingSchema.parse(raw);
        await assertChannelAccess(user.userId, channelId);
        if (isRedisReady()) {
          await redis.del(`syncroom:typing:${channelId}:${user.userId}`).catch(() => {});
        }
        socket.to(`channel:${channelId}`).emit('typing:update', {
          channelId,
          userId: user.userId,
          isTyping: false,
        });
      } catch {
        // Ignore
      }
    });

    socket.on('presence:heartbeat', async (raw) => {
      try {
        const { status } = presenceHeartbeatSchema.parse(raw ?? {});
        const { entry, changed } = await setUserPresence(user.userId, status);
        if (changed) {
          const wids = await getUserWorkspaceIds(user.userId).catch(() => []);
          for (const wid of wids) {
            socket.to(`workspace:${wid}`).emit('presence:update', entry);
          }
        }
      } catch {
        // Ignore
      }
    });

    socket.on('disconnect', async () => {
      if (isClosing || pubClient.status !== 'ready') return;
      try {
        // Only mark offline if user has no other active sockets in their user room
        const remainingSockets = await io.in(`user:${user.userId}`).fetchSockets().catch(() => []);
        if (remainingSockets.length === 0 && !isClosing && pubClient.status === 'ready') {
          const { entry, changed } = await setUserPresence(user.userId, 'offline');
          if (changed) {
            const wids = await getUserWorkspaceIds(user.userId).catch(() => []);
            for (const wid of wids) {
              io.to(`workspace:${wid}`).emit('presence:update', entry);
            }
          }
        }
      } catch {
        // Ignore errors during server shutdown or Redis disconnect
      }
    });

    // Perform async room joins and initial presence announcement after handlers are attached
    void (async () => {
      try {
        await socket.join(`user:${user.userId}`);
        const workspaceIds = await getUserWorkspaceIds(user.userId).catch(() => []);
        for (const wid of workspaceIds) {
          await socket.join(`workspace:${wid}`);
        }
        const { entry, changed } = await setUserPresence(user.userId, 'online');
        if (changed) {
          for (const wid of workspaceIds) {
            socket.to(`workspace:${wid}`).emit('presence:update', entry);
          }
        }
      } catch {
        // Ignore if socket disconnected before setup completed
      }
    })();
  });

  setIO(io);

  return {
    io,
    async close() {
      isClosing = true;
      setIO(null);
      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });
      await new Promise((r) => setTimeout(r, 25));
      await Promise.all([pubClient.quit().catch(() => {}), subClient.quit().catch(() => {})]);
    },
  };
}
