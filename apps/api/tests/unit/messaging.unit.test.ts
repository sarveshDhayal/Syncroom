import { randomUUID } from 'crypto';
import { MAX_MESSAGE_LENGTH, sendMessageSchema } from '@syncroom/shared';

describe('Messaging validation unit tests', () => {
  it('accepts valid message payload with client UUID', () => {
    const parsed = sendMessageSchema.parse({
      channelId: randomUUID(),
      clientMessageId: randomUUID(),
      content: 'Hello Syncroom team',
    });
    expect(parsed.content).toBe('Hello Syncroom team');
  });

  it('rejects empty content or content exceeding MAX_MESSAGE_LENGTH', () => {
    expect(() =>
      sendMessageSchema.parse({
        channelId: randomUUID(),
        clientMessageId: randomUUID(),
        content: '   ',
      }),
    ).toThrow();

    expect(() =>
      sendMessageSchema.parse({
        channelId: randomUUID(),
        clientMessageId: randomUUID(),
        content: 'x'.repeat(MAX_MESSAGE_LENGTH + 1),
      }),
    ).toThrow();
  });

  it('rejects non-UUID clientMessageId', () => {
    expect(() =>
      sendMessageSchema.parse({
        channelId: randomUUID(),
        clientMessageId: 'not-a-uuid',
        content: 'hi',
      }),
    ).toThrow();
  });
});
