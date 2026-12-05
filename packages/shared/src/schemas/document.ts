import { z } from 'zod';

export const createDocumentSchema = z.object({
  title: z.string().trim().min(1).max(120),
  channelId: z.string().uuid().nullable().optional(),
});

export const updateDocumentSchema = z.object({
  title: z.string().trim().min(1).max(120),
});

export const createDocumentVersionSchema = z.object({
  label: z.string().trim().min(1).max(80),
});

export type CreateDocumentInput = z.infer<typeof createDocumentSchema>;
export type UpdateDocumentInput = z.infer<typeof updateDocumentSchema>;
export type CreateDocumentVersionInput = z.infer<typeof createDocumentVersionSchema>;
