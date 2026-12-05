import { io, type Socket } from 'socket.io-client';
import type { MessagePayload, PresenceEntry } from '@syncroom/shared';
import { WS_BASE_URL } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';

let socketInstance: Socket | null = null;
let currentToken: string | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let networkListenersAttached = false;

export function getSocket(): Socket | null {
  return socketInstance;
}

export function disconnectSocket(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
  currentToken = null;
  useWorkspaceStore.getState().setConnectionState('offline');
}

export function ensureSocketConnected(
  onBackfillMessages?: (channels: Record<string, MessagePayload[]>) => void,
): Socket | null {
  const token = useAuthStore.getState().accessToken;
  if (!token) return null;

  if (socketInstance && currentToken === token) {
    return socketInstance;
  }

  if (socketInstance) {
    disconnectSocket();
  }

  currentToken = token;
  useWorkspaceStore.getState().setConnectionState('reconnecting');

  const socket = io(WS_BASE_URL, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
  });

  socket.on('connect', () => {
    const store = useWorkspaceStore.getState();
    store.setConnectionState('connected');

    // Rejoin tracked channels & request backfill for missed messages
    const seqEntries = Object.entries(store.lastSeenSeqByChannel);
    if (seqEntries.length > 0) {
      for (const [channelId] of seqEntries) {
        socket.emit('channel:join', { channelId });
      }
      socket.emit(
        'backfill:request',
        {
          channels: seqEntries.map(([channelId, lastSeenSeq]) => ({
            channelId,
            lastSeenSeq,
          })),
        },
        (ack: { ok: boolean; channels?: Record<string, MessagePayload[]> }) => {
          if (ack?.ok && ack.channels) {
            onBackfillMessages?.(ack.channels);
          }
        },
      );
    }

    // Flush any queued offline messages in order
    const queued = [...store.offlineQueue];
    for (const item of queued) {
      socket.emit(
        'message:send',
        {
          channelId: item.channelId,
          clientMessageId: item.clientMessageId,
          content: item.content,
          parentId: item.parentId ?? null,
          attachmentIds: item.attachmentIds ?? [],
        },
        (ack: { ok: boolean }) => {
          if (ack?.ok) {
            useWorkspaceStore.getState().removeQueuedMessage(item.clientMessageId);
          }
        },
      );
    }
  });

  socket.on('disconnect', () => {
    const isBrowserOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    useWorkspaceStore
      .getState()
      .setConnectionState(isBrowserOnline ? 'reconnecting' : 'offline');
  });

  socket.io.on('reconnect_attempt', () => {
    useWorkspaceStore.getState().setConnectionState('reconnecting');
  });

  socket.on('connect_error', () => {
    const isBrowserOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    useWorkspaceStore
      .getState()
      .setConnectionState(isBrowserOnline ? 'reconnecting' : 'offline');
  });

  socket.on('presence:update', (entry: PresenceEntry) => {
    useWorkspaceStore.getState().upsertPresence(entry);
  });

  socket.on(
    'typing:update',
    (payload: { channelId: string; userId: string; isTyping: boolean }) => {
      useWorkspaceStore
        .getState()
        .setTyping(payload.channelId, payload.userId, payload.isTyping);
    },
  );

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (socket.connected) {
      const away = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      socket.emit('presence:heartbeat', { status: away ? 'away' : 'online' });
    }
  }, 20_000);

  if (typeof window !== 'undefined' && !networkListenersAttached) {
    networkListenersAttached = true;
    window.addEventListener('offline', () => {
      useWorkspaceStore.getState().setConnectionState('offline');
      if (socketInstance?.connected) {
        socketInstance.disconnect();
      }
    });
    window.addEventListener('online', () => {
      useWorkspaceStore.getState().setConnectionState('reconnecting');
      if (socketInstance && !socketInstance.connected) {
        socketInstance.connect();
      }
    });
  }

  socketInstance = socket;
  return socket;
}
