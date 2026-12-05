import { z } from 'zod';
import { TASK_PRIORITIES, TASK_STATUSES } from '../constants';

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).optional(),
  status: z.enum(TASK_STATUSES).default('TODO'),
  priority: z.enum(TASK_PRIORITIES).default('MEDIUM'),
  assigneeId: z.string().uuid().nullable().optional(),
  deadline: z.string().datetime().nullable().optional(),
  linkedMessageId: z.string().uuid().nullable().optional(),
  linkedDocumentId: z.string().uuid().nullable().optional(),
});

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  position: z.number().int().min(0).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  deadline: z.string().datetime().nullable().optional(),
  linkedMessageId: z.string().uuid().nullable().optional(),
  linkedDocumentId: z.string().uuid().nullable().optional(),
});

export const createTaskCommentSchema = z.object({
  content: z.string().trim().min(1).max(2000),
});

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type CreateTaskCommentInput = z.infer<typeof createTaskCommentSchema>;
