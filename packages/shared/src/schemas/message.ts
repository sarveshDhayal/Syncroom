import { z } from 'zod';
import { MAX_MESSAGE_LENGTH } from '../constants';

export const sendMessageSchema = z.object({
  channelId: z.string().uuid(),
  clientMessageId: z.string().uuid(),
  content: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  parentId: z.string().uuid().nullable().optional(),
  attachmentIds: z.array(z.string().uuid()).max(5).optional(),
});

export const editMessageSchema = z.object({
  content: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
});

export const reactionSchema = z.object({
  emoji: z.string().trim().min(1).max(32),
});

export const markReadSchema = z.object({
  seq: z.number().int().positive(),
});

export const backfillRequestSchema = z.object({
  channels: z
    .array(
      z.object({
        channelId: z.string().uuid(),
        lastSeenSeq: z.number().int().min(0),
      }),
    )
    .max(100),
});

export const paginationQuerySchema = z.object({
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const searchMessagesQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type EditMessageInput = z.infer<typeof editMessageSchema>;
export type ReactionInput = z.infer<typeof reactionSchema>;
export type MarkReadInput = z.infer<typeof markReadSchema>;
export type BackfillRequestInput = z.infer<typeof backfillRequestSchema>;
