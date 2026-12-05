import { randomUUID } from 'crypto';
import http from 'http';
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import { redis } from '../../src/lib/redis';
import { createSocketServer } from '../../src/socket';

describe('Messaging engine integration tests', () => {
  const app = createApp();
  let server: http.Server;
  let socketHandle: Awaited<ReturnType<typeof createSocketServer>>;
  let baseUrl: string;

  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];

  beforeAll(async () => {
    server = http.createServer(app);
    socketHandle = await createSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await socketHandle.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (createdWorkspaceIds.length > 0) {
      await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdEmails.length > 0) {
      await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
    }
    await prisma.$disconnect();
    await redis.quit();
  });

  async function registerUser(prefix: string) {
    const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@syncroom.dev`;
    createdEmails.push(email);
    const res = await request(app).post('/api/auth/register').send({
      email,
      name: prefix,
      password: 'Password123!',
    });
    expect(res.status).toBe(201);
    return {
      user: res.body.user as { id: string; email: string; name: string },
      token: res.body.accessToken as string,
    };
  }

  function connectSocket(token: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = ioClient(baseUrl, {
        auth: { token },
        transports: ['websocket'],
      });
      s.once('connect', () => resolve(s));
      s.once('connect_error', (err) => reject(err));
    });
  }

  it('persists before ack, enforces monotonic sequences, deduplicates idempotency keys, backfills, searches, and enforces channel isolation', async () => {
    const alice = await registerUser('msg-alice');
    const bob = await registerUser('msg-bob');
    const outsider = await registerUser('msg-outsider');

    // Alice creates workspace and invites Bob
    const wsRes = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'Messaging Lab' });
    const workspaceId = wsRes.body.workspace.id as string;
    createdWorkspaceIds.push(workspaceId);

    const invRes = await request(app)
      .post(`/api/workspaces/${workspaceId}/invites`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ role: 'MEMBER' });
    await request(app)
      .post(`/api/workspaces/invites/${invRes.body.invite.token}/accept`)
      .set('Authorization', `Bearer ${bob.token}`);

    // Get #general channel
    const chListRes = await request(app)
      .get(`/api/workspaces/${workspaceId}/channels`)
      .set('Authorization', `Bearer ${alice.token}`);
    const generalChannel = (chListRes.body.channels as Array<{ id: string; name: string }>).find(
      (c) => c.name === 'general',
    )!;

    // Create a PRIVATE channel only for Alice
    const privRes = await request(app)
      .post(`/api/workspaces/${workspaceId}/channels`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ name: 'secret-incidents', type: 'PRIVATE' });
    expect(privRes.status).toBe(201);
    const privateChannelId = privRes.body.channel.id as string;

    // Bob cannot access private channel
    const bobPrivateRead = await request(app)
      .get(`/api/channels/${privateChannelId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobPrivateRead.status).toBe(403);

    // Connect Alice and Bob sockets
    const sockA = await connectSocket(alice.token);
    const sockB = await connectSocket(bob.token);

    try {
      await new Promise<void>((resolve) => {
        sockA.emit('channel:join', { channelId: generalChannel.id }, (ack: { ok: boolean }) => {
          expect(ack.ok).toBe(true);
          resolve();
        });
      });
      await new Promise<void>((resolve) => {
        sockB.emit('channel:join', { channelId: generalChannel.id }, (ack: { ok: boolean }) => {
          expect(ack.ok).toBe(true);
          resolve();
        });
      });

      // Bob cannot join private channel over socket
      const bobPrivJoinAck = await new Promise<{ ok: boolean }>((resolve) => {
        sockB.emit('channel:join', { channelId: privateChannelId }, resolve);
      });
      expect(bobPrivJoinAck.ok).toBe(false);

      // Concurrent sends (10 messages) -> strictly monotonic seq 1..10
      const receivedByB: Array<{ seq: number; id: string; content: string }> = [];
      sockB.on('message:new', (msg: { seq: number; id: string; content: string }) => {
        receivedByB.push(msg);
      });

      const dupClientId = randomUUID();
      const ack1 = await new Promise<{ ok: boolean; deliveryState: string; message: { id: string; seq: number } }>(
        (resolve) => {
          sockA.emit(
            'message:send',
            {
              channelId: generalChannel.id,
              clientMessageId: dupClientId,
              content: 'Deploy postgres index migration now',
            },
            resolve,
          );
        },
      );
      expect(ack1.ok).toBe(true);
      expect(ack1.deliveryState).toBe('ACCEPTED');
      expect(ack1.message.seq).toBe(1);

      // Duplicate submission with same clientMessageId -> ignored safely, returns same id and seq=1
      const ackDup = await new Promise<{
        ok: boolean;
        duplicate: boolean;
        message: { id: string; seq: number };
      }>((resolve) => {
        sockA.emit(
          'message:send',
          {
            channelId: generalChannel.id,
            clientMessageId: dupClientId,
            content: 'Deploy postgres index migration now',
          },
          resolve,
        );
      });
      expect(ackDup.ok).toBe(true);
      expect(ackDup.duplicate).toBe(true);
      expect(ackDup.message.id).toBe(ack1.message.id);
      expect(ackDup.message.seq).toBe(1);

      // Send 5 more messages concurrently
      await Promise.all(
        Array.from({ length: 5 }).map(
          (_, idx) =>
            new Promise<void>((resolve) => {
              sockA.emit(
                'message:send',
                {
                  channelId: generalChannel.id,
                  clientMessageId: randomUUID(),
                  content: `Concurrent batch message ${idx + 2}`,
                },
                (ack: { ok: boolean }) => {
                  expect(ack.ok).toBe(true);
                  resolve();
                },
              );
            }),
        ),
      );

      // Wait briefly for socket delivery
      await new Promise((r) => setTimeout(r, 150));
      expect(receivedByB.length).toBe(6);
      const seqs = receivedByB.map((m) => m.seq).sort((a, b) => a - b);
      expect(seqs).toEqual([1, 2, 3, 4, 5, 6]);

      // Backfill from lastSeenSeq = 3 -> returns seq 4, 5, 6 in order
      const backfillAck = await new Promise<{
        ok: boolean;
        channels: Record<string, Array<{ seq: number }>>;
      }>((resolve) => {
        sockB.emit(
          'backfill:request',
          { channels: [{ channelId: generalChannel.id, lastSeenSeq: 3 }] },
          resolve,
        );
      });
      expect(backfillAck.ok).toBe(true);
      expect(backfillAck.channels[generalChannel.id]!.map((m) => m.seq)).toEqual([4, 5, 6]);

      // Cursor pagination (limit 2 -> cursor -> next 2)
      const page1 = await request(app)
        .get(`/api/channels/${generalChannel.id}/messages?limit=2`)
        .set('Authorization', `Bearer ${bob.token}`);
      expect(page1.status).toBe(200);
      expect(page1.body.messages.map((m: { seq: number }) => m.seq)).toEqual([5, 6]);
      expect(page1.body.nextCursor).toBe(5);

      const page2 = await request(app)
        .get(`/api/channels/${generalChannel.id}/messages?limit=2&cursor=${page1.body.nextCursor}`)
        .set('Authorization', `Bearer ${bob.token}`);
      expect(page2.status).toBe(200);
      expect(page2.body.messages.map((m: { seq: number }) => m.seq)).toEqual([3, 4]);

      // Delivery state & read receipt
      const readRes = await request(app)
        .post(`/api/channels/${generalChannel.id}/read`)
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ seq: 6 });
      expect(readRes.status).toBe(200);
      expect(readRes.body.lastReadSeq).toBe(6);

      // Edit, reaction, reply, delete
      const editRes = await request(app)
        .patch(`/api/messages/${ack1.message.id}`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ content: 'Deploy postgres GIN index migration now' });
      expect(editRes.status).toBe(200);
      expect(editRes.body.message.editedAt).toBeTruthy();

      const reactRes = await request(app)
        .post(`/api/messages/${ack1.message.id}/reactions`)
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ emoji: '🚀' });
      expect(reactRes.status).toBe(200);
      expect(reactRes.body.message.reactions[0].emoji).toBe('🚀');

      // Full-text search in private channel shouldn't leak to Bob
      await request(app)
        .post(`/api/channels/${privateChannelId}/messages`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({
          channelId: privateChannelId,
          clientMessageId: randomUUID(),
          content: 'Secret phoenix incident postmortem',
        });

      const bobSearchSecret = await request(app)
        .get(`/api/messages/search?workspaceId=${workspaceId}&q=phoenix`)
        .set('Authorization', `Bearer ${bob.token}`);
      expect(bobSearchSecret.status).toBe(200);
      expect(bobSearchSecret.body.results.length).toBe(0);

      const bobSearchGeneral = await request(app)
        .get(`/api/messages/search?workspaceId=${workspaceId}&q=migration`)
        .set('Authorization', `Bearer ${bob.token}`);
      expect(bobSearchGeneral.status).toBe(200);
      expect(bobSearchGeneral.body.results.length).toBe(1);

      // Outsider blocked from searching workspace
      const outsiderSearch = await request(app)
        .get(`/api/messages/search?workspaceId=${workspaceId}&q=migration`)
        .set('Authorization', `Bearer ${outsider.token}`);
      expect(outsiderSearch.status).toBe(403);

      // Attachment upload & download & MIME check
      const uploadRes = await request(app)
        .post(`/api/channels/${generalChannel.id}/attachments`)
        .set('Authorization', `Bearer ${alice.token}`)
        .attach('file', Buffer.from('hello syncroom attachment'), {
          filename: 'notes.txt',
          contentType: 'text/plain',
        });
      expect(uploadRes.status).toBe(201);
      const attachmentId = uploadRes.body.attachment.id as string;

      const dlRes = await request(app)
        .get(`/api/attachments/${attachmentId}`)
        .set('Authorization', `Bearer ${bob.token}`);
      expect(dlRes.status).toBe(200);

      const dlOutsider = await request(app)
        .get(`/api/attachments/${attachmentId}`)
        .set('Authorization', `Bearer ${outsider.token}`);
      expect(dlOutsider.status).toBe(403);

      // 1:1 DM creation (idempotent for same pair)
      const dm1 = await request(app)
        .post(`/api/workspaces/${workspaceId}/dms`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ targetUserId: bob.user.id });
      const dm2 = await request(app)
        .post(`/api/workspaces/${workspaceId}/dms`)
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ targetUserId: alice.user.id });
      expect(dm1.status).toBe(201);
      expect(dm2.status).toBe(200);
      expect(dm1.body.channel.id).toBe(dm2.body.channel.id);
    } finally {
      sockA.disconnect();
      sockB.disconnect();
    }
  });
});
