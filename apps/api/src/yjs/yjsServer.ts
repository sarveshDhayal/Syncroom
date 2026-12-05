import type http from 'http';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocketServer, type WebSocket } from 'ws';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { createRedisClient } from '../lib/redis';
import { verifyAccessToken } from '../lib/tokens';
import { isSessionRevoked } from '../middleware/auth';
import {
  assertDocumentAccess,
  compactDocumentSnapshot,
  loadHydratedYDoc,
  persistDocumentUpdate,
} from '../services/documentService';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

interface YjsRoom {
  docId: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<WebSocket, Set<number>>;
  compactTimer: NodeJS.Timeout | null;
}

type RestoreHandler = (docId: string, update: Uint8Array) => Promise<boolean>;
const activeRestoreHandlers = new Set<RestoreHandler>();

function sendBinary(ws: WebSocket, data: Uint8Array): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(data, (err) => {
      if (err) {
        logger.debug({ err: err.message }, 'Yjs WS send error');
      }
    });
  }
}

function broadcastRoom(room: YjsRoom, payload: Uint8Array, exclude?: WebSocket): void {
  for (const client of room.conns.keys()) {
    if (client !== exclude) {
      sendBinary(client, payload);
    }
  }
}

export async function broadcastDocumentUpdate(docId: string, update: Uint8Array): Promise<void> {
  let appliedToLiveRoom = false;
  for (const handler of activeRestoreHandlers) {
    if (await handler(docId, update)) {
      appliedToLiveRoom = true;
    }
  }

  if (!appliedToLiveRoom) {
    await persistDocumentUpdate(docId, update);
    await compactDocumentSnapshot(docId);
  }
}

export interface YjsServerHandle {
  close: () => Promise<void>;
}

export async function createYjsServer(
  httpServer: http.Server,
  options?: { instanceId?: string },
): Promise<YjsServerHandle> {
  const instanceId = options?.instanceId || env.INSTANCE_ID;
  const rooms = new Map<string, YjsRoom>();
  const pub = createRedisClient(`yjs-pub-${instanceId}`);
  const sub = createRedisClient(`yjs-sub-${instanceId}`);

  let readyTimer: NodeJS.Timeout | null = null;
  await Promise.race([
    Promise.all([
      new Promise<void>((r) => (pub.status === 'ready' ? r() : pub.once('ready', () => r()))),
      new Promise<void>((r) => (sub.status === 'ready' ? r() : sub.once('ready', () => r()))),
    ]),
    new Promise<void>((r) => {
      readyTimer = setTimeout(r, 2000);
    }),
  ]);
  if (readyTimer) clearTimeout(readyTimer);

  const scheduleCompaction = (room: YjsRoom) => {
    if (room.compactTimer) clearTimeout(room.compactTimer);
    room.compactTimer = setTimeout(() => {
      room.compactTimer = null;
      void compactDocumentSnapshot(room.docId).catch((err) => {
        logger.warn({ docId: room.docId, err }, 'Failed to compact Yjs snapshot');
      });
    }, 2000);
    room.compactTimer.unref();
  };

  const getOrCreateRoom = async (docId: string): Promise<YjsRoom> => {
    const existing = rooms.get(docId);
    if (existing) return existing;

    const doc = await loadHydratedYDoc(docId);
    const awareness = new awarenessProtocol.Awareness(doc);

    const room: YjsRoom = {
      docId,
      doc,
      awareness,
      conns: new Map(),
      compactTimer: null,
    };

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'redis-sync' || origin === 'hydration') return;

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const frame = encoding.toUint8Array(encoder);

      const excludeWs =
        typeof origin === 'object' && origin !== null && 'ws' in origin
          ? (origin as { ws: WebSocket }).ws
          : undefined;
      broadcastRoom(room, frame, excludeWs);

      if (origin !== 'redis-sync') {
        void persistDocumentUpdate(docId, update)
          .then(() => scheduleCompaction(room))
          .catch((err) => logger.warn({ docId, err }, 'Failed to persist Yjs update'));
      }

      if (pub.status === 'ready') {
        const msg = JSON.stringify({
          originInstance: instanceId,
          updateBase64: Buffer.from(update).toString('base64'),
        });
        void pub.publish(`syncroom:yjs:sync:${docId}`, msg).catch(() => {});
      }
    });

    awareness.on(
      'update',
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const changedClients = added.concat(updated, removed);
        const awarenessUpdate = awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients);

        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(encoder, awarenessUpdate);
        const frame = encoding.toUint8Array(encoder);

        const excludeWs =
          typeof origin === 'object' && origin !== null && 'ws' in origin
            ? (origin as { ws: WebSocket }).ws
            : undefined;
        broadcastRoom(room, frame, excludeWs);

        if (origin !== 'redis-awareness' && pub.status === 'ready') {
          const msg = JSON.stringify({
            originInstance: instanceId,
            updateBase64: Buffer.from(awarenessUpdate).toString('base64'),
          });
          void pub.publish(`syncroom:yjs:awareness:${docId}`, msg).catch(() => {});
        }
      },
    );

    rooms.set(docId, room);

    if (sub.status === 'ready') {
      await Promise.all([
        sub.subscribe(`syncroom:yjs:sync:${docId}`).catch(() => {}),
        sub.subscribe(`syncroom:yjs:awareness:${docId}`).catch(() => {}),
      ]);
    }

    return room;
  };

  const restoreHandler: RestoreHandler = async (docId, update) => {
    const room = rooms.get(docId);
    if (!room) return false;
    Y.applyUpdate(room.doc, update, 'local-restore');
    return true;
  };
  activeRestoreHandlers.add(restoreHandler);

  sub.on('message', (channel: string, raw: string) => {
    try {
      const parsed = JSON.parse(raw) as { originInstance: string; updateBase64: string };
      if (parsed.originInstance === instanceId) return;

      if (channel.startsWith('syncroom:yjs:sync:')) {
        const docId = channel.slice('syncroom:yjs:sync:'.length);
        const room = rooms.get(docId);
        if (!room) return;
        const update = new Uint8Array(Buffer.from(parsed.updateBase64, 'base64'));
        Y.applyUpdate(room.doc, update, 'redis-sync');

        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.writeUpdate(encoder, update);
        broadcastRoom(room, encoding.toUint8Array(encoder));
      } else if (channel.startsWith('syncroom:yjs:awareness:')) {
        const docId = channel.slice('syncroom:yjs:awareness:'.length);
        const room = rooms.get(docId);
        if (!room) return;
        const update = new Uint8Array(Buffer.from(parsed.updateBase64, 'base64'));
        awarenessProtocol.applyAwarenessUpdate(room.awareness, update, 'redis-awareness');
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to process Yjs Redis pub/sub message');
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  wss.on('connection', (ws: WebSocket, docId: string, room: YjsRoom) => {
    const controlledIds = new Set<number>();
    room.conns.set(ws, controlledIds);

    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, room.doc);
    sendBinary(ws, encoding.toUint8Array(syncEncoder));

    const awarenessStates = room.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awEncoder = encoding.createEncoder();
      encoding.writeVarUint(awEncoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          room.awareness,
          Array.from(awarenessStates.keys()),
        ),
      );
      sendBinary(ws, encoding.toUint8Array(awEncoder));
    }

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
      try {
        const buf = Array.isArray(data)
          ? Buffer.concat(data)
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data);
        const decoder = decoding.createDecoder(buf);
        const messageType = decoding.readVarUint(decoder);

        if (messageType === MESSAGE_SYNC) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          syncProtocol.readSyncMessage(decoder, encoder, room.doc, { ws });
          if (encoding.length(encoder) > 1) {
            sendBinary(ws, encoding.toUint8Array(encoder));
          }
        } else if (messageType === MESSAGE_AWARENESS) {
          const update = decoding.readVarUint8Array(decoder);
          const awDecoder = decoding.createDecoder(update);
          const len = decoding.readVarUint(awDecoder);
          for (let i = 0; i < len; i++) {
            const clientID = decoding.readVarUint(awDecoder);
            decoding.readVarUint(awDecoder);
            decoding.readVarString(awDecoder);
            controlledIds.add(clientID);
          }
          awarenessProtocol.applyAwarenessUpdate(room.awareness, update, { ws });
        }
      } catch (err) {
        logger.debug({ err }, 'Malformed Yjs binary frame');
      }
    });

    ws.on('close', () => {
      const ids = room.conns.get(ws);
      room.conns.delete(ws);
      if (ids && ids.size > 0) {
        awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(ids), null);
      }
      if (room.conns.size === 0) {
        if (room.compactTimer) {
          clearTimeout(room.compactTimer);
          room.compactTimer = null;
        }
        void compactDocumentSnapshot(docId).catch(() => {});
        if (sub.status === 'ready') {
          void sub.unsubscribe(`syncroom:yjs:sync:${docId}`).catch(() => {});
          void sub.unsubscribe(`syncroom:yjs:awareness:${docId}`).catch(() => {});
        }
        room.awareness.destroy();
        room.doc.destroy();
        rooms.delete(docId);
      }
    });
  });

  httpServer.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (!url.pathname.startsWith('/yjs')) {
        return;
      }

      const parts = url.pathname.split('/').filter(Boolean);
      const docId = parts[1];
      const token =
        url.searchParams.get('token') ||
        (req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice('Bearer '.length).trim()
          : null);

      if (!docId || !token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const payload = verifyAccessToken(token);
      if (await isSessionRevoked(payload.sessionId)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      await assertDocumentAccess(payload.sub, docId);
      const room = await getOrCreateRoom(docId);

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, docId, room);
      });
    } catch {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
    }
  });

  return {
    async close() {
      activeRestoreHandlers.delete(restoreHandler);
      for (const room of rooms.values()) {
        if (room.compactTimer) clearTimeout(room.compactTimer);
        await compactDocumentSnapshot(room.docId).catch(() => {});
        room.awareness.destroy();
        room.doc.destroy();
      }
      rooms.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await Promise.all([pub.quit().catch(() => {}), sub.quit().catch(() => {})]);
    },
  };
}
