import Redis from 'ioredis';
import { env } from '../config/env';
import { logger } from './logger';

let redisConnected = false;

export function createRedisClient(role: string): Redis {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy(times) {
      const delay = Math.min(times * 100, 3000);
      return delay;
    },
  });

  client.on('ready', () => {
    if (role === 'primary') {
      redisConnected = true;
    }
    logger.info({ role }, 'Redis client ready');
  });

  client.on('error', (err) => {
    if (role === 'primary') {
      redisConnected = false;
    }
    logger.warn({ role, err: err.message }, 'Redis client error');
  });

  client.on('close', () => {
    if (role === 'primary') {
      redisConnected = false;
    }
    logger.warn({ role }, 'Redis connection closed');
  });

  return client;
}

export const redis = createRedisClient('primary');

export function isRedisReady(): boolean {
  return redisConnected && redis.status === 'ready';
}

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const res = await redis.ping();
    return res === 'PONG';
  } catch {
    return false;
  }
}
