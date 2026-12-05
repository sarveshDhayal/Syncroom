import path from 'path';
import { Router } from 'express';
import multer from 'multer';
import { ALLOWED_MIME_TYPES } from '@syncroom/shared';
import { env } from '../config/env';
import { parseUuidParam } from '../lib/params';
import { prisma } from '../lib/prisma';
import { storageProvider } from '../lib/storage';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertChannelAccess } from '../services/messageService';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.MAX_UPLOAD_BYTES,
    files: 1,
  },
});

const ALLOWED_SET = new Set<string>(ALLOWED_MIME_TYPES);

export const attachmentsRouter = Router();

attachmentsRouter.use(requireAuth);

attachmentsRouter.post(
  '/channels/:channelId/attachments',
  upload.single('file'),
  async (req, res, next) => {
    try {
      const channelId = parseUuidParam(req.params.channelId, 'channelId');
      const { channel } = await assertChannelAccess(req.auth!.userId, channelId);

      const file = req.file;
      if (!file) {
        throw new AppError(400, 'MISSING_FILE', 'File upload is required');
      }

      if (!ALLOWED_SET.has(file.mimetype)) {
        throw new AppError(
          400,
          'UNSUPPORTED_FILE_TYPE',
          `File type ${file.mimetype} is not permitted`,
        );
      }

      if (file.size === 0 || file.size > env.MAX_UPLOAD_BYTES) {
        throw new AppError(400, 'INVALID_FILE_SIZE', 'File size is out of allowed range');
      }

      const safeFilename = path.basename(file.originalname).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
      const storageKey = await storageProvider.save(file.buffer, safeFilename);

      const attachment = await prisma.attachment.create({
        data: {
          workspaceId: channel.workspaceId,
          channelId,
          uploaderId: req.auth!.userId,
          filename: safeFilename,
          storageKey,
          mimeType: file.mimetype,
          sizeBytes: file.size,
        },
      });

      res.status(201).json({
        attachment: {
          id: attachment.id,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          url: `/api/attachments/${attachment.id}`,
        },
      });
    } catch (err) {
      next(err);
    }
  },
);

attachmentsRouter.get('/attachments/:attachmentId', async (req, res, next) => {
  try {
    const attachmentId = parseUuidParam(req.params.attachmentId, 'attachmentId');
    const attachment = await prisma.attachment.findUnique({ where: { id: attachmentId } });
    if (!attachment) {
      throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found');
    }

    await assertChannelAccess(req.auth!.userId, attachment.channelId);

    const stream = await storageProvider.getStream(attachment.storageKey);
    res.setHeader('Content-Type', attachment.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const disposition = attachment.mimeType.startsWith('image/') ? 'inline' : 'attachment';
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${attachment.filename.replace(/"/g, '')}"`,
    );

    stream.on('error', (err) => next(err));
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
});
