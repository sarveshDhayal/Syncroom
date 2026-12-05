import { Router } from 'express';
import {
  createTaskCommentSchema,
  createTaskSchema,
  updateTaskSchema,
} from '@syncroom/shared';
import { parseUuidParam } from '../lib/params';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertWorkspaceMember, requireWorkspaceMember } from '../middleware/rbac';
import { getIO } from '../socket/ioRef';

export const tasksRouter = Router();

tasksRouter.use(requireAuth);

async function assertTaskAccess(userId: string, taskId: string) {
  const task = await prisma.task.findUnique({ where: { id: taskId } });
  if (!task) {
    throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found');
  }
  const membership = await assertWorkspaceMember(userId, task.workspaceId, 'MEMBER');
  return { task, workspaceRole: membership.role };
}

tasksRouter.get(
  '/workspaces/:workspaceId/tasks',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const tasks = await prisma.task.findMany({
        where: { workspaceId },
        include: {
          assignee: { select: { id: true, name: true, email: true, avatarUrl: true } },
          creator: { select: { id: true, name: true } },
          linkedMessage: { select: { id: true, channelId: true, content: true, seq: true } },
          linkedDocument: { select: { id: true, title: true } },
          _count: { select: { comments: true } },
        },
        orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
      });

      res.status(200).json({
        tasks: tasks.map((t) => ({
          id: t.id,
          workspaceId: t.workspaceId,
          title: t.title,
          description: t.description,
          status: t.status,
          priority: t.priority,
          position: t.position,
          assigneeId: t.assigneeId,
          assignee: t.assignee,
          creator: t.creator,
          deadline: t.deadline?.toISOString() ?? null,
          linkedMessage: t.linkedMessage,
          linkedDocument: t.linkedDocument,
          commentCount: t._count.comments,
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

tasksRouter.post(
  '/workspaces/:workspaceId/tasks',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const input = createTaskSchema.parse(req.body);

      if (input.assigneeId) {
        await assertWorkspaceMember(input.assigneeId, workspaceId, 'MEMBER');
      }

      if (input.linkedDocumentId) {
        const doc = await prisma.document.findUnique({
          where: { id: input.linkedDocumentId },
          select: { workspaceId: true },
        });
        if (!doc || doc.workspaceId !== workspaceId) {
          throw new AppError(400, 'INVALID_LINK', 'Linked document not found in workspace');
        }
      }

      if (input.linkedMessageId) {
        const msg = await prisma.message.findUnique({
          where: { id: input.linkedMessageId },
          select: { channel: { select: { workspaceId: true } } },
        });
        if (!msg || msg.channel.workspaceId !== workspaceId) {
          throw new AppError(400, 'INVALID_LINK', 'Linked message not found in workspace');
        }
      }

      const task = await prisma.$transaction(async (tx) => {
        const countInCol = await tx.task.count({
          where: { workspaceId, status: input.status },
        });

        const created = await tx.task.create({
          data: {
            workspaceId,
            title: input.title,
            description: input.description ?? null,
            status: input.status,
            priority: input.priority,
            position: countInCol,
            assigneeId: input.assigneeId ?? null,
            creatorId: req.auth!.userId,
            deadline: input.deadline ? new Date(input.deadline) : null,
            linkedMessageId: input.linkedMessageId ?? null,
            linkedDocumentId: input.linkedDocumentId ?? null,
          },
          include: {
            assignee: { select: { id: true, name: true, email: true, avatarUrl: true } },
            creator: { select: { id: true, name: true } },
          },
        });

        await tx.taskActivity.create({
          data: {
            taskId: created.id,
            actorId: req.auth!.userId,
            action: 'task.created',
            metadata: { status: created.status, priority: created.priority },
          },
        });

        return created;
      });

      getIO()?.to(`workspace:${workspaceId}`).emit('task:updated', { workspaceId, taskId: task.id });

      res.status(201).json({
        task: {
          ...task,
          deadline: task.deadline?.toISOString() ?? null,
          createdAt: task.createdAt.toISOString(),
          updatedAt: task.updatedAt.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

tasksRouter.get('/tasks/:taskId', async (req, res, next) => {
  try {
    const taskId = parseUuidParam(req.params.taskId, 'taskId');
    await assertTaskAccess(req.auth!.userId, taskId);

    const task = await prisma.task.findUniqueOrThrow({
      where: { id: taskId },
      include: {
        assignee: { select: { id: true, name: true, email: true, avatarUrl: true } },
        creator: { select: { id: true, name: true } },
        linkedMessage: { select: { id: true, channelId: true, content: true, seq: true } },
        linkedDocument: { select: { id: true, title: true } },
        comments: {
          orderBy: { createdAt: 'asc' },
          include: { author: { select: { id: true, name: true, avatarUrl: true } } },
        },
        activities: {
          orderBy: { createdAt: 'desc' },
          take: 30,
          include: { actor: { select: { id: true, name: true } } },
        },
      },
    });

    res.status(200).json({
      task: {
        ...task,
        deadline: task.deadline?.toISOString() ?? null,
        createdAt: task.createdAt.toISOString(),
        updatedAt: task.updatedAt.toISOString(),
        comments: task.comments.map((c) => ({
          ...c,
          createdAt: c.createdAt.toISOString(),
        })),
        activities: task.activities.map((a) => ({
          ...a,
          createdAt: a.createdAt.toISOString(),
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

tasksRouter.patch('/tasks/:taskId', async (req, res, next) => {
  try {
    const taskId = parseUuidParam(req.params.taskId, 'taskId');
    const { task: existing } = await assertTaskAccess(req.auth!.userId, taskId);
    const input = updateTaskSchema.parse(req.body);

    if (input.assigneeId) {
      await assertWorkspaceMember(input.assigneeId, existing.workspaceId, 'MEMBER');
    }

    const updated = await prisma.$transaction(async (tx) => {
      const nextTask = await tx.task.update({
        where: { id: taskId },
        data: {
          title: input.title,
          description: input.description,
          status: input.status,
          priority: input.priority,
          position: input.position,
          assigneeId: input.assigneeId,
          deadline:
            input.deadline === undefined
              ? undefined
              : input.deadline === null
                ? null
                : new Date(input.deadline),
          linkedMessageId: input.linkedMessageId,
          linkedDocumentId: input.linkedDocumentId,
        },
        include: {
          assignee: { select: { id: true, name: true, email: true, avatarUrl: true } },
          creator: { select: { id: true, name: true } },
        },
      });

      if (input.status && input.status !== existing.status) {
        await tx.taskActivity.create({
          data: {
            taskId,
            actorId: req.auth!.userId,
            action: 'task.status_changed',
            metadata: { from: existing.status, to: input.status },
          },
        });
      }

      if (input.assigneeId !== undefined && input.assigneeId !== existing.assigneeId) {
        await tx.taskActivity.create({
          data: {
            taskId,
            actorId: req.auth!.userId,
            action: 'task.assignee_changed',
            metadata: { assigneeId: input.assigneeId },
          },
        });
      }

      return nextTask;
    });

    getIO()
      ?.to(`workspace:${existing.workspaceId}`)
      .emit('task:updated', { workspaceId: existing.workspaceId, taskId });

    res.status(200).json({
      task: {
        ...updated,
        deadline: updated.deadline?.toISOString() ?? null,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

tasksRouter.delete('/tasks/:taskId', async (req, res, next) => {
  try {
    const taskId = parseUuidParam(req.params.taskId, 'taskId');
    const { task, workspaceRole } = await assertTaskAccess(req.auth!.userId, taskId);
    if (
      task.creatorId !== req.auth!.userId &&
      workspaceRole !== 'OWNER' &&
      workspaceRole !== 'ADMIN'
    ) {
      throw new AppError(403, 'FORBIDDEN', 'Only creator or admin can delete task');
    }

    await prisma.task.delete({ where: { id: taskId } });
    getIO()
      ?.to(`workspace:${task.workspaceId}`)
      .emit('task:updated', { workspaceId: task.workspaceId, taskId });

    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});

tasksRouter.post('/tasks/:taskId/comments', async (req, res, next) => {
  try {
    const taskId = parseUuidParam(req.params.taskId, 'taskId');
    const { task } = await assertTaskAccess(req.auth!.userId, taskId);
    const input = createTaskCommentSchema.parse(req.body);

    const comment = await prisma.$transaction(async (tx) => {
      const created = await tx.taskComment.create({
        data: {
          taskId,
          authorId: req.auth!.userId,
          content: input.content,
        },
        include: {
          author: { select: { id: true, name: true, avatarUrl: true } },
        },
      });

      await tx.taskActivity.create({
        data: {
          taskId,
          actorId: req.auth!.userId,
          action: 'task.commented',
          metadata: { commentId: created.id },
        },
      });

      return created;
    });

    getIO()
      ?.to(`workspace:${task.workspaceId}`)
      .emit('task:updated', { workspaceId: task.workspaceId, taskId });

    res.status(201).json({
      comment: {
        ...comment,
        createdAt: comment.createdAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});
