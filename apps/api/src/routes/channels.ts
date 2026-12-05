import { Router } from 'express';
import {
  addChannelMemberSchema,
  backfillRequestSchema,
  createChannelSchema,
  createDmSchema,
  editMessageSchema,
  markReadSchema,
  paginationQuerySchema,
  reactionSchema,
  searchMessagesQuerySchema,
  sendMessageSchema,
} from '@syncroom/shared';
import { parseUuidParam } from '../lib/params';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertWorkspaceMember, requireWorkspaceMember } from '../middleware/rbac';
import {
  assertChannelAccess,
  deleteMessage,
  editMessage,
  getBackfillMessages,
  getMessagesByCursor,
  markChannelRead,
  searchMessages,
  sendMessage,
  toggleReaction,
} from '../services/messageService';
import { getIO } from '../socket/ioRef';

export const channelsRouter = Router();

channelsRouter.use(requireAuth);

// List channels and DMs visible to the user in a workspace
channelsRouter.get(
  '/workspaces/:workspaceId/channels',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const userId = req.auth!.userId;

      const channels = await prisma.channel.findMany({
        where: {
          workspaceId,
          OR: [{ type: 'PUBLIC' }, { members: { some: { userId } } }],
        },
        include: {
          members: {
            select: {
              userId: true,
              lastReadSeq: true,
              user: { select: { id: true, name: true, email: true, avatarUrl: true } },
            },
          },
          messages: {
            orderBy: { seq: 'desc' },
            take: 1,
            select: {
              id: true,
              seq: true,
              content: true,
              deletedAt: true,
              createdAt: true,
              author: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: [{ type: 'asc' }, { name: 'asc' }],
      });

      res.status(200).json({
        channels: channels.map((c) => {
          const myMembership = c.members.find((m) => m.userId === userId);
          const lastReadSeq = myMembership?.lastReadSeq ?? 0;
          const unreadCount = Math.max(0, c.lastSeq - lastReadSeq);
          const lastMsg = c.messages[0] ?? null;

          return {
            id: c.id,
            workspaceId: c.workspaceId,
            name: c.name,
            description: c.description,
            type: c.type,
            lastSeq: c.lastSeq,
            lastReadSeq,
            unreadCount,
            members: c.type === 'DM' ? c.members.map((m) => m.user) : undefined,
            lastMessage: lastMsg
              ? {
                  id: lastMsg.id,
                  seq: lastMsg.seq,
                  content: lastMsg.deletedAt ? '[message deleted]' : lastMsg.content,
                  createdAt: lastMsg.createdAt.toISOString(),
                  author: lastMsg.author,
                }
              : null,
            createdAt: c.createdAt.toISOString(),
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  },
);

// Create a PUBLIC or PRIVATE channel
channelsRouter.post(
  '/workspaces/:workspaceId/channels',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const userId = req.auth!.userId;
      const input = createChannelSchema.parse(req.body);

      const existing = await prisma.channel.findUnique({
        where: { workspaceId_name: { workspaceId, name: input.name } },
      });
      if (existing) {
        throw new AppError(409, 'CHANNEL_EXISTS', `Channel #${input.name} already exists`);
      }

      const uniqueMemberIds = Array.from(new Set([userId, ...(input.memberIds ?? [])]));
      if (uniqueMemberIds.length > 1) {
        const validMembers = await prisma.workspaceMember.count({
          where: { workspaceId, userId: { in: uniqueMemberIds } },
        });
        if (validMembers !== uniqueMemberIds.length) {
          throw new AppError(
            400,
            'INVALID_MEMBERS',
            'All channel members must belong to the workspace',
          );
        }
      }

      const channel = await prisma.$transaction(async (tx) => {
        const created = await tx.channel.create({
          data: {
            workspaceId,
            name: input.name,
            description: input.description ?? null,
            type: input.type,
            createdById: userId,
          },
        });

        await tx.channelMember.createMany({
          data: uniqueMemberIds.map((uid) => ({ channelId: created.id, userId: uid })),
          skipDuplicates: true,
        });

        return created;
      });

      const io = getIO();
      if (io && input.type === 'PUBLIC') {
        io.to(`workspace:${workspaceId}`).emit('channel:created', {
          id: channel.id,
          workspaceId,
          name: channel.name,
          description: channel.description,
          type: channel.type,
          lastSeq: channel.lastSeq,
        });
      }

      res.status(201).json({
        channel: {
          id: channel.id,
          workspaceId: channel.workspaceId,
          name: channel.name,
          description: channel.description,
          type: channel.type,
          lastSeq: channel.lastSeq,
          unreadCount: 0,
          createdAt: channel.createdAt.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// Create or get a 1:1 DM inside a workspace
channelsRouter.post(
  '/workspaces/:workspaceId/dms',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const userId = req.auth!.userId;
      const input = createDmSchema.parse(req.body);

      if (input.targetUserId === userId) {
        throw new AppError(400, 'INVALID_DM_TARGET', 'Cannot create a DM with yourself');
      }

      await assertWorkspaceMember(input.targetUserId, workspaceId, 'MEMBER');

      const dmKey = [userId, input.targetUserId].sort().join(':');
      const existing = await prisma.channel.findUnique({
        where: { workspaceId_dmKey: { workspaceId, dmKey } },
        include: {
          members: {
            select: {
              userId: true,
              lastReadSeq: true,
              user: { select: { id: true, name: true, email: true, avatarUrl: true } },
            },
          },
        },
      });

      if (existing) {
        res.status(200).json({
          channel: {
            id: existing.id,
            workspaceId: existing.workspaceId,
            name: existing.name,
            type: existing.type,
            lastSeq: existing.lastSeq,
            members: existing.members.map((m) => m.user),
          },
        });
        return;
      }

      const channel = await prisma.$transaction(async (tx) => {
        const created = await tx.channel.create({
          data: {
            workspaceId,
            name: `dm-${dmKey}`,
            type: 'DM',
            dmKey,
            createdById: userId,
          },
        });

        await tx.channelMember.createMany({
          data: [
            { channelId: created.id, userId },
            { channelId: created.id, userId: input.targetUserId },
          ],
          skipDuplicates: true,
        });

        return tx.channel.findUniqueOrThrow({
          where: { id: created.id },
          include: {
            members: {
              select: {
                user: { select: { id: true, name: true, email: true, avatarUrl: true } },
              },
            },
          },
        });
      });

      res.status(201).json({
        channel: {
          id: channel.id,
          workspaceId: channel.workspaceId,
          name: channel.name,
          type: channel.type,
          lastSeq: channel.lastSeq,
          members: channel.members.map((m) => m.user),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// Join a public channel
channelsRouter.post('/channels/:channelId/join', async (req, res, next) => {
  try {
    const channelId = parseUuidParam(req.params.channelId, 'channelId');
    const channel = await prisma.channel.findUnique({ where: { id: channelId } });
    if (!channel) {
      throw new AppError(404, 'CHANNEL_NOT_FOUND', 'Channel not found');
    }
    await assertWorkspaceMember(req.auth!.userId, channel.workspaceId, 'MEMBER');
    if (channel.type !== 'PUBLIC') {
      throw new AppError(403, 'PRIVATE_CHANNEL', 'Cannot self-join a private channel or DM');
    }

    await prisma.channelMember.upsert({
      where: { channelId_userId: { channelId, userId: req.auth!.userId } },
      update: {},
      create: { channelId, userId: req.auth!.userId },
    });

    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Add member to private channel
channelsRouter.post('/channels/:channelId/members', async (req, res, next) => {
  try {
    const channelId = parseUuidParam(req.params.channelId, 'channelId');
    const input = addChannelMemberSchema.parse(req.body);
    const { channel } = await assertChannelAccess(req.auth!.userId, channelId);

    if (channel.type === 'DM') {
      throw new AppError(400, 'CANNOT_ADD_TO_DM', 'Cannot add members to a 1:1 DM');
    }

    await assertWorkspaceMember(input.userId, channel.workspaceId, 'MEMBER');
    await prisma.channelMember.upsert({
      where: { channelId_userId: { channelId, userId: input.userId } },
      update: {},
      create: { channelId, userId: input.userId },
    });

    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Cursor-based message history (no OFFSET)
channelsRouter.get('/channels/:channelId/messages', async (req, res, next) => {
  try {
    const channelId = parseUuidParam(req.params.channelId, 'channelId');
    const query = paginationQuerySchema.parse(req.query);
    const data = await getMessagesByCursor(
      req.auth!.userId,
      channelId,
      query.cursor,
      query.limit,
    );
    res.status(200).json(data);
  } catch (err) {
    next(err);
  }
});

// REST message send (shares exact same transactional persistence & Socket broadcast)
channelsRouter.post('/channels/:channelId/messages', async (req, res, next) => {
  try {
    const channelId = parseUuidParam(req.params.channelId, 'channelId');
    const input = sendMessageSchema.parse({ ...req.body, channelId });
    const result = await sendMessage({
      userId: req.auth!.userId,
      channelId,
      clientMessageId: input.clientMessageId,
      content: input.content,
      parentId: input.parentId,
      attachmentIds: input.attachmentIds,
    });

    const io = getIO();
    if (io && !result.duplicate) {
      io.to(`channel:${channelId}`).emit('message:new', result.message);
    }

    res.status(result.duplicate ? 200 : 201).json({
      message: result.message,
      duplicate: result.duplicate,
    });
  } catch (err) {
    next(err);
  }
});

// Reconnect backfill via REST
channelsRouter.post('/messages/backfill', async (req, res, next) => {
  try {
    const input = backfillRequestSchema.parse(req.body);
    const channels = await getBackfillMessages(req.auth!.userId, input.channels);
    res.status(200).json({ channels });
  } catch (err) {
    next(err);
  }
});

// Mark channel read up to sequence number
channelsRouter.post('/channels/:channelId/read', async (req, res, next) => {
  try {
    const channelId = parseUuidParam(req.params.channelId, 'channelId');
    const input = markReadSchema.parse(req.body);
    const result = await markChannelRead(req.auth!.userId, channelId, input.seq);

    const io = getIO();
    if (io) {
      io.to(`channel:${channelId}`).emit('channel:read_receipt', result);
    }

    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});

// Edit message
channelsRouter.patch('/messages/:messageId', async (req, res, next) => {
  try {
    const messageId = parseUuidParam(req.params.messageId, 'messageId');
    const input = editMessageSchema.parse(req.body);
    const message = await editMessage(req.auth!.userId, messageId, input.content);

    const io = getIO();
    if (io) {
      io.to(`channel:${message.channelId}`).emit('message:updated', message);
    }

    res.status(200).json({ message });
  } catch (err) {
    next(err);
  }
});

// Delete message (soft delete)
channelsRouter.delete('/messages/:messageId', async (req, res, next) => {
  try {
    const messageId = parseUuidParam(req.params.messageId, 'messageId');
    const message = await deleteMessage(req.auth!.userId, messageId);

    const io = getIO();
    if (io) {
      io.to(`channel:${message.channelId}`).emit('message:updated', message);
    }

    res.status(200).json({ message });
  } catch (err) {
    next(err);
  }
});

// Toggle reaction
channelsRouter.post('/messages/:messageId/reactions', async (req, res, next) => {
  try {
    const messageId = parseUuidParam(req.params.messageId, 'messageId');
    const input = reactionSchema.parse(req.body);
    const message = await toggleReaction(req.auth!.userId, messageId, input.emoji);

    const io = getIO();
    if (io) {
      io.to(`channel:${message.channelId}`).emit('message:updated', message);
    }

    res.status(200).json({ message });
  } catch (err) {
    next(err);
  }
});

// Full-text message search scoped to workspace & authorized channels
channelsRouter.get('/messages/search', async (req, res, next) => {
  try {
    const query = searchMessagesQuerySchema.parse(req.query);
    const results = await searchMessages(req.auth!.userId, query);
    res.status(200).json({ results });
  } catch (err) {
    next(err);
  }
});
