import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import type { BroadcastMessage, BroadcastSent, TgOutboxSender } from '../../tg-outbox.sender';
import { BroadcastDelivery } from '../broadcast-delivery';
import type { BroadcastRepository } from '../broadcast.repository';
import {
  CONFIG,
  Delayed,
  FakeBroadcastRepo,
  NIGHT,
  NOON,
  ROW,
  control,
  jobOf,
  telegramError,
} from './broadcast-fakes';

const SHA = 'a'.repeat(64);
const USER_JOB = { broadcastId: 'b1', chatId: '700100', userId: 'u1', locale: 'uz' };
const TEST_JOB = { ...USER_JOB, userId: null, locale: 'ru' };
type Script = (m: BroadcastMessage) => Promise<BroadcastSent>;

function setup(now = NOON) {
  const repo = new FakeBroadcastRepo();
  const sent: BroadcastMessage[] = [];
  const state: { script: Script } = {
    script: (m) => Promise.resolve({ photoFileId: m.photo === null ? null : 'AgACnew' }),
  };
  const sender: TgOutboxSender = {
    send: () => Promise.reject(new Error('not a broadcast')),
    sendBroadcast: async (m) => {
      const answer = await state.script(m);
      sent.push(m);
      return answer;
    },
  };
  const delivery = new BroadcastDelivery(
    sender,
    { now: () => now },
    CONFIG,
    repo as unknown as BroadcastRepository,
  );
  return { repo, sent, delivery, state };
}

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('BroadcastDelivery (docs/07 «Rassilka», D-106)', () => {
  it('sends the escaped text with the opt-out button and counts it', async () => {
    const t = setup();
    t.repo.row = { ...ROW, textUz: 'a <b> & c' };
    await t.delivery.deliver(jobOf(USER_JOB), control().ctl);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.html).toBe('a &lt;b&gt; &amp; c');
    expect(t.sent[0]?.photo).toBeNull();
    expect(t.sent[0]?.replyMarkup.inline_keyboard.at(-1)?.[0]).toMatchObject({
      callback_data: 'bc:optout',
    });
    expect(t.repo.counts).toEqual({ sentCount: 1, failCount: 0, blockedCount: 0 });
  });

  it.each(['CANCELLED', 'DRAFT'] as const)(
    'a %s broadcast sends nothing to a user',
    async (status) => {
      const t = setup();
      t.repo.row = { ...ROW, status };
      await t.delivery.deliver(jobOf(USER_JOB), control().ctl);
      expect(t.sent).toHaveLength(0);
      expect(t.repo.counts.sentCount).toBe(0);
    },
  );

  it('a DONE broadcast still sends a message queued before it finished', async () => {
    const t = setup();
    t.repo.row = { ...ROW, status: 'DONE' };
    await t.delivery.deliver(jobOf(USER_JOB), control().ctl);
    expect(t.sent).toHaveLength(1);
  });

  it.each([
    ['opted out', { marketingOptOut: true, isBlocked: false, botBlockedAt: null }],
    ['blocked by an admin', { marketingOptOut: false, isBlocked: true, botBlockedAt: null }],
    ['blocked the bot', { marketingOptOut: false, isBlocked: false, botBlockedAt: NOON }],
  ])('a user who %s since the page was queued is skipped', async (_name, user) => {
    const t = setup();
    t.repo.user = user;
    await t.delivery.deliver(jobOf(USER_JOB), control().ctl);
    expect(t.sent).toHaveLength(0);
  });

  it('inside the quiet hours a user message waits for 09:00 Tashkent (no send)', async () => {
    const t = setup(NIGHT); // 23:00 -> 09:00 is 10 h away
    await expect(t.delivery.deliver(jobOf(USER_JOB), control().ctl)).rejects.toEqual(
      new Delayed(10 * 3_600_000 + 1_000),
    );
    expect(t.sent).toHaveLength(0);
  });

  it('the owner test goes in DRAFT, at night, and counts nowhere', async () => {
    const t = setup(NIGHT);
    t.repo.row = { ...ROW, status: 'DRAFT' };
    await t.delivery.deliver(jobOf(TEST_JOB), control().ctl);
    expect(t.sent.map((m) => m.html)).toEqual(['Привет']);
    expect(t.repo.counts).toEqual({ sentCount: 0, failCount: 0, blockedCount: 0 });
  });

  it('first picture send uploads the bytes and stores the file_id; the next reuses it', async () => {
    const t = setup();
    t.repo.row = { ...ROW, imageSha256: SHA };
    await t.delivery.deliver(jobOf(USER_JOB), control().ctl);
    expect(t.sent[0]?.photo).toEqual({
      kind: 'bytes',
      bytes: new Uint8Array([1, 2, 3]),
      filename: `${SHA}.png`,
    });
    expect(t.repo.saved).toEqual(['AgACnew']);
    await t.delivery.deliver(jobOf({ ...USER_JOB, userId: 'u2' }), control().ctl);
    expect(t.sent[1]?.photo).toEqual({ kind: 'fileId', fileId: 'AgACnew' });
    expect(t.repo.saved).toEqual(['AgACnew']);
    expect(t.repo.counts.sentCount).toBe(2);
  });

  it('a refused file_id falls back to the bytes once and stores the new file_id', async () => {
    const t = setup();
    t.repo.row = { ...ROW, imageSha256: SHA, photoFileId: 'AgACold' };
    t.state.script = (m) =>
      m.photo?.kind === 'fileId'
        ? Promise.reject(
            telegramError(400, 'Bad Request: wrong file identifier/HTTP URL specified'),
          )
        : Promise.resolve({ photoFileId: 'AgACfresh' });
    await t.delivery.deliver(jobOf(USER_JOB), control().ctl);
    expect(t.repo.dropped).toEqual(['AgACold']);
    expect(t.sent.map((m) => m.photo?.kind)).toEqual(['bytes']);
    expect(t.repo.saved).toEqual(['AgACfresh']);
    expect(t.repo.counts).toEqual({ sentCount: 1, failCount: 0, blockedCount: 0 });
  });

  it('a 403 from a user who blocked the bot counts as blocked (the consumer marks the user)', async () => {
    const t = setup();
    const error = telegramError(403, 'Forbidden: bot was blocked by the user');
    t.state.script = () => Promise.reject(error);
    await expect(t.delivery.deliver(jobOf(USER_JOB), control().ctl)).rejects.toBe(error);
    expect(t.repo.counts).toEqual({ sentCount: 0, failCount: 0, blockedCount: 1 });
  });

  it('a 400 counts as failed; a 429 counts nothing (it comes back)', async () => {
    const t = setup();
    t.state.script = () => Promise.reject(telegramError(400, 'Bad Request: chat not found'));
    await expect(t.delivery.deliver(jobOf(USER_JOB), control().ctl)).rejects.toThrow();
    t.state.script = () => Promise.reject(telegramError(429, 'Too Many Requests'));
    await expect(t.delivery.deliver(jobOf(USER_JOB), control().ctl)).rejects.toThrow();
    expect(t.repo.counts).toEqual({ sentCount: 0, failCount: 1, blockedCount: 0 });
  });

  it('a network error counts as failed only on the last attempt', async () => {
    const t = setup();
    t.state.script = () => Promise.reject(new Error('ECONNRESET'));
    await expect(t.delivery.deliver(jobOf(USER_JOB), control(false).ctl)).rejects.toThrow();
    expect(t.repo.counts.failCount).toBe(0);
    await expect(t.delivery.deliver(jobOf(USER_JOB), control(true).ctl)).rejects.toThrow();
    expect(t.repo.counts.failCount).toBe(1);
  });

  it('an invalid payload is unrecoverable and sends nothing', async () => {
    const t = setup();
    await expect(
      t.delivery.deliver(jobOf({ ...USER_JOB, chatId: 'x' }), control().ctl),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(t.sent).toHaveLength(0);
  });
});
