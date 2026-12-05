import 'dotenv/config';
import { randomUUID } from 'crypto';
import argon2 from 'argon2';
import * as Y from 'yjs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding Syncroom demo workspace...');

  const passwordHash = await argon2.hash('SyncroomDemo123!', {
    type: argon2.argon2id,
  });

  const admin = await prisma.user.upsert({
    where: { email: 'sarvesh@syncroom.dev' },
    update: { isSystemAdmin: true, name: 'Sarvesh Choudhary', passwordHash },
    create: {
      email: 'sarvesh@syncroom.dev',
      name: 'Sarvesh Choudhary',
      passwordHash,
      isSystemAdmin: true,
    },
  });

  const ananya = await prisma.user.upsert({
    where: { email: 'ananya@syncroom.dev' },
    update: { name: 'Ananya Verma', passwordHash },
    create: {
      email: 'ananya@syncroom.dev',
      name: 'Ananya Verma',
      passwordHash,
    },
  });

  const rohan = await prisma.user.upsert({
    where: { email: 'rohan@syncroom.dev' },
    update: { name: 'Rohan Mehta', passwordHash },
    create: {
      email: 'rohan@syncroom.dev',
      name: 'Rohan Mehta',
      passwordHash,
    },
  });

  const workspace = await prisma.workspace.upsert({
    where: { slug: 'syncroom-core' },
    update: { name: 'Syncroom Engineering' },
    create: {
      name: 'Syncroom Engineering',
      slug: 'syncroom-core',
    },
  });

  await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: admin.id } },
    update: { role: 'OWNER' },
    create: { workspaceId: workspace.id, userId: admin.id, role: 'OWNER' },
  });
  await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: ananya.id } },
    update: { role: 'ADMIN' },
    create: { workspaceId: workspace.id, userId: ananya.id, role: 'ADMIN' },
  });
  await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: rohan.id } },
    update: { role: 'MEMBER' },
    create: { workspaceId: workspace.id, userId: rohan.id, role: 'MEMBER' },
  });

  const general = await prisma.channel.upsert({
    where: { workspaceId_name: { workspaceId: workspace.id, name: 'general' } },
    update: {},
    create: {
      workspaceId: workspace.id,
      name: 'general',
      description: 'Team announcements and release coordination',
      type: 'PUBLIC',
      createdById: admin.id,
    },
  });

  const incidents = await prisma.channel.upsert({
    where: { workspaceId_name: { workspaceId: workspace.id, name: 'incidents' } },
    update: {},
    create: {
      workspaceId: workspace.id,
      name: 'incidents',
      description: 'On-call incident response and postmortems',
      type: 'PUBLIC',
      createdById: admin.id,
    },
  });

  const architecture = await prisma.channel.upsert({
    where: { workspaceId_name: { workspaceId: workspace.id, name: 'architecture' } },
    update: {},
    create: {
      workspaceId: workspace.id,
      name: 'architecture',
      description: 'Distributed systems RFCs and benchmarks',
      type: 'PUBLIC',
      createdById: admin.id,
    },
  });

  for (const ch of [general, incidents, architecture]) {
    for (const u of [admin, ananya, rohan]) {
      await prisma.channelMember.upsert({
        where: { channelId_userId: { channelId: ch.id, userId: u.id } },
        update: {},
        create: { channelId: ch.id, userId: u.id },
      });
    }
  }

  // Seed initial messages idempotently if #general is empty
  const msgCount = await prisma.message.count({ where: { channelId: general.id } });
  if (msgCount === 0) {
    const seedMessages = [
      {
        authorId: admin.id,
        content: 'Welcome to Syncroom Engineering! All messages here are sequenced atomically in PostgreSQL.',
      },
      {
        authorId: ananya.id,
        content: 'Nginx least_conn + Redis adapter are live across api-1, api-2, and api-3.',
      },
      {
        authorId: rohan.id,
        content: 'Just pushed the Yjs CRDT snapshot compactor and version restore flow.',
      },
    ];

    for (let i = 0; i < seedMessages.length; i++) {
      const m = seedMessages[i]!;
      const updatedCh = await prisma.channel.update({
        where: { id: general.id },
        data: { lastSeq: { increment: 1 } },
      });
      await prisma.message.create({
        data: {
          channelId: general.id,
          authorId: m.authorId,
          clientMessageId: randomUUID(),
          seq: updatedCh.lastSeq,
          content: m.content,
          deliveryState: 'READ',
        },
      });
    }
  }

  // Seed a collaborative Yjs note
  let doc = await prisma.document.findFirst({
    where: { workspaceId: workspace.id, title: 'Syncroom Distributed Systems RFC' },
  });

  if (!doc) {
    const ydoc = new Y.Doc();
    const frag = ydoc.getXmlFragment('default');
    const h1 = new Y.XmlElement('heading');
    h1.setAttribute('level', '1');
    h1.insert(0, [new Y.XmlText('Syncroom Distributed Systems RFC')]);

    const p1 = new Y.XmlElement('paragraph');
    p1.insert(0, [
      new Y.XmlText(
        'This collaborative document is backed by Yjs CRDTs, persisted to PostgreSQL, and synchronized across API instances via Redis Pub/Sub.',
      ),
    ]);

    frag.insert(0, [h1, p1]);
    const state = Buffer.from(Y.encodeStateAsUpdate(ydoc));
    ydoc.destroy();

    doc = await prisma.document.create({
      data: {
        workspaceId: workspace.id,
        channelId: architecture.id,
        title: 'Syncroom Distributed Systems RFC',
        content: state,
        createdById: admin.id,
      },
    });

    await prisma.documentVersion.create({
      data: {
        documentId: doc.id,
        label: 'v1.0 Initial RFC',
        snapshot: state,
        createdById: admin.id,
      },
    });
  }

  // Seed Kanban tasks if none exist in workspace
  const taskCount = await prisma.task.count({ where: { workspaceId: workspace.id } });
  if (taskCount === 0) {
    const t1 = await prisma.task.create({
      data: {
        workspaceId: workspace.id,
        title: 'Verify Nginx WebSocket failover across 3 API pods',
        description: 'Kill api-1 during active Socket.IO traffic and verify backfill recovery.',
        status: 'DONE',
        priority: 'HIGH',
        position: 0,
        assigneeId: admin.id,
        creatorId: admin.id,
        linkedDocumentId: doc.id,
      },
    });
    await prisma.task.create({
      data: {
        workspaceId: workspace.id,
        title: 'Benchmark 1,000 concurrent WebSocket users with k6',
        description: 'Compare single-instance vs 3-instance cluster delivery latency p50/p95/p99.',
        status: 'IN_PROGRESS',
        priority: 'URGENT',
        position: 0,
        assigneeId: ananya.id,
        creatorId: admin.id,
        linkedDocumentId: doc.id,
      },
    });
    await prisma.task.create({
      data: {
        workspaceId: workspace.id,
        title: 'Add S3-compatible StorageProvider adapter',
        description: 'Implement presigned uploads behind existing StorageProvider interface.',
        status: 'TODO',
        priority: 'MEDIUM',
        position: 0,
        assigneeId: rohan.id,
        creatorId: ananya.id,
      },
    });
    await prisma.taskActivity.create({
      data: {
        taskId: t1.id,
        actorId: admin.id,
        action: 'task.created',
        metadata: { status: 'DONE' },
      },
    });
  }

  console.log('Seed completed cleanly.');
  console.log('Demo Admin: sarvesh@syncroom.dev / SyncroomDemo123!');
  console.log('Demo Member: ananya@syncroom.dev / SyncroomDemo123!');
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
