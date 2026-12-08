import { Logger } from '@nestjs/common';
import {
  FULFILLMENT_ALERT_KINDS,
  ORDER_NOTIFY_KINDS,
  PROMO_NOTIFY_KINDS,
  tgOutboxJobSchema,
  type NotifyJob,
  type TgOutboxJob,
} from '@repo/shared';
import { UnrecoverableError } from 'bullmq';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import { FulfillmentAlertRenderer } from '../fulfillment-alert.renderer';
import { NotifyConsumer } from '../notify.consumer';
import { ReferralBonusRenderer } from '../referral-bonus.renderer';
import type { OwnerAlertRenderer } from '../owner-alert.renderer';
import type { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import {
  NO_PRICE_BOOK,
  fakeSources,
  orderRenderer,
  orderRow,
  type FakeSources,
} from './order-notify.test-fixtures';
import { SKU_ROW } from './fulfillment-alert.sku-fixtures';

// Phase 5 S6: ORDER_* and fulfillment alerts are routed (before S6 they failed as unrouted).
// Synthetic chat ids; the outbox is an in-memory map that drops a repeated id like BullMQ does.
const PRIMARY = '111111111';
const PARTNER = '222222222';

function setup(fake: FakeSources, outboxFails?: Error) {
  const sent = new Map<string, TgOutboxJob>();
  const outbox = {
    enqueue: (id: string, job: TgOutboxJob) => {
      if (outboxFails !== undefined) return Promise.reject(outboxFails);
      if (!sent.has(id)) sent.set(id, tgOutboxJobSchema.parse(job));
      return Promise.resolve();
    },
  } as unknown as TgOutboxEnqueuer;
  const config = buildTestEnv({ OWNER_ALERT_CHAT_ID: `${PRIMARY},${PARTNER}` });
  const sources = fakeSources(fake);
  const consumer = new NotifyConsumer(
    sources,
    {} as OwnerAlertRenderer,
    outbox,
    config,
    orderRenderer(fake),
    new FulfillmentAlertRenderer(
      sources,
      { now: () => new Date('2030-01-01T09:00:00Z') },
      NO_PRICE_BOOK,
    ),
    { now: () => new Date('2030-01-01T09:00:00Z') },
    new ReferralBonusRenderer(sources),
  );
  return { consumer, sent };
}

const accepted = { order: () => Promise.resolve(orderRow()) };

describe('notify consumer: order messages', () => {
  let info: jest.SpyInstance;
  beforeEach(() => {
    info = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => info.mockRestore());

  it.each(ORDER_NOTIFY_KINDS)('%s is routed (no longer unrouted-kind)', async (kind) => {
    // A failed or cancelled order was never delivered; a delivered one refunded later has its own kind.
    const undelivered = kind === 'ORDER_REFUNDED' || kind === 'ORDER_CANCELLED';
    const refunded = undelivered || kind === 'ORDER_REFUNDED_AFTER_DELIVERY';
    const row = orderRow({
      status: refunded ? 'REFUNDED' : 'DELIVERED',
      deliveredAt: undelivered ? null : new Date(),
    });
    const { consumer } = setup({
      order: () =>
        Promise.resolve(kind === 'ORDER_ACCEPTED' || kind === 'ORDER_REVIEW' ? orderRow() : row),
      orderRefund: () => Promise.resolve({ amountTiyin: 100n }),
      orderMoved: () => Promise.resolve(true),
      orderPartialRefund: () => Promise.resolve({ amountTiyin: 100n }),
    });
    const refId = kind === 'ORDER_PARTIAL_REFUND' ? 'cmorder1_cmaudit1' : 'cmorder1';
    await expect(consumer.handle({ id: 'n1', data: { kind, refId } }, 'api')).resolves.toBe(
      'queued',
    );
  });

  it('a repeated job queues ONE message under order-<orderId>-<event>', async () => {
    const { consumer, sent } = setup(accepted);
    const data: NotifyJob = { kind: 'ORDER_ACCEPTED', refId: 'cmorder1' };
    await consumer.handle({ id: 'n1', data }, 'api');
    await consumer.handle({ id: 'n2', data }, 'api');
    expect([...sent.keys()]).toEqual(['order-cmorder1-accepted']);
    expect(sent.get('order-cmorder1-accepted')?.chatId).toBe('777000111');
  });

  it('a blocked user: completed as skipped-blocked, nothing queued', async () => {
    const blocked = orderRow({ user: { ...orderRow().user, botBlockedAt: new Date() } });
    const { consumer, sent } = setup({ order: () => Promise.resolve(blocked) });
    await expect(
      consumer.handle({ id: 'n1', data: { kind: 'ORDER_ACCEPTED', refId: 'cmorder1' } }, 'api'),
    ).resolves.toBe('skipped-blocked');
    expect(sent.size).toBe(0);
    expect(info).toHaveBeenCalledWith('job=n1 outcome=skipped-blocked');
  });

  // REFERRAL_BONUS is routed since phase 10 S3 (referral-bonus.renderer.spec.ts); BONUS_REDEEMED
  // waits for S7.
  it.each(PROMO_NOTIFY_KINDS.filter((k) => k !== 'REFERRAL_BONUS'))(
    '%s fails for good until phase 10 routes it',
    async (kind) => {
      const { consumer, sent } = setup(accepted);
      await expect(
        consumer.handle({ id: 'n1', data: { kind, refId: 'cmorder1' } }, 'api'),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(sent.size).toBe(0);
      expect(info).toHaveBeenCalledWith('job=n1 outcome=unrouted-kind');
    },
  );

  it('a missing order fails as unrecoverable', async () => {
    const { consumer } = setup({});
    await expect(
      consumer.handle({ id: 'n1', data: { kind: 'ORDER_DELIVERED', refId: 'gone' } }, 'api'),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('an unexpected error is retried and logged redacted (no data of the failed call)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    class PrismaClientValidationError extends Error {
      override name = 'PrismaClientValidationError';
    }
    const leak = new PrismaClientValidationError(
      'Invalid `order.findUnique()` invocation\n  where: { id: "needle_order_secret" }',
    );
    const { consumer } = setup({ order: () => Promise.reject(leak) });
    await expect(
      consumer.handle({ id: 'n9', data: { kind: 'ORDER_ACCEPTED', refId: 'cmorder1' } }, 'api'),
    ).rejects.toBe(leak);
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain('job=n9 outcome=error');
    expect(line).toContain('PrismaClientValidationError');
    expect(line).not.toContain('needle_order_secret');
    warn.mockRestore();
  });
});

describe('notify consumer: fulfillment owner alerts (D-53)', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  // The fixed-price alerts name a pack, not an order; their routing is the test below.
  const orderAlerts = FULFILLMENT_ALERT_KINDS.filter((kind) => !kind.startsWith('fixedPrice'));

  it.each(orderAlerts)('%s goes to every partner, one job each', async (alert) => {
    const { consumer, sent } = setup(accepted);
    const data: NotifyJob = { kind: 'OWNER_ALERT', alert, refId: 'cmorder1' };
    await expect(consumer.handle({ id: 'n1', data }, 'api')).resolves.toBe('queued');
    await consumer.handle({ id: 'n2', data }, 'api');
    expect([...sent.keys()]).toEqual([
      `alert-${alert}-cmorder1-${PRIMARY}`,
      `alert-${alert}-cmorder1-${PARTNER}`,
    ]);
    const texts = [...sent.values()].map((job) => job.text);
    expect(texts[0]).toBe(texts[1]);
  });
});

// D-87 review SA L-1: a fixed-price alert is routed like the others while it is still true when
// rendered, and completed unsent (skipped-stale) when it is not. The setup's price book has no
// fresh inputs: `below` is then sent (safe side), `restored` is dropped.
describe('notify consumer: fixed-price alerts (D-87 (5))', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  const withPack = { sku: () => Promise.resolve(SKU_ROW) };
  const job = (alert: 'fixedPriceBelowFloor' | 'fixedPriceRestored'): NotifyJob => ({
    kind: 'OWNER_ALERT',
    alert,
    refId: 'cmsku1_21915',
  });

  it('below goes to every partner', async () => {
    const { consumer, sent } = setup(withPack);
    await expect(
      consumer.handle({ id: 'n1', data: job('fixedPriceBelowFloor') }, 'api'),
    ).resolves.toBe('queued');
    expect(sent.size).toBe(2);
  });

  it('restored with no price to prove it, or about a pack that is gone: completed unsent', async () => {
    for (const fake of [withPack, {}]) {
      const { consumer, sent } = setup(fake);
      await expect(
        consumer.handle({ id: 'n1', data: job('fixedPriceRestored') }, 'api'),
      ).resolves.toBe('skipped-stale');
      expect(sent.size).toBe(0);
    }
  });
});
