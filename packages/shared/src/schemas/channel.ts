import { z } from 'zod';

export const createChannelSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-_]+$/, 'Channel name must be lowercase alphanumeric, hyphens, or underscores'),
  description: z.string().trim().max(255).optional(),
  type: z.enum(['PUBLIC', 'PRIVATE']).default('PUBLIC'),
  memberIds: z.array(z.string().uuid()).optional(),
});

export const createDmSchema = z.object({
  targetUserId: z.string().uuid(),
});

export const addChannelMemberSchema = z.object({
  userId: z.string().uuid(),
});

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type CreateDmInput = z.infer<typeof createDmSchema>;
export type AddChannelMemberInput = z.infer<typeof addChannelMemberSchema>;
