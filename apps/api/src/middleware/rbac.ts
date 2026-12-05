import type { WorkspaceRole } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { parseUuidParam } from '../lib/params';
import { prisma } from '../lib/prisma';
import { AppError } from './errorHandler';

const ROLE_RANK: Record<WorkspaceRole, number> = {
  MEMBER: 1,
  ADMIN: 2,
  OWNER: 3,
};

export function hasMinimumRole(actual: WorkspaceRole, required: WorkspaceRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export function getRoleRank(role: WorkspaceRole): number {
  return ROLE_RANK[role];
}

declare global {
  namespace Express {
    interface Request {
      workspaceMembership?: {
        workspaceId: string;
        role: WorkspaceRole;
      };
    }
  }
}

export async function assertWorkspaceMember(
  userId: string,
  workspaceId: string,
  minRole: WorkspaceRole = 'MEMBER',
): Promise<{ workspaceId: string; userId: string; role: WorkspaceRole }> {
  const membership = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: {
        workspaceId,
        userId,
      },
    },
  });

  if (!membership) {
    throw new AppError(403, 'NOT_WORKSPACE_MEMBER', 'You do not have access to this workspace');
  }

  if (!hasMinimumRole(membership.role, minRole)) {
    throw new AppError(403, 'INSUFFICIENT_ROLE', `Requires workspace ${minRole} role or higher`);
  }

  return membership;
}

export function requireWorkspaceMember(minRole: WorkspaceRole = 'MEMBER') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required');
      }
      const workspaceId = parseUuidParam(req.params.workspaceId, 'workspaceId');
      const membership = await assertWorkspaceMember(req.auth.userId, workspaceId, minRole);
      req.workspaceMembership = {
        workspaceId: membership.workspaceId,
        role: membership.role,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}
