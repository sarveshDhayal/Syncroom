import http from 'http';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import request from 'supertest';
import WebSocket from 'ws';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';
import { createYjsServer } from '../../src/yjs/yjsServer';

function wireYjsWsClient(wsUrl: string, doc: Y.Doc): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);

    const onDocUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote-ws') return;
      if (ws.readyState !== WebSocket.OPEN) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeUpdate(enc, update);
      ws.send(encoding.toUint8Array(enc));
    };

    doc.on('update', onDocUpdate);

    ws.on('open', () => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeSyncStep1(enc, doc);
      ws.send(encoding.toUint8Array(enc));
      resolve(ws);
    });

    ws.on('message', (data: Buffer) => {
      const decoder = decoding.createDecoder(new Uint8Array(data));
      const msgType = decoding.readVarUint(decoder);
      if (msgType === 0) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, 0);
        syncProtocol.readSyncMessage(decoder, enc, doc, 'remote-ws');
        if (encoding.length(enc) > 1) {
          ws.send(encoding.toUint8Array(enc));
        }
      }
    });

    ws.on('close', () => {
      doc.off('update', onDocUpdate);
    });

    ws.on('error', reject);
  });
}

describe('Yjs collaborative notes cross-instance integration tests', () => {
  const app1 = createApp();
  const app2 = createApp();

  let server1: http.Server;
  let server2: http.Server;
  let yjs1: Awaited<ReturnType<typeof createYjsServer>>;
  let yjs2: Awaited<ReturnType<typeof createYjsServer>>;
  let wsBase1: string;
  let wsBase2: string;

  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];

  beforeAll(async () => {
    server1 = http.createServer(app1);
    server2 = http.createServer(app2);
    yjs1 = await createYjsServer(server1, { instanceId: 'yjs-test-1' });
    yjs2 = await createYjsServer(server2, { instanceId: 'yjs-test-2' });

    await new Promise<void>((r) => server1.listen(0, '127.0.0.1', () => r()));
    await new Promise<void>((r) => server2.listen(0, '127.0.0.1', () => r()));

    const a1 = server1.address();
    const a2 = server2.address();
    if (!a1 || typeof a1 === 'string' || !a2 || typeof a2 === 'string') {
      throw new Error('Failed to bind test servers');
    }
    wsBase1 = `ws://127.0.0.1:${a1.port}`;
    wsBase2 = `ws://127.0.0.1:${a2.port}`;
  });

  afterAll(async () => {
    await yjs1.close();
    await yjs2.close();
    await new Promise<void>((r) => server1.close(() => r()));
    await new Promise<void>((r) => server2.close(() => r()));
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    }
    await prisma.$disconnect();
    await redis.quit();
  });

  it('syncs Yjs edits across two instances, enforces doc authorization, and supports named version snapshots + restore', async () => {
    const emailA = `yjs-a-${Date.now()}@syncroom.dev`;
    const emailB = `yjs-b-${Date.now()}@syncroom.dev`;
    const emailOut = `yjs-out-${Date.now()}@syncroom.dev`;
    createdEmails.push(emailA, emailB, emailOut);

    const regA = await request(app1).post('/api/auth/register').send({
      email: emailA,
      name: 'Editor A',
      password: 'Password123!',
    });
    const regB = await request(app2).post('/api/auth/register').send({
      email: emailB,
      name: 'Editor B',
      password: 'Password123!',
    });
    const regOut = await request(app1).post('/api/auth/register').send({
      email: emailOut,
      name: 'Outsider',
      password: 'Password123!',
    });

    const tokenA = regA.body.accessToken as string;
    const tokenB = regB.body.accessToken as string;
    const tokenOut = regOut.body.accessToken as string;

    const wsRes = await request(app1)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'CRDT Docs Team' });
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const invRes = await request(app1)
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ role: 'MEMBER' });
    await request(app2)
      .post(`/api/workspaces/invites/${invRes.body.invite.token}/accept`)
      .set('Authorization', `Bearer ${tokenB}`);

    const docRes = await request(app1)
      .post(`/api/workspaces/${workspaceId}/documents`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ title: 'Architecture RFC' });
    expect(docRes.status).toBe(201);
    const docId = docRes.body.document.id as string;

    // Outsider cannot read document or connect to Yjs WS
    const outRead = await request(app1)
      .get(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${tokenOut}`);
    expect(outRead.status).toBe(403);

    await expect(
      new Promise<void>((resolve, reject) => {
        const wsOut = new WebSocket(`${wsBase1}/yjs/${docId}?token=${tokenOut}`);
        wsOut.on('open', () => reject(new Error('Outsider should not open WS')));
        wsOut.on('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(403);
          resolve();
        });
        wsOut.on('error', () => resolve());
      }),
    ).resolves.toBeUndefined();

    // Editor A connects to Instance 1, Editor B connects to Instance 2
    const clientDocA = new Y.Doc();
    const clientDocB = new Y.Doc();
    const wsA = await wireYjsWsClient(`${wsBase1}/yjs/${docId}?token=${tokenA}`, clientDocA);
    const wsB = await wireYjsWsClient(`${wsBase2}/yjs/${docId}?token=${tokenB}`, clientDocB);

    try {
      await new Promise((r) => setTimeout(r, 150));

      // Concurrent edits on Instance 1 and Instance 2
      clientDocA.getText('content').insert(0, 'Distributed ');
      clientDocB.getText('content').insert(0, 'Syncroom ');

      await new Promise((r) => setTimeout(r, 350));

      const textA = clientDocA.getText('content').toString();
      const textB = clientDocB.getText('content').toString();
      expect(textA).toBe(textB);
      expect(textA).toContain('Distributed ');
      expect(textA).toContain('Syncroom ');

      // Create named snapshot v1
      const snapRes = await request(app1)
        .post(`/api/documents/${docId}/versions`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ label: 'v1-baseline' });
      expect(snapRes.status).toBe(201);
      const versionId = snapRes.body.version.id as string;

      // Make subsequent edit
      clientDocA.getText('content').insert(textA.length, ' + extra');
      await new Promise((r) => setTimeout(r, 250));
      expect(clientDocB.getText('content').toString()).toContain('+ extra');

      // Restore v1 snapshot -> propagates to both connected clients
      const restoreRes = await request(app2)
        .post(`/api/documents/${docId}/versions/${versionId}/restore`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(restoreRes.status).toBe(200);

      await new Promise((r) => setTimeout(r, 300));
      expect(clientDocA.getText('content').toString()).toBe(textA);
      expect(clientDocB.getText('content').toString()).toBe(textA);
    } finally {
      wsA.close();
      wsB.close();
      clientDocA.destroy();
      clientDocB.destroy();
    }
  });
});
