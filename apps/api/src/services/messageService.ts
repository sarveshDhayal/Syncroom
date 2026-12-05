import { Prisma, type DeliveryState, type WorkspaceRole } from '@prisma/client';
import type { MessagePayload } from '@syncroom/shared';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { assertWorkspaceMember } from '../middleware/rbac';

const DELIVERY_RANK: Record<DeliveryState, number> = {
  PERSISTED: 1,
  ACCEPTED: 2,
  DELIVERED: 3,
  READ: 4,
};

const messageInclude = {
  author: {
    select: { id: true, name: true, email: true, avatarUrl: true },
  },
  parent: {
    select: {
      id: true,
      content: true,
      deletedAt: true,
      author: { select: { id: true, name: true } },
    },
  },
  reactions: {
    select: { emoji: true, userId: true },
  },
  attachments: {
    select: { id: true, filename: true, mimeType: true, sizeBytes: true },
  },
} satisfies Prisma.MessageInclude;

type MessageWithRelations = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

export function serializeMessage(msg: MessageWithRelations): MessagePayload {
  const reactionMap = new Map<string, string[]>();
  for (const r of msg.reactions) {
    const list = reactionMap.get(r.emoji) ?? [];
    list.push(r.userId);
    reactionMap.set(r.emoji, list);
  }

  return {
    id: msg.id,
    channelId: msg.channelId,
    authorId: msg.authorId,
    author: msg.author,
    clientMessageId: msg.clientMessageId,
    seq: msg.seq,
    content: msg.deletedAt ? '[message deleted]' : msg.content,
    deliveryState: msg.deliveryState,
    parentId: msg.parentId,
    parent: msg.parent
      ? {
          id: msg.parent.id,
          content: msg.parent.deletedAt ? '[message deleted]' : msg.parent.content,
          author: msg.parent.author,
        }
      : null,
    editedAt: msg.editedAt?.toISOString() ?? null,
    deletedAt: msg.deletedAt?.toISOString() ?? null,
    createdAt: msg.createdAt.toISOString(),
    reactions: Array.from(reactionMap.entries()).map(([emoji, userIds]) => ({
      emoji,
      userIds,
      count: userIds.length,
    })),
    attachments: msg.attachments.map((a) => ({
      id: a.id,
      filename: a.filename,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      url: `/api/attachments/${a.id}`,
    })),
  };
}

export async function assertChannelAccess(
  userId: string,
  channelId: string,
): Promise<{
  channel: { id: string; workspaceId: string; type: string; name: string; lastSeq: number };
  workspaceRole: WorkspaceRole;
}> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: {
      id: true,
      workspaceId: true,
      type: true,
      name: true,
      lastSeq: true,
      workspace: {
        select: {
          members: {
            where: { userId },
            select: { role: true },
            take: 1,
          },
        },
      },
      members: {
        where: { userId },
        select: { id: true },
        take: 1,
      },
    },
  });

  if (!channel) {
    throw new AppError(404, 'CHANNEL_NOT_FOUND', 'Channel not found');
  }

  const wsMembership = channel.workspace.members[0];
  if (!wsMembership) {
    throw new AppError(403, 'NOT_WORKSPACE_MEMBER', 'You do not have access to this workspace');
  }

  const isChannelMember = channel.members.length > 0;
  if (channel.type === 'PUBLIC') {
    if (!isChannelMember) {
      await prisma.channelMember
        .createMany({
          data: [{ channelId, userId }],
          skipDuplicates: true,
        })
        .catch(() => {});
    }
  } else if (!isChannelMember) {
    throw new AppError(403, 'NOT_CHANNEL_MEMBER', 'You are not a member of this channel');
  }

  return {
    channel: {
      id: channel.id,
      workspaceId: channel.workspaceId,
      type: channel.type,
      name: channel.name,
      lastSeq: channel.lastSeq,
    },
    workspaceRole: wsMembership.role,
  };
}

export interface SendMessageParams {
  userId: string;
  channelId: string;
  clientMessageId: string;
  content: string;
  parentId?: string | null;
  attachmentIds?: string[];
}

export async function sendMessage(params: SendMessageParams): Promise<{
  message: MessagePayload;
  workspaceId: string;
  duplicate: boolean;
}> {
  const { channel } = await assertChannelAccess(params.userId, params.channelId);
  const cleanContent = params.content.replace(/\0/g, '').trim();
  if (!cleanContent) {
    throw new AppError(400, 'EMPTY_MESSAGE', 'Message content cannot be empty');
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Idempotency check before incrementing channel sequence
      const existing = await tx.message.findUnique({
        where: {
          channelId_clientMessageId: {
            channelId: params.channelId,
            clientMessageId: params.clientMessageId,
          },
        },
        include: messageInclude,
      });

      if (existing) {
        return { message: existing, duplicate: true };
      }

      if (params.parentId) {
        const parent = await tx.message.findUnique({
          where: { id: params.parentId },
          select: { channelId: true },
        });
        if (!parent || parent.channelId !== params.channelId) {
          throw new AppError(400, 'INVALID_PARENT', 'Reply parent message not found in channel');
        }
      }

      // Atomic per-channel sequence assignment (row lock on Channel row)
      const updatedChannel = await tx.channel.update({
        where: { id: params.channelId },
        data: { lastSeq: { increment: 1 } },
        select: { lastSeq: true },
      });

      const created = await tx.message.create({
        data: {
          channelId: params.channelId,
          authorId: params.userId,
          clientMessageId: params.clientMessageId,
          seq: updatedChannel.lastSeq,
          content: cleanContent,
          deliveryState: 'PERSISTED',
          parentId: params.parentId ?? null,
        },
      });

      if (params.attachmentIds && params.attachmentIds.length > 0) {
        const attachments = await tx.attachment.findMany({
          where: {
            id: { in: params.attachmentIds },
            channelId: params.channelId,
            uploaderId: params.userId,
            messageId: null,
          },
          select: { id: true },
        });
        if (attachments.length !== params.attachmentIds.length) {
          throw new AppError(400, 'INVALID_ATTACHMENTS', 'One or more attachments are invalid');
        }
        await tx.attachment.updateMany({
          where: { id: { in: params.attachmentIds } },
          data: { messageId: created.id },
        });
      }

      await tx.channelMember.updateMany({
        where: {
          channelId: params.channelId,
          userId: params.userId,
          lastReadSeq: { lt: updatedChannel.lastSeq },
        },
        data: { lastReadSeq: updatedChannel.lastSeq },
      });

      const full = await tx.message.findUniqueOrThrow({
        where: { id: created.id },
        include: messageInclude,
      });

      return { message: full, duplicate: false };
    });

    return {
      message: serializeMessage(result.message),
      workspaceId: channel.workspaceId,
      duplicate: result.duplicate,
    };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const existing = await prisma.message.findUnique({
        where: {
          channelId_clientMessageId: {
            channelId: params.channelId,
            clientMessageId: params.clientMessageId,
          },
        },
        include: messageInclude,
      });
      if (existing) {
        return {
          message: serializeMessage(existing),
          workspaceId: channel.workspaceId,
          duplicate: true,
        };
      }
    }
    throw err;
  }
}

export async function getMessagesByCursor(
  userId: string,
  channelId: string,
  cursor?: number,
  limit = 50,
): Promise<{ messages: MessagePayload[]; nextCursor: number | null }> {
  await assertChannelAccess(userId, channelId);

  const rows = await prisma.message.findMany({
    where: {
      channelId,
      ...(cursor ? { seq: { lt: cursor } } : {}),
    },
    orderBy: { seq: 'desc' },
    take: limit + 1,
    include: messageInclude,
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore && page.length > 0 ? page[page.length - 1]!.seq : null;

  return {
    messages: page.reverse().map(serializeMessage),
    nextCursor,
  };
}

export async function getBackfillMessages(
  userId: string,
  requests: Array<{ channelId: string; lastSeenSeq: number }>,
): Promise<Record<string, MessagePayload[]>> {
  const result: Record<string, MessagePayload[]> = {};

  for (const req of requests) {
    await assertChannelAccess(userId, req.channelId);
    const missed = await prisma.message.findMany({
      where: {
        channelId: req.channelId,
        seq: { gt: req.lastSeenSeq },
      },
      orderBy: { seq: 'asc' },
      take: 200,
      include: messageInclude,
    });
    result[req.channelId] = missed.map(serializeMessage);
  }

  return result;
}

export async function advanceDeliveryState(
  userId: string,
  messageId: string,
  nextState: DeliveryState,
): Promise<{ messageId: string; channelId: string; deliveryState: DeliveryState } | null> {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    select: { id: true, channelId: true, authorId: true, deliveryState: true },
  });
  if (!msg) return null;

  await assertChannelAccess(userId, msg.channelId);
  if (msg.authorId === userId) return null;

  if (DELIVERY_RANK[nextState] <= DELIVERY_RANK[msg.deliveryState]) {
    return null;
  }

  const updated = await prisma.message.update({
    where: { id: msg.id },
    data: { deliveryState: nextState },
    select: { id: true, channelId: true, deliveryState: true },
  });

  return {
    messageId: updated.id,
    channelId: updated.channelId,
    deliveryState: updated.deliveryState,
  };
}

export async function markChannelRead(
  userId: string,
  channelId: string,
  seq: number,
): Promise<{ channelId: string; userId: string; lastReadSeq: number }> {
  const { channel } = await assertChannelAccess(userId, channelId);
  const clampedSeq = Math.min(seq, channel.lastSeq);

  await prisma.$transaction(async (tx) => {
    await tx.channelMember.updateMany({
      where: {
        channelId,
        userId,
        lastReadSeq: { lt: clampedSeq },
      },
      data: { lastReadSeq: clampedSeq },
    });

    await tx.message.updateMany({
      where: {
        channelId,
        seq: { lte: clampedSeq },
        authorId: { not: userId },
        deliveryState: { in: ['PERSISTED', 'ACCEPTED', 'DELIVERED'] },
      },
      data: { deliveryState: 'READ' },
    });
  });

  return { channelId, userId, lastReadSeq: clampedSeq };
}

export async function editMessage(
  userId: string,
  messageId: string,
  content: string,
): Promise<MessagePayload> {
  const existing = await prisma.message.findUnique({ where: { id: messageId } });
  if (!existing) {
    throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found');
  }
  await assertChannelAccess(userId, existing.channelId);
  if (existing.authorId !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only edit your own messages');
  }
  if (existing.deletedAt) {
    throw new AppError(400, 'MESSAGE_DELETED', 'Cannot edit a deleted message');
  }

  const clean = content.replace(/\0/g, '').trim();
  if (!clean) {
    throw new AppError(400, 'EMPTY_MESSAGE', 'Message content cannot be empty');
  }

  const updated = await prisma.message.update({
    where: { id: messageId },
    data: { content: clean, editedAt: new Date() },
    include: messageInclude,
  });

  return serializeMessage(updated);
}

export async function deleteMessage(
  userId: string,
  messageId: string,
): Promise<MessagePayload> {
  const existing = await prisma.message.findUnique({ where: { id: messageId } });
  if (!existing) {
    throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found');
  }
  const { workspaceRole } = await assertChannelAccess(userId, existing.channelId);
  const canDelete =
    existing.authorId === userId || workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';
  if (!canDelete) {
    throw new AppError(403, 'FORBIDDEN', 'Insufficient permission to delete message');
  }

  const updated = await prisma.message.update({
    where: { id: messageId },
    data: { deletedAt: new Date() },
    include: messageInclude,
  });

  return serializeMessage(updated);
}

export async function toggleReaction(
  userId: string,
  messageId: string,
  emoji: string,
): Promise<MessagePayload> {
  const msg = await prisma.message.findUnique({ where: { id: messageId } });
  if (!msg) {
    throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Message not found');
  }
  await assertChannelAccess(userId, msg.channelId);

  const existing = await prisma.messageReaction.findUnique({
    where: {
      messageId_userId_emoji: { messageId, userId, emoji },
    },
  });

  if (existing) {
    await prisma.messageReaction.delete({ where: { id: existing.id } });
  } else {
    await prisma.messageReaction.create({
      data: { messageId, userId, emoji },
    });
  }

  const full = await prisma.message.findUniqueOrThrow({
    where: { id: messageId },
    include: messageInclude,
  });

  return serializeMessage(full);
}

export async function searchMessages(
  userId: string,
  params: { workspaceId: string; channelId?: string; q: string; limit: number },
) {
  await assertWorkspaceMember(userId, params.workspaceId, 'MEMBER');

  if (params.channelId) {
    const ch = await assertChannelAccess(userId, params.channelId);
    if (ch.channel.workspaceId !== params.workspaceId) {
      throw new AppError(400, 'CHANNEL_MISMATCH', 'Channel does not belong to workspace');
    }
  }

  const channelFilter = params.channelId
    ? Prisma.sql`AND m.channel_id = ${params.channelId}::uuid`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      channel_id: string;
      channel_name: string;
      channel_type: string;
      author_id: string;
      author_name: string;
      seq: number;
      content: string;
      created_at: Date;
      rank: number;
    }>
  >`
    SELECT
      m.id,
      m.channel_id,
      c.name AS channel_name,
      c.type::text AS channel_type,
      m.author_id,
      u.name AS author_name,
      m.seq,
      m.content,
      m.created_at,
      ts_rank(m.search_vector, plainto_tsquery('english', ${params.q})) AS rank
    FROM messages m
    INNER JOIN channels c ON c.id = m.channel_id
    INNER JOIN users u ON u.id = m.author_id
    LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = ${userId}::uuid
    WHERE c.workspace_id = ${params.workspaceId}::uuid
      AND m.deleted_at IS NULL
      AND (c.type = 'PUBLIC' OR cm.id IS NOT NULL)
      ${channelFilter}
      AND m.search_vector @@ plainto_tsquery('english', ${params.q})
    ORDER BY rank DESC, m.created_at DESC
    LIMIT ${params.limit}
  `;

  return rows.map((r) => ({
    id: r.id,
    channelId: r.channel_id,
    channelName: r.channel_name,
    channelType: r.channel_type,
    authorId: r.author_id,
    authorName: r.author_name,
    seq: r.seq,
    content: r.content,
    createdAt: r.created_at.toISOString(),
    rank: Number(r.rank),
  }));
}
