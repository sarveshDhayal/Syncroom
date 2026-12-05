import { Router } from 'express';
import * as Y from 'yjs';
import {
  createDocumentSchema,
  createDocumentVersionSchema,
  updateDocumentSchema,
} from '@syncroom/shared';
import { parseUuidParam } from '../lib/params';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { requireWorkspaceMember } from '../middleware/rbac';
import {
  applySnapshotRestoreToDoc,
  assertDocumentAccess,
  compactDocumentSnapshot,
  loadHydratedYDoc,
} from '../services/documentService';
import { assertChannelAccess } from '../services/messageService';
import { broadcastDocumentUpdate } from '../yjs/yjsServer';

export const documentsRouter = Router();

documentsRouter.use(requireAuth);

// List workspace documents accessible to the user
documentsRouter.get(
  '/workspaces/:workspaceId/documents',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const userId = req.auth!.userId;

      const docs = await prisma.document.findMany({
        where: {
          workspaceId,
          OR: [
            { channelId: null },
            { channel: { type: 'PUBLIC' } },
            { channel: { members: { some: { userId } } } },
          ],
        },
        include: {
          createdBy: { select: { id: true, name: true } },
          channel: { select: { id: true, name: true } },
          _count: { select: { versions: true } },
        },
        orderBy: { updatedAt: 'desc' },
      });

      res.status(200).json({
        documents: docs.map((d) => ({
          id: d.id,
          workspaceId: d.workspaceId,
          channelId: d.channelId,
          channel: d.channel,
          title: d.title,
          createdBy: d.createdBy,
          versionCount: d._count.versions,
          createdAt: d.createdAt.toISOString(),
          updatedAt: d.updatedAt.toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

// Create a collaborative note
documentsRouter.post(
  '/workspaces/:workspaceId/documents',
  requireWorkspaceMember('MEMBER'),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceMembership!.workspaceId;
      const input = createDocumentSchema.parse(req.body);

      if (input.channelId) {
        const ch = await assertChannelAccess(req.auth!.userId, input.channelId);
        if (ch.channel.workspaceId !== workspaceId) {
          throw new AppError(400, 'CHANNEL_MISMATCH', 'Channel does not belong to workspace');
        }
      }

      const emptyState = Buffer.from(Y.encodeStateAsUpdate(new Y.Doc()));
      const doc = await prisma.document.create({
        data: {
          workspaceId,
          channelId: input.channelId ?? null,
          title: input.title,
          content: emptyState,
          createdById: req.auth!.userId,
        },
        include: {
          createdBy: { select: { id: true, name: true } },
        },
      });

      res.status(201).json({
        document: {
          id: doc.id,
          workspaceId: doc.workspaceId,
          channelId: doc.channelId,
          title: doc.title,
          createdBy: doc.createdBy,
          createdAt: doc.createdAt.toISOString(),
          updatedAt: doc.updatedAt.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

// Get document details & version history
documentsRouter.get('/documents/:documentId', async (req, res, next) => {
  try {
    const documentId = parseUuidParam(req.params.documentId, 'documentId');
    await assertDocumentAccess(req.auth!.userId, documentId);

    const doc = await prisma.document.findUniqueOrThrow({
      where: { id: documentId },
      include: {
        createdBy: { select: { id: true, name: true } },
        versions: {
          orderBy: { createdAt: 'desc' },
          include: { createdBy: { select: { id: true, name: true } } },
        },
      },
    });

    res.status(200).json({
      document: {
        id: doc.id,
        workspaceId: doc.workspaceId,
        channelId: doc.channelId,
        title: doc.title,
        createdBy: doc.createdBy,
        createdAt: doc.createdAt.toISOString(),
        updatedAt: doc.updatedAt.toISOString(),
        versions: doc.versions.map((v) => ({
          id: v.id,
          label: v.label,
          createdBy: v.createdBy,
          createdAt: v.createdAt.toISOString(),
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

// Rename document
documentsRouter.patch('/documents/:documentId', async (req, res, next) => {
  try {
    const documentId = parseUuidParam(req.params.documentId, 'documentId');
    await assertDocumentAccess(req.auth!.userId, documentId);
    const input = updateDocumentSchema.parse(req.body);

    const updated = await prisma.document.update({
      where: { id: documentId },
      data: { title: input.title },
    });

    res.status(200).json({
      document: {
        id: updated.id,
        title: updated.title,
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// Delete document
documentsRouter.delete('/documents/:documentId', async (req, res, next) => {
  try {
    const documentId = parseUuidParam(req.params.documentId, 'documentId');
    const { doc, workspaceRole } = await assertDocumentAccess(req.auth!.userId, documentId);
    if (
      doc.createdById !== req.auth!.userId &&
      workspaceRole !== 'OWNER' &&
      workspaceRole !== 'ADMIN'
    ) {
      throw new AppError(403, 'FORBIDDEN', 'Only creator or workspace admin can delete document');
    }

    await prisma.document.delete({ where: { id: documentId } });
    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Create named version snapshot
documentsRouter.post('/documents/:documentId/versions', async (req, res, next) => {
  try {
    const documentId = parseUuidParam(req.params.documentId, 'documentId');
    await assertDocumentAccess(req.auth!.userId, documentId);
    const input = createDocumentVersionSchema.parse(req.body);

    const merged = await compactDocumentSnapshot(documentId);
    const version = await prisma.documentVersion.create({
      data: {
        documentId,
        label: input.label,
        snapshot: Buffer.from(merged),
        createdById: req.auth!.userId,
      },
      include: { createdBy: { select: { id: true, name: true } } },
    });

    res.status(201).json({
      version: {
        id: version.id,
        label: version.label,
        createdBy: version.createdBy,
        createdAt: version.createdAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});

// Restore named version snapshot via CRDT-safe forward update
documentsRouter.post(
  '/documents/:documentId/versions/:versionId/restore',
  async (req, res, next) => {
    try {
      const documentId = parseUuidParam(req.params.documentId, 'documentId');
      const versionId = parseUuidParam(req.params.versionId, 'versionId');
      await assertDocumentAccess(req.auth!.userId, documentId);

      const version = await prisma.documentVersion.findUnique({ where: { id: versionId } });
      if (!version || version.documentId !== documentId) {
        throw new AppError(404, 'VERSION_NOT_FOUND', 'Version snapshot not found');
      }

      const liveDoc = await loadHydratedYDoc(documentId);
      const restoreUpdate = applySnapshotRestoreToDoc(liveDoc, new Uint8Array(version.snapshot));
      liveDoc.destroy();

      if (restoreUpdate) {
        await broadcastDocumentUpdate(documentId, restoreUpdate);
      }

      res.status(200).json({ success: true, restoredVersionId: version.id });
    } catch (err) {
      next(err);
    }
  },
);
