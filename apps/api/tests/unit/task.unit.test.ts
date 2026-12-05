import { randomUUID } from 'crypto';
import { createTaskSchema, updateTaskSchema } from '@syncroom/shared';

describe('Task validation unit tests', () => {
  it('validates task creation and status updates', () => {
    const created = createTaskSchema.parse({
      title: 'Harden Redis reconnect backoff',
      priority: 'HIGH',
      linkedDocumentId: randomUUID(),
    });
    expect(created.status).toBe('TODO');
    expect(created.priority).toBe('HIGH');

    const updated = updateTaskSchema.parse({
      status: 'DONE',
      position: 2,
    });
    expect(updated.status).toBe('DONE');
  });

  it('rejects invalid task status or priority', () => {
    expect(() =>
      createTaskSchema.parse({
        title: 'Bad task',
        priority: 'CRITICAL_INVALID',
      }),
    ).toThrow();
  });
});
