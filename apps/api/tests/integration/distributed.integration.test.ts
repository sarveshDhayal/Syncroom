import { randomUUID } from 'crypto';
import http from 'http';
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';
import { createSocketServer } from '../../src/socket';

describe('Cross-instance Redis distribution integration tests (Instance 1 <-> Instance 2)', () => {
  const app1 = createApp();
  const app2 = createApp();

  let server1: http.Server;
  let server2: http.Server;
  let handle1: Awaited<ReturnType<typeof createSocketServer>>;
  let handle2: Awaited<ReturnType<typeof createSocketServer>>;
  let url1: string;
  let url2: string;

  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];

  beforeAll(async () => {
    server1 = http.createServer(app1);
    server2 = http.createServer(app2);
    handle1 = await createSocketServer(server1);
    handle2 = await createSocketServer(server2);

    await new Promise<void>((r) => server1.listen(0, '127.0.0.1', () => r()));
    await new Promise<void>((r) => server2.listen(0, '127.0.0.1', () => r()));

    const a1 = server1.address();
    const a2 = server2.address();
    if (!a1 || typeof a1 === 'string' || !a2 || typeof a2 === 'string') {
      throw new Error('Failed to bind test servers');
    }
    url1 = `http://127.0.0.1:${a1.port}`;
    url2 = `http://127.0.0.1:${a2.port}`;
  });

  afterAll(async () => {
    await handle1.close();
    await handle2.close();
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

  function connectSocket(url: string, token: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = ioClient(url, { auth: { token }, transports: ['websocket'] });
      s.once('connect', () => resolve(s));
      s.once('connect_error', reject);
    });
  }

  it('delivers chat messages, typing indicators, and presence across two independent API instances via Redis', async () => {
    const emailA = `inst1-${Date.now()}@syncroom.dev`;
    const emailB = `inst2-${Date.now()}@syncroom.dev`;
    createdEmails.push(emailA, emailB);

    const regA = await request(app1).post('/api/auth/register').send({
      email: emailA,
      name: 'User Instance 1',
      password: 'Password123!',
    });
    const regB = await request(app2).post('/api/auth/register').send({
      email: emailB,
      name: 'User Instance 2',
      password: 'Password123!',
    });

    const tokenA = regA.body.accessToken as string;
    const tokenB = regB.body.accessToken as string;

    const wsRes = await request(app1)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'Multi-Instance Cluster' });
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const invRes = await request(app1)
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ role: 'MEMBER' });

    await request(app2)
      .post(`/api/workspaces/invites/${invRes.body.invite.token}/accept`)
      .set('Authorization', `Bearer ${tokenB}`);

    const chRes = await request(app1)
      .get(`/api/workspaces/${workspaceId}/channels`)
      .set('Authorization', `Bearer ${tokenA}`);
    const generalId = (chRes.body.channels as Array<{ id: string; name: string }>).find(
      (c) => c.name === 'general',
    )!.id;

    // User A connects to Instance 1, User B connects to Instance 2
    const sockA = await connectSocket(url1, tokenA);
    const sockB = await connectSocket(url2, tokenB);

    try {
      await new Promise<void>((r) =>
        sockA.emit('channel:join', { channelId: generalId }, () => r()),
      );
      await new Promise<void>((r) =>
        sockB.emit('channel:join', { channelId: generalId }, () => r()),
      );

      // Verify presence across instances
      const presRes = await request(app2)
        .get(`/api/workspaces/${workspaceId}/presence`)
        .set('Authorization', `Bearer ${tokenB}`);
      expect(presRes.status).toBe(200);
      const userAPresence = (
        presRes.body.presence as Array<{ userId: string; status: string }>
      ).find((p) => p.userId === regA.body.user.id);
      expect(userAPresence?.status).toBe('online');

      // Verify typing indicator from Instance 1 -> Instance 2
      const typingPromise = new Promise<{ userId: string; isTyping: boolean }>((resolve) => {
        sockB.once('typing:update', resolve);
      });
      sockA.emit('typing:start', { channelId: generalId });
      const typingEvent = await typingPromise;
      expect(typingEvent.userId).toBe(regA.body.user.id);
      expect(typingEvent.isTyping).toBe(true);

      // Verify message from Instance 1 -> Instance 2
      const msgPromise = new Promise<{ content: string; seq: number }>((resolve) => {
        sockB.once('message:new', resolve);
      });

      const ack = await new Promise<{ ok: boolean }>((resolve) => {
        sockA.emit(
          'message:send',
          {
            channelId: generalId,
            clientMessageId: randomUUID(),
            content: 'Cross-instance hello from API-1 to API-2',
          },
          resolve,
        );
      });
      expect(ack.ok).toBe(true);

      const delivered = await msgPromise;
      expect(delivered.content).toBe('Cross-instance hello from API-1 to API-2');
      expect(delivered.seq).toBe(1);
    } finally {
      sockA.disconnect();
      sockB.disconnect();
    }
  });
});
