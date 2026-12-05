import type { PresenceEntry, PresenceStatus } from '@syncroom/shared';
import { prisma } from '../lib/prisma';
import { isRedisReady, redis } from '../lib/redis';

const PRESENCE_TTL_SECONDS = 45;

function presenceKey(userId: string): string {
  return `syncroom:presence:user:${userId}`;
}

export async function setUserPresence(
  userId: string,
  status: PresenceStatus,
): Promise<{ entry: PresenceEntry; changed: boolean }> {
  const entry: PresenceEntry = {
    userId,
    status,
    lastSeenAt: new Date().toISOString(),
  };

  let changed = true;

  if (isRedisReady()) {
    const key = presenceKey(userId);
    if (status === 'offline') {
      const deleted = await redis.del(key).catch(() => 0);
      changed = deleted > 0;
    } else {
      const prevRaw = await redis.get(key).catch(() => null);
      if (prevRaw) {
        try {
          const prev = JSON.parse(prevRaw) as PresenceEntry;
          changed = prev.status !== status;
        } catch {
          changed = true;
        }
      }
      await redis.set(key, JSON.stringify(entry), 'EX', PRESENCE_TTL_SECONDS).catch(() => {});
    }
  }

  return { entry, changed };
}

export async function getWorkspacePresence(workspaceId: string): Promise<PresenceEntry[]> {
  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId },
    select: { userId: true },
  });

  if (members.length === 0) return [];
  if (!isRedisReady()) {
    return members.map((m) => ({
      userId: m.userId,
      status: 'offline',
      lastSeenAt: new Date(0).toISOString(),
    }));
  }

  const keys = members.map((m) => presenceKey(m.userId));
  const values = await redis.mget(...keys).catch(() => keys.map(() => null));

  return members.map((m, idx) => {
    const raw = values[idx];
    if (!raw) {
      return {
        userId: m.userId,
        status: 'offline' as PresenceStatus,
        lastSeenAt: new Date(0).toISOString(),
      };
    }
    try {
      return JSON.parse(raw) as PresenceEntry;
    } catch {
      return {
        userId: m.userId,
        status: 'offline' as PresenceStatus,
        lastSeenAt: new Date(0).toISOString(),
      };
    }
  });
}

export async function getUserWorkspaceIds(userId: string): Promise<string[]> {
  const rows = await prisma.workspaceMember.findMany({
    where: { userId },
    select: { workspaceId: true },
  });
  return rows.map((r) => r.workspaceId);
}
