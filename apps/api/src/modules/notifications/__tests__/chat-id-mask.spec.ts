import { maskChatId, maskChatInJobId } from '../chat-id-mask';

// Moved out of tg-outbox.consumer.spec.ts (P11-S6 CR #9, round 5: that file stays under 300 lines).
describe('maskChatId', () => {
  it('keeps only the last 4 digits', () => {
    expect(maskChatId('1234567890')).toBe('***7890');
    expect(maskChatId('42')).toBe('***42');
  });
});

describe('maskChatInJobId', () => {
  it('masks the trailing segment equal to the chat id and leaves other ids alone', () => {
    expect(maskChatInJobId('alert-chainBreak-r9-1234567890', '1234567890')).toBe(
      'alert-chainBreak-r9-***7890',
    );
    expect(maskChatInJobId('order-abc-delivered', '1234567890')).toBe('order-abc-delivered');
    expect(maskChatInJobId('topup-p1')).toBe('topup-p1');
  });

  it('without a known chat id an id-like trailing segment is still masked', () => {
    expect(maskChatInJobId('alert-webhookFailed-abc12x3-555000')).toBe(
      'alert-webhookFailed-abc12x3-***5000',
    );
    expect(maskChatInJobId('alert-webhookFailed-abc12x3-1234')).toBe(
      'alert-webhookFailed-abc12x3-1234',
    );
  });
});
