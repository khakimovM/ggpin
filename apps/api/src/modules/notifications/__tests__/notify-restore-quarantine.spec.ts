import { tgOutboxJobSchema, type NotifyJob, type TgOutboxJob } from '@repo/shared';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import { FulfillmentAlertRenderer } from '../fulfillment-alert.renderer';
import { NotifyConsumer } from '../notify.consumer';
import type { OwnerAlertRenderer } from '../owner-alert.renderer';
import type { ReferralBonusRenderer } from '../referral-bonus.renderer';
import type { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import { NO_PRICE_BOOK, fakeSources, orderRenderer, orderRow } from './order-notify.test-fixtures';

// Owner decision 2026-12-04 (review M3): an order the restore quarantine parked is announced to
// nobody while it waits (no ORDER_REVIEW / ORDER_ACCEPTED to the customer, no needsReview alert),
// whoever queued the job (the worker's resend, its sweeps, a replay). Its outcome is told as usual.

const QUARANTINED = orderRow({ status: 'NEEDS_REVIEW', statusReason: 'RESTORE_QUARANTINE' });
const OWNER_CHAT = '111111111';

function consumerWith(row: ReturnType<typeof orderRow> | null, failRead = false) {
  const sent: TgOutboxJob[] = [];
  const outbox = {
    enqueue: (_id: string, job: TgOutboxJob) => {
      sent.push(tgOutboxJobSchema.parse(job));
      return Promise.resolve();
    },
  } as unknown as TgOutboxEnqueuer;
  const sources = fakeSources({
    order: () => (failRead ? Promise.reject(new Error('db down')) : Promise.resolve(row)),
  });
  const consumer = new NotifyConsumer(
    sources,
    {} as OwnerAlertRenderer,
    outbox,
    buildTestEnv({ OWNER_ALERT_CHAT_ID: OWNER_CHAT }),
    orderRenderer({ order: () => Promise.resolve(row) }),
    new FulfillmentAlertRenderer(sources, { now: () => new Date() }, NO_PRICE_BOOK),
    { now: () => new Date() },
    {} as ReferralBonusRenderer,
  );
  return { consumer, sent };
}

const alert = (name: 'needsReview' | 'reviewResolved'): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert: name,
  refId: 'cmorder1',
});

describe('restore quarantine: no review notice, no needsReview alert (M3)', () => {
  it.each(['ORDER_REVIEW', 'ORDER_ACCEPTED'] as const)(
    '%s for a quarantined order is not sent',
    async (kind) => {
      const renderer = orderRenderer({ order: () => Promise.resolve(QUARANTINED) });
      await expect(renderer.render(kind, 'cmorder1')).resolves.toEqual({ kind: 'skipped-stale' });
    },
  );

  it('an ordinary review is still announced', async () => {
    const renderer = orderRenderer({
      order: () =>
        Promise.resolve(orderRow({ status: 'NEEDS_REVIEW', statusReason: 'CONFIRM_TIMEOUT' })),
    });
    await expect(renderer.render('ORDER_REVIEW', 'cmorder1')).resolves.toMatchObject({
      kind: 'message',
    });
  });

  it('the outcome after the quarantine is told as usual (DELIVERED)', async () => {
    const renderer = orderRenderer({
      order: () => Promise.resolve(orderRow({ status: 'DELIVERED', deliveredAt: new Date() })),
    });
    await expect(renderer.render('ORDER_DELIVERED', 'cmorder1')).resolves.toMatchObject({
      kind: 'message',
    });
  });

  it('the needsReview alert of a quarantined order is completed unsent; its resolution is alerted', async () => {
    const quiet = consumerWith(QUARANTINED);
    await expect(
      quiet.consumer.handle({ id: 'n1', data: alert('needsReview') }, 'fulfillment'),
    ).resolves.toBe('skipped-stale');
    expect(quiet.sent).toEqual([]);
    const resolved = consumerWith(
      orderRow({ status: 'REFUNDED', statusReason: 'RESTORE_QUARANTINE' }),
    );
    await expect(
      resolved.consumer.handle({ id: 'n2', data: alert('reviewResolved') }, 'api'),
    ).resolves.toBe('queued');
    expect(resolved.sent).toHaveLength(1);
  });

  it('an ordinary needsReview alert is sent; a failed read never silences it', async () => {
    const ordinary = consumerWith(
      orderRow({ status: 'NEEDS_REVIEW', statusReason: 'CONFIRM_TIMEOUT' }),
    );
    await expect(
      ordinary.consumer.handle({ id: 'n3', data: alert('needsReview') }, 'fulfillment'),
    ).resolves.toBe('queued');
    expect(ordinary.sent).toHaveLength(1);
    const renderer = new FulfillmentAlertRenderer(
      fakeSources({ order: () => Promise.reject(new Error('db down')) }),
      { now: () => new Date() },
      NO_PRICE_BOOK,
    );
    await expect(renderer.silenced('needsReview', 'cmorder1')).rejects.toThrow('db down');
    const down = consumerWith(QUARANTINED, true);
    // Not silenced: the alert takes its usual way (here the render fails too, so the job retries).
    await expect(
      down.consumer.handle({ id: 'n4', data: alert('needsReview') }, 'fulfillment'),
    ).rejects.toThrow();
  });
});
