import { z } from 'zod';

const uuidSchema = z.string().uuid();

export function parseUuidParam(value: unknown, _name = 'id'): string {
  return uuidSchema.parse(value);
}
