import crypto from 'crypto';
import { Router } from 'express';
import {
  createInviteSchema,
  createWorkspaceSchema,
  updateMemberRoleSchema,
  updateWorkspaceSchema,
} from '@syncroom/shared';
import { recordAuditLog } from '../lib/audit';
import { parseUuidParam } from '../lib/params';
import { prisma } from '../lib/prisma';
import { generateOpaqueToken, hashOpaqueToken } from '../lib/tokens';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { getRoleRank, requireWorkspaceMember } from '../middleware/rbac';
import { getWorkspacePresence } from '../services/presenceService';

function toSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base || 'workspace'}-${suffix}`;
}

export const workspacesRouter = Router();

workspacesRouter.use(requireAuth);

// List user's workspaces
workspacesRouter.get('/', async (req, res, next) => {
  try {
    const memberships = await prisma.workspaceMember.findMany({
      where: { userId: req.auth!.userId },
      include: {
        workspace: {
          include: {
            _count: {
              select: { members: true, channels: true },
            },
          },
        },
      },
      orderBy: { joinedAt: 'asc' },
    });

    res.status(200).json({
      workspaces: memberships.map((m) => ({
        id: m.workspace.id,
        name: m.workspace.name,
        slug: m.workspace.slug,
        role: m.role,
        memberCount: m.workspace._count.members,
        channelCount: m.workspace._count.channels,
        createdAt: m.workspace.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// Create workspace with default #general and #engineering channels
workspacesRouter.post('/', async (req, res, next) => {
  try {
    const input = createWorkspaceSchema.parse(req.body);
    const slug = input.slug ? input.slug : toSlug(input.name);

    if (input.slug) {
      const existing = await prisma.workspace.findUnique({ where: { slug } });
      if (existing) {
        throw new AppError(409, 'SLUG_EXISTS', 'Workspace slug already exists');
      }
    }

    const userId = req.auth!.userId;

    const result = await prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({
        data: {
          name: input.name,
          slug,
        },
      });

      await tx.workspaceMember.create({
        data: {
          workspaceId: workspace.id,
          userId,
          role: 'OWNER',
        },
      });

      const general = await tx.channel.create({
        data: {
          workspaceId: workspace.id,
          name: 'general',
          description: 'Team-wide announcements and engineering updates',
          type: 'PUBLIC',
          createdById: userId,
        },
      });

      const engineering = await tx.channel.create({
        data: {
          workspaceId: workspace.id,
          name: 'engineering',
          description: 'Architecture, incidents, and code reviews',
          type: 'PUBLIC',
          createdById: userId,
        },
      });

      await tx.channelMember.createMany({
        data: [
          { channelId: general.id, userId },
          { channelId: engineering.id, userId },
        ],
      });

      await recordAuditLog(
        {
          workspaceId: workspace.id,
          actorId: userId,
          action: 'workspace.created',
          targetType: 'workspace',
          targetId: workspace.id,
          metadata: { name: workspace.name, slug: workspace.slug },
          ipAddress: req.ip || null,
        },
        tx,
      );

      return workspace;
    });

    res.status(201).json({
      workspace: {
        id: result.id,
        name: result.name,
        slug: result.slug,
        role: 'OWNER',
        createdAt: result.createdAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// Preview an invite before accepting/rejecting
workspacesRouter.get('/invites/:token', async (req, res, next) => {
  try {
    const token = req.params.token;
    if (!token || token.length < 16) {
      throw new AppError(400, 'INVALID_INVITE', 'Invalid invite token');
    }

    const tokenHash = hashOpaqueToken(token);
    const invite = await prisma.workspaceInvite.findUnique({
      where: { tokenHash },
      include: {
        workspace: { select: { id: true, name: true, slug: true } },
        createdBy: { select: { id: true, name: true } },
      },
    });

    if (!invite) {
      throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite link does not exist');
    }

    const expired = invite.expiresAt.getTime() <= Date.now();
    const exhausted = invite.usesCount >= invite.maxUses;
    const revoked = invite.revokedAt !== null;

    res.status(200).json({
      invite: {
        id: invite.id,
        role: invite.role,
        expiresAt: invite.expiresAt.toISOString(),
        valid: !expired && !exhausted && !revoked,
        workspace: invite.workspace,
        invitedBy: invite.createdBy,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Accept an invite link
workspacesRouter.post('/invites/:token/accept', async (req, res, next) => {
  try {
    const token = req.params.token;
    if (!token || token.length < 16) {
      throw new AppError(400, 'INVALID_INVITE', 'Invalid invite token');
    }

    const tokenHash = hashOpaqueToken(token);
    const userId = req.auth!.userId;

    const result = await prisma.$transaction(async (tx) => {
      const invite = await tx.workspaceInvite.findUnique({
        where: { tokenHash },
        include: { workspace: true },
      });

      if (!invite) {
        throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite link does not exist');
      }
      if (invite.revokedAt !== null) {
        throw new AppError(410, 'INVITE_REVOKED', 'This invite link has been revoked');
      }
      if (invite.expiresAt.getTime() <= Date.now()) {
        throw new AppError(410, 'INVITE_EXPIRED', 'This invite link has expired');
      }
      if (invite.usesCount >= invite.maxUses) {
        throw new AppError(410, 'INVITE_EXHAUSTED', 'This invite link has reached maximum uses');
      }

      const existingMembership = await tx.workspaceMember.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: invite.workspaceId,
            userId,
          },
        },
      });

      if (existingMembership) {
        return { workspace: invite.workspace, membership: existingMembership, alreadyMember: true };
      }

      await tx.workspaceInvite.update({
        where: { id: invite.id },
        data: { usesCount: { increment: 1 } },
      });

      const membership = await tx.workspaceMember.create({
        data: {
          workspaceId: invite.workspaceId,
          userId,
          role: invite.role,
        },
      });

      // Automatically join all PUBLIC channels in the workspace
      const publicChannels = await tx.channel.findMany({
        where: { workspaceId: invite.workspaceId, type: 'PUBLIC' },
        select: { id: true },
      });

      if (publicChannels.length > 0) {
        await tx.channelMember.createMany({
          data: publicChannels.map((c) => ({ channelId: c.id, userId })),
          skipDuplicates: true,
        });
      }

      await recordAuditLog(
        {
          workspaceId: invite.workspaceId,
          actorId: userId,
          action: 'workspace.invite_accepted',
          targetType: 'workspace_invite',
          targetId: invite.id,
          metadata: { role: invite.role },
          ipAddress: req.ip || null,
        },
        tx,
      );

      return { workspace: invite.workspace, membership, alreadyMember: false };
    });

    res.status(200).json({
      workspace: {
        id: result.workspace.id,
        name: result.workspace.name,
        slug: result.workspace.slug,
        role: result.membership.role,
      },
      alreadyMember: result.alreadyMember,
    });
  } catch (err) {
    next(err);
  }
});

// Reject an invite link
workspacesRouter.post('/invites/:token/reject', async (req, res, next) => {
  try {
    const token = req.params.token;
    if (!token || token.length < 16) {
      throw new AppError(400, 'INVALID_INVITE', 'Invalid invite token');
    }

    const tokenHash = hashOpaqueToken(token);
    const invite = await prisma.workspaceInvite.findUnique({ where: { tokenHash } });
    if (!invite) {
      throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite link does not exist');
    }

    await recordAuditLog({
      workspaceId: invite.workspaceId,
      actorId: req.auth!.userId,
      action: 'workspace.invite_rejected',
      targetType: 'workspace_invite',
      targetId: invite.id,
      ipAddress: req.ip || null,
    });

    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Get workspace details
workspacesRouter.get('/:workspaceId', requireWorkspaceMember('MEMBER'), async (req, res, next) => {
  try {
    const workspaceId = req.workspaceMembership!.workspaceId;
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      include: {
        _count: {
          select: { members: true, channels: true, documents: true, tasks: true },
        },
      },
    });

    if (!workspace) {
      throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
    }

    res.status(200).json({
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        role: req.workspaceMembership!.role,
        counts: workspace._count,
        createdAt: workspace.createdAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// Update workspace settings (ADMIN+)
workspacesRouter.patch('/:workspaceId', requireWorkspaceMember('ADMIN'), async (req, res, next) => {
  try {
    const workspaceId = req.workspaceMembership!.workspaceId;
    const input = updateWorkspaceSchema.parse(req.body);

    const workspace = await prisma.$transaction(async (tx) => {
      const updated = await tx.workspace.update({
        where: { id: workspaceId },
        data: { name: input.name },
      });

      await recordAuditLog(
        {
          workspaceId,
          actorId: req.auth!.userId,
          action: 'workspace.updated',
          targetType: 'workspace',
          targetId: workspaceId,
          metadata: { name: input.name },
          ipAddress: req.ip || null,
        },
        tx,
      );

      return updated;
    });

    res.status(200).json({
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
      },
    });
  } catch (err) {
    next(err);
  }
});

// List workspace members
workspacesRouter.get(
  '/:workspaceId/members',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const members = await prisma.workspaceMember.findMany({
        where: { workspaceId },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              avatarUrl: true,
            },
          },
        },
        orderBy: { joinedAt: 'asc' },
      });

      res.status(200).json({
        members: members.map((m) => ({
          id: m.id,
          userId: m.userId,
          role: m.role,
          joinedAt: m.joinedAt.toISOString(),
          user: m.user,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

// Update a member's role (ADMIN+ with hierarchy rules)
workspacesRouter.patch(
  '/:workspaceId/members/:userId',
  requireWorkspaceMember('ADMIN'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const targetUserId = parseUuidParam(req.params.userId, 'userId');
      const input = updateMemberRoleSchema.parse(req.body);
      const actorRole = req.workspaceMembership!.role;

      if (targetUserId === req.auth!.userId) {
        throw new AppError(400, 'CANNOT_CHANGE_OWN_ROLE', 'You cannot change your own role');
      }

      const updated = await prisma.$transaction(async (tx) => {
        const target = await tx.workspaceMember.findUnique({
          where: {
            workspaceId_userId: { workspaceId, userId: targetUserId },
          },
        });

        if (!target) {
          throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found');
        }

        if (getRoleRank(actorRole) <= getRoleRank(target.role) && actorRole !== 'OWNER') {
          throw new AppError(
            403,
            'INSUFFICIENT_ROLE',
            'Cannot modify a member with equal or higher role',
          );
        }

        if (input.role === 'OWNER' && actorRole !== 'OWNER') {
          throw new AppError(403, 'INSUFFICIENT_ROLE', 'Only owners can assign OWNER role');
        }

        const nextMember = await tx.workspaceMember.update({
          where: { id: target.id },
          data: { role: input.role },
          include: {
            user: { select: { id: true, email: true, name: true, avatarUrl: true } },
          },
        });

        await recordAuditLog(
          {
            workspaceId,
            actorId: req.auth!.userId,
            action: 'workspace.role_changed',
            targetType: 'workspace_member',
            targetId: targetUserId,
            metadata: { previousRole: target.role, newRole: input.role },
            ipAddress: req.ip || null,
          },
          tx,
        );

        return nextMember;
      });

      res.status(200).json({
        member: {
          id: updated.id,
          userId: updated.userId,
          role: updated.role,
          user: updated.user,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// Remove a member or leave workspace
workspacesRouter.delete(
  '/:workspaceId/members/:userId',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const targetUserId = parseUuidParam(req.params.userId, 'userId');
      const actorId = req.auth!.userId;
      const actorRole = req.workspaceMembership!.role;
      const isSelf = targetUserId === actorId;

      if (!isSelf && getRoleRank(actorRole) < getRoleRank('ADMIN')) {
        throw new AppError(403, 'INSUFFICIENT_ROLE', 'Only admins or owners can remove members');
      }

      await prisma.$transaction(async (tx) => {
        const target = await tx.workspaceMember.findUnique({
          where: {
            workspaceId_userId: { workspaceId, userId: targetUserId },
          },
        });

        if (!target) {
          throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found');
        }

        if (!isSelf && getRoleRank(actorRole) <= getRoleRank(target.role) && actorRole !== 'OWNER') {
          throw new AppError(
            403,
            'INSUFFICIENT_ROLE',
            'Cannot remove a member with equal or higher role',
          );
        }

        if (target.role === 'OWNER') {
          const ownerCount = await tx.workspaceMember.count({
            where: { workspaceId, role: 'OWNER' },
          });
          if (ownerCount <= 1) {
            throw new AppError(
              400,
              'LAST_OWNER',
              'Cannot remove the last owner of the workspace',
            );
          }
        }

        await tx.workspaceMember.delete({ where: { id: target.id } });
        await tx.channelMember.deleteMany({
          where: {
            userId: targetUserId,
            channel: { workspaceId },
          },
        });

        await recordAuditLog(
          {
            workspaceId,
            actorId,
            action: isSelf ? 'workspace.member_left' : 'workspace.member_removed',
            targetType: 'user',
            targetId: targetUserId,
            metadata: { removedRole: target.role },
            ipAddress: req.ip || null,
          },
          tx,
        );
      });

      res.status(200).json({ success: true });
    } catch (err) {
      next(err);
    }
  },
);

// List invites (ADMIN+)
workspacesRouter.get(
  '/:workspaceId/invites',
  requireWorkspaceMember('ADMIN'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const invites = await prisma.workspaceInvite.findMany({
        where: { workspaceId },
        include: { createdBy: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });

      res.status(200).json({
        invites: invites.map((inv) => ({
          id: inv.id,
          role: inv.role,
          expiresAt: inv.expiresAt.toISOString(),
          maxUses: inv.maxUses,
          usesCount: inv.usesCount,
          revokedAt: inv.revokedAt?.toISOString() ?? null,
          createdAt: inv.createdAt.toISOString(),
          createdBy: inv.createdBy,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

// Create invite link (ADMIN+)
workspacesRouter.post(
  '/:workspaceId/invites',
  requireWorkspaceMember('ADMIN'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const input = createInviteSchema.parse(req.body);

      if (input.role === 'OWNER' && req.workspaceMembership!.role !== 'OWNER') {
        throw new AppError(403, 'INSUFFICIENT_ROLE', 'Only owners can create OWNER invites');
      }

      const { raw, hash } = generateOpaqueToken();
      const expiresAt = new Date(Date.now() + input.expiresInHours * 3600 * 1000);

      const invite = await prisma.$transaction(async (tx) => {
        const created = await tx.workspaceInvite.create({
          data: {
            workspaceId,
            createdById: req.auth!.userId,
            tokenHash: hash,
            role: input.role,
            expiresAt,
            maxUses: input.maxUses,
          },
        });

        await recordAuditLog(
          {
            workspaceId,
            actorId: req.auth!.userId,
            action: 'workspace.invite_created',
            targetType: 'workspace_invite',
            targetId: created.id,
            metadata: { role: input.role, expiresAt: expiresAt.toISOString(), maxUses: input.maxUses },
            ipAddress: req.ip || null,
          },
          tx,
        );

        return created;
      });

      res.status(201).json({
        invite: {
          id: invite.id,
          token: raw,
          role: invite.role,
          expiresAt: invite.expiresAt.toISOString(),
          maxUses: invite.maxUses,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// Revoke an invite (ADMIN+)
workspacesRouter.delete(
  '/:workspaceId/invites/:inviteId',
  requireWorkspaceMember('ADMIN'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const inviteId = parseUuidParam(req.params.inviteId, 'inviteId');

      const invite = await prisma.workspaceInvite.findUnique({ where: { id: inviteId } });
      if (!invite || invite.workspaceId !== workspaceId) {
        throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite not found');
      }

      await prisma.$transaction(async (tx) => {
        await tx.workspaceInvite.update({
          where: { id: inviteId },
          data: { revokedAt: new Date() },
        });
        await recordAuditLog(
          {
            workspaceId,
            actorId: req.auth!.userId,
            action: 'workspace.invite_revoked',
            targetType: 'workspace_invite',
            targetId: inviteId,
            ipAddress: req.ip || null,
          },
          tx,
        );
      });

      res.status(200).json({ success: true });
    } catch (err) {
      next(err);
    }
  },
);

// Live presence for workspace members
workspacesRouter.get(
  '/:workspaceId/presence',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const presence = await getWorkspacePresence(workspaceId);
      res.status(200).json({ presence });
    } catch (err) {
      next(err);
    }
  },
);

// Audit log (ADMIN+)
workspacesRouter.get(
  '/:workspaceId/audit-logs',
  requireWorkspaceMember('ADMIN'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const logs = await prisma.auditLog.findMany({
        where: { workspaceId },
        include: {
          actor: { select: { id: true, name: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });

      res.status(200).json({
        auditLogs: logs.map((l) => ({
          id: l.id,
          action: l.action,
          targetType: l.targetType,
          targetId: l.targetId,
          metadata: l.metadata,
          ipAddress: l.ipAddress,
          createdAt: l.createdAt.toISOString(),
          actor: l.actor,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);
