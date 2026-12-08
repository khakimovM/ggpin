import { Logger } from '@nestjs/common';
import { tgOutboxJobSchema, type NotifyJob, type TgOutboxJob } from '@repo/shared';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import { FulfillmentAlertRenderer } from '../fulfillment-alert.renderer';
import type { ReferralBonusRenderer } from '../referral-bonus.renderer';
import { NotifyConsumer } from '../notify.consumer';
import type { OwnerAlertRenderer } from '../owner-alert.renderer';
import type { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import {
  NO_PRICE_BOOK,
  fakeSources,
  orderRenderer,
  orderRow,
  type FakeSources,
} from './order-notify.test-fixtures';

// Phase 9 S10h through the consumer: a repeated job is ONE message (the outbox drops a repeated
// id like BullMQ does), a blocked user and a stale message queue nothing. Synthetic ids only.
function setup(fake: FakeSources) {
  const sent = new Map<string, TgOutboxJob>();
  const outbox = {
    enqueue: (id: string, job: TgOutboxJob) => {
      if (!sent.has(id)) sent.set(id, tgOutboxJobSchema.parse(job));
      return Promise.resolve();
    },
  } as unknown as TgOutboxEnqueuer;
  const sources = fakeSources(fake);
  const now = { now: () => new Date('2030-01-01T09:00:00Z') };
  const consumer = new NotifyConsumer(
    sources,
    {} as OwnerAlertRenderer,
    outbox,
    buildTestEnv({ OWNER_ALERT_CHAT_ID: '111111111' }),
    orderRenderer(fake),
    new FulfillmentAlertRenderer(sources, now, NO_PRICE_BOOK),
    now,
    {} as ReferralBonusRenderer,
  );
  return { consumer, sent };
}

const delivered = {
  order: () => Promise.resolve(orderRow({ status: 'DELIVERED', deliveredAt: new Date() })),
  orderPartialRefund: () => Promise.resolve({ amountTiyin: 100n }),
};
const partial = (refId: string): NotifyJob => ({ kind: 'ORDER_PARTIAL_REFUND', refId });

describe('notify consumer: cancel and refund messages (S10h)', () => {
  let info: jest.SpyInstance;
  beforeEach(() => {
    info = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => info.mockRestore());

  it('a repeated partial-refund job is ONE message; another audit row is another message', async () => {
    const { consumer, sent } = setup(delivered);
    await consumer.handle({ id: 'n1', data: partial('cmorder1_cmaudit1') }, 'api');
    await consumer.handle({ id: 'n2', data: partial('cmorder1_cmaudit1') }, 'api');
    expect([...sent.keys()]).toEqual(['order-cmorder1_cmaudit1-partial-refund']);
    await consumer.handle({ id: 'n3', data: partial('cmorder1_cmaudit2') }, 'api');
    expect([...sent.keys()]).toEqual([
      'order-cmorder1_cmaudit1-partial-refund',
      'order-cmorder1_cmaudit2-partial-refund',
    ]);
  });

  it('a repeated cancel job is ONE message', async () => {
    const { consumer, sent } = setup({
      order: () => Promise.resolve(orderRow({ status: 'REFUNDED' })),
      orderRefund: () => Promise.resolve({ amountTiyin: 100n }),
      orderMoved: () => Promise.resolve(true),
    });
    const data: NotifyJob = { kind: 'ORDER_CANCELLED', refId: 'cmorder1' };
    await consumer.handle({ id: 'n1', data }, 'api');
    await consumer.handle({ id: 'n2', data }, 'api');
    expect([...sent.keys()]).toEqual(['order-cmorder1-cancelled']);
  });

  it('a user who blocked the bot is skipped, nothing is queued', async () => {
    const blocked = orderRow({
      status: 'DELIVERED',
      deliveredAt: new Date(),
      user: { ...orderRow().user, botBlockedAt: new Date() },
    });
    const { consumer, sent } = setup({ ...delivered, order: () => Promise.resolve(blocked) });
    await expect(
      consumer.handle({ id: 'n1', data: partial('cmorder1_cmaudit1') }, 'api'),
    ).resolves.toBe('skipped-blocked');
    expect(sent.size).toBe(0);
  });

  it('a stale refund message is skipped as stale', async () => {
    const { consumer, sent } = setup({ order: () => Promise.resolve(orderRow()) });
    await expect(
      consumer.handle({ id: 'n1', data: { kind: 'ORDER_CANCELLED', refId: 'cmorder1' } }, 'api'),
    ).resolves.toBe('skipped-stale');
    expect(sent.size).toBe(0);
  });
});
