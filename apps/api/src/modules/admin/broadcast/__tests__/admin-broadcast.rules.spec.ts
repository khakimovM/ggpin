import { sendRefusal, type SendFacts } from '../admin-broadcast.rules';

const OK: SendFacts = {
  status: 'DRAFT',
  testSentAt: new Date('2026-12-13T06:00:00Z'),
  quietUntil: null,
  startedToday: 0,
  dailyMax: 2,
  sendingNow: 0,
  recipients: 10,
};

describe('broadcast send rules (docs/04 «Rassilka», D-72 (11))', () => {
  it('a tested draft with recipients, outside the quiet hours, under the cap may start', () => {
    expect(sendRefusal(OK)).toBeNull();
  });

  it.each([
    ['not a draft', { status: 'SENDING' as const }, 'BROADCAST_NOT_DRAFT'],
    ['no test after the last edit', { testSentAt: null }, 'BROADCAST_TEST_REQUIRED'],
    ['quiet hours', { quietUntil: new Date() }, 'BROADCAST_QUIET_HOURS'],
    ['another one sending', { sendingNow: 1 }, 'BROADCAST_ALREADY_SENDING'],
    ['the day cap reached', { startedToday: 2 }, 'BROADCAST_DAILY_LIMIT'],
    ['nobody to send to', { recipients: 0 }, 'BROADCAST_EMPTY_AUDIENCE'],
  ])('%s', (_name, change, code) => {
    expect(sendRefusal({ ...OK, ...change })).toBe(code);
  });

  it('one under the cap still starts; the first refusal in order wins', () => {
    expect(sendRefusal({ ...OK, startedToday: 1 })).toBeNull();
    expect(sendRefusal({ ...OK, testSentAt: null, quietUntil: new Date(), recipients: 0 })).toBe(
      'BROADCAST_TEST_REQUIRED',
    );
  });
});
