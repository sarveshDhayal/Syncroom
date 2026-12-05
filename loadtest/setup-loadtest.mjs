import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const prisma = new PrismaClient();
const USER_COUNT = Number(process.env.LOADTEST_USERS || 1000);
const CHANNEL_COUNT = Number(process.env.LOADTEST_CHANNELS || 20);
const SECRET = process.env.JWT_ACCESS_SECRET;

async function main() {
  if (!SECRET) throw new Error('JWT_ACCESS_SECRET is required');

  const slug = 'syncroom-loadtest';
  let owner = await prisma.user.findUnique({ where: { email: 'loadtest-0@syncroom.dev' } });
  if (!owner) {
    owner = await prisma.user.create({
      data: {
        email: 'loadtest-0@syncroom.dev',
        name: 'LoadTest User 0',
        passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$loadtest$placeholder',
      },
    });
  }

  let workspace = await prisma.workspace.findUnique({ where: { slug } });
  if (!workspace) {
    workspace = await prisma.workspace.create({
      data: {
        name: 'Syncroom Loadtest Cluster',
        slug,
      },
    });
  }

  const channels = [];
  for (let c = 0; c < CHANNEL_COUNT; c++) {
    const chName = c === 0 ? 'loadtest-firehose' : `loadtest-room-${c}`;
    let ch = await prisma.channel.findUnique({
      where: { workspaceId_name: { workspaceId: workspace.id, name: chName } },
    });
    if (!ch) {
      ch = await prisma.channel.create({
        data: {
          workspaceId: workspace.id,
          name: chName,
          description: 'k6 WebSocket benchmark channel',
          type: 'PUBLIC',
          createdById: owner.id,
        },
      });
    }
    channels.push(ch);
  }

  const tokens = [];
  for (let i = 0; i < USER_COUNT; i++) {
    const email = `loadtest-${i}@syncroom.dev`;
    const user = await prisma.user.upsert({
      where: { email },
      update: {},
      create: {
        email,
        name: `LoadTest User ${i}`,
        passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$loadtest$placeholder',
      },
    });

    await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: workspace.id, userId: user.id } },
      update: {},
      create: { workspaceId: workspace.id, userId: user.id, role: i === 0 ? 'OWNER' : 'MEMBER' },
    });

    const assignedChannel = channels[i % channels.length];
    await prisma.channelMember.upsert({
      where: { channelId_userId: { channelId: assignedChannel.id, userId: user.id } },
      update: {},
      create: { channelId: assignedChannel.id, userId: user.id },
    });

    const session = await prisma.session.create({
      data: {
        userId: user.id,
        userAgent: 'k6-loadtest',
        ipAddress: '127.0.0.1',
      },
    });

    const token = jwt.sign(
      { email: user.email, sessionId: session.id, isSystemAdmin: false },
      SECRET,
      {
        subject: user.id,
        expiresIn: 7200,
        issuer: 'syncroom-api',
        audience: 'syncroom-client',
      },
    );

    tokens.push({
      userId: user.id,
      email: user.email,
      token,
      channelId: assignedChannel.id,
    });
  }

  const outPath = path.resolve(process.cwd(), 'loadtest/fixtures.json');
  fs.writeFileSync(
    outPath,
    JSON.stringify({
      workspaceId: workspace.id,
      channelId: channels[0].id,
      channelIds: channels.map((c) => c.id),
      users: tokens,
      generatedAt: new Date().toISOString(),
    }),
  );

  console.log(
    `Prepared ${tokens.length} loadtest users across ${channels.length} channels in workspace ${workspace.id}`,
  );
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
