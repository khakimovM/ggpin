import { Logger } from '@nestjs/common';
import { TG_OUTBOX_PRIORITY } from '@repo/shared';
import { DelayedError, type Job } from 'bullmq';
import type { AppConfig } from '../../../config/config.module';
import type { RedisService } from '../../../infra/redis/redis.service';
import type { UsersService } from '../../users/users.service';
import type { BroadcastDelivery } from '../broadcast/broadcast-delivery';
import type { BroadcastPager } from '../broadcast/broadcast-pager';
import { TgOutboxConsumer } from '../tg-outbox.consumer';
import { SLOT_RETRY_OFFSET_MS, chatGridKey, chatSeenKey } from '../tg-outbox.slots';

// P11-S6 round 4: the consumer side of a chat's slots. A reserved job asks the slot script whether
// it is its turn; it then takes the 1 s gate and frees its slot. The script itself runs against
// Redis in tg-outbox.slots.e2e-spec.ts, tg-outbox-lanes.e2e-spec.ts and tg-outbox-source-priority.e2e-spec.ts.
const CHAT_ID = '1234567890';
const GATE = `tg-outbox:chat:${CHAT_ID}`;

function setup(turn: number, gate: 'OK' | null) {
  const redisEval = jest.fn((..._args: unknown[]) => Promise.resolve(turn));
  const pttl = jest.fn((_key: string) => Promise.resolve(640));
  const set = jest.fn((..._args: unknown[]) => Promise.resolve(gate));
  const zrem = jest.fn((..._args: unknown[]) => Promise.resolve(1));
  const hdel = jest.fn((..._args: unknown[]) => Promise.resolve(1));
  const send = jest.fn(() => Promise.resolve());
  const redis = { client: { set, pttl, eval: redisEval, zrem, hdel } } as unknown as RedisService;
  const consumer = new TgOutboxConsumer(
    { send, sendBroadcast: jest.fn() },
    { now: () => new Date() },
    redis,
    {} as UsersService,
    { MINI_APP_URL: 'https://shop.test/tg', WEB_URL: 'https://site.test' } as unknown as AppConfig,
    {} as BroadcastDelivery,
    {} as BroadcastPager,
  );
  const moveToDelayed = jest.fn().mockResolvedValue(undefined);
  const job = (priority: number): Job =>
    ({
      id: 'alert-x',
      data: { chatId: CHAT_ID, text: 'hi' },
      attemptsMade: 0,
      opts: { priority },
      moveToDelayed,
    }) as unknown as Job;
  return { consumer, redisEval, pttl, set, zrem, hdel, send, moveToDelayed, job };
}

// The consumer reads the real clock somewhere between `before` and `after`; a slow CI runner
// may spend tens of ms in between, so the upper bound is measured from `after`.
function expectDelayed(
  t: ReturnType<typeof setup>,
  before: number,
  min: number,
  max: number,
): void {
  const after = Date.now();
  const [until] = t.moveToDelayed.mock.calls[0] as [number];
  expect(until - before).toBeGreaterThanOrEqual(min);
  expect(until - after).toBeLessThan(max);
}

describe('tg-outbox: a job and its chat slot', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('an api critical job waits for the gate itself and asks no slot', async () => {
    const t = setup(0, null);
    const before = Date.now();
    await expect(
      t.consumer.handle(t.job(TG_OUTBOX_PRIORITY.critical), 'tok'),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(t.redisEval).not.toHaveBeenCalled();
    expect(t.pttl).toHaveBeenCalledWith(GATE);
    expectDelayed(t, before, 640, 700);
  });

  it.each([TG_OUTBOX_PRIORITY.workerCritical, TG_OUTBOX_PRIORITY.normal])(
    'priority %s: not its turn yet, back when the script says, the gate untouched',
    async (priority) => {
      const t = setup(2_300, 'OK');
      const before = Date.now();
      await expect(t.consumer.handle(t.job(priority), 'tok')).rejects.toBeInstanceOf(DelayedError);
      const call = t.redisEval.mock.calls[0] ?? [];
      expect(call.slice(1, 3)).toEqual([5, GATE]);
      expect(call).toContain('turn');
      expect(call).toContain('alert-x');
      expect(t.set).not.toHaveBeenCalled();
      expect(t.zrem).not.toHaveBeenCalled();
      expectDelayed(t, before, 2_300, 2_350);
    },
  );

  it('its turn, but an api critical job holds the gate: back just after the gate opens', async () => {
    const t = setup(0, null);
    const before = Date.now();
    const job = t.job(TG_OUTBOX_PRIORITY.normal);
    await expect(t.consumer.handle(job, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expectDelayed(t, before, 640 + SLOT_RETRY_OFFSET_MS, 700 + SLOT_RETRY_OFFSET_MS);
    // It keeps its slot, so nobody behind it overtakes it.
    expect(t.zrem).not.toHaveBeenCalled();
  });

  it('its turn and the gate open: takes the gate, frees its slot, sends', async () => {
    const t = setup(0, 'OK');
    await t.consumer.handle(t.job(TG_OUTBOX_PRIORITY.workerCritical), 'tok');
    expect(t.set).toHaveBeenCalledWith(GATE, '1', 'PX', 1000, 'NX');
    expect(t.zrem).toHaveBeenCalledWith(chatGridKey(CHAT_ID), 'alert-x');
    expect(t.hdel).toHaveBeenCalledWith(chatSeenKey(CHAT_ID), 'alert-x');
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.moveToDelayed).not.toHaveBeenCalled();
  });
});
