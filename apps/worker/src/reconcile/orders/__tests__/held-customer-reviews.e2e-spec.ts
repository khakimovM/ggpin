import { resolveNeedsReview } from '@repo/db';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { AttemptsRepository } from '../../../fulfillment/attempts.repository';
import {
  CUSTOMER_REVIEWS_HOLD,
  customerReviewsFull,
} from '../../../fulfillment/supplier-customer-reviews';
import type { FulfillInstance } from '../../../fulfillment/__tests__/fulfill-e2e.harness';
import {
  attemptsOf,
  ledgerOf,
  orderRow,
} from '../../../fulfillment/__tests__/fulfill-e2e.fixtures';
import { pinChain } from '../../../ton/__tests__/ton-e2e.harness';
import { useHeldE2e, type HeldReconciler } from './held-sweep.e2e-kit';

// Audit E-1, the whole way on the real database: a customer with two unresolved orders at a game
// supplier gets no third attempt. The order waits HELD, without being released and held again, until
// a person has closed one of them.

const h = useHeldE2e();
const { t } = h;
const MINUTE = 60_000;

const run = (orderId: string, worker: FulfillInstance = t.main) =>
  worker.service.run(orderId, { finalAttempt: false });
const statusOf = async (orderId: string) => (await orderRow(t.db, orderId)).status;

/** The supplier clearly refuses this order: NEEDS_REVIEW, and no pause for anybody (the cause of E-1). */
async function refused(userId?: string) {
  const order = await h.gameOrder(userId === undefined ? {} : { userId });
  t.script.set(order.orderId, 'NOT_SENT');
  await expect(run(order.orderId)).resolves.toBe('DONE');
  expect(await statusOf(order.orderId)).toBe('NEEDS_REVIEW');
  return order;
}

/** The owner closes a review by hand (docs/06, the runbook). */
const close = (orderId: string) =>
  t.db.$transaction((tx) =>
    resolveNeedsReview(tx, {
      orderId,
      to: 'FAILED',
      proof: { kind: 'MANUAL', evidence: 'e2e: not in the supplier list', reason: 'e2e' },
      resolver: {
        kind: 'operator',
        type: 'CLI',
        id: 'owner-e2e',
        ip: null,
        osUser: 'e2e',
        otpVerified: true,
      },
    }),
  );

const sweep = async (rc: HeldReconciler, orderId: string, after = MINUTE) =>
  (await rc.held.run({ nowMs: (await h.heldAtMs(orderId)) + after })).counts;

it('two reviews: the third order is HELD before any attempt, and leaves once one is closed', async () => {
  const first = await refused();
  const { userId } = first;
  const second = await refused(userId);
  const third = await h.gameOrder({ userId });
  // A worker that has just started counts the same: nothing is kept in memory.
  await expect(run(third.orderId, await t.boot())).resolves.toBe('DONE');
  expect(await orderRow(t.db, third.orderId)).toMatchObject({
    status: 'HELD',
    statusReason: 'NO_ADAPTER',
  });
  expect(await attemptsOf(t.db, third.orderId)).toEqual([]);
  expect((await ledgerOf(t.db, third.orderId)).map(({ kind }) => kind)).toEqual(['PURCHASE']);
  const where = { orderId: third.orderId, to: 'HELD' } as const;
  const { note } = await t.db.orderEvent.findFirstOrThrow({ where });
  expect(note).toContain(CUSTOMER_REVIEWS_HOLD.why);

  // Other customers buy meanwhile.
  const other = await h.gameOrder();
  await run(other.orderId);
  expect(await statusOf(other.orderId)).toBe('DELIVERED');

  // Counted per supplier: another one knows nothing of these two.
  expect(await customerReviewsFull(t.db, 'SIM_GAMES', third.orderId)).toBe(true);
  expect(await customerReviewsFull(t.db, 'BUYPIN', third.orderId)).toBe(false);

  const rc = await h.boot();
  for (let tick = 0; tick < 3; tick += 1) {
    expect(await sweep(rc, third.orderId)).toEqual({ 'keep:customerReviews': 1 });
  }
  expect(await h.releasesOf(third.orderId)).toBe(0);
  expect(await h.heldEvents(third.orderId)).toBe(1);

  await close(second.orderId);
  expect(await sweep(rc, third.orderId)).toEqual({ released: 1 });
  await expect(run(third.orderId)).resolves.toBe('DONE');
  expect(await statusOf(third.orderId)).toBe('DELIVERED');
  expect(await attemptsOf(t.db, third.orderId)).toHaveLength(1);
  expect(await statusOf(first.orderId)).toBe('NEEDS_REVIEW');
});

it('nobody closes them: refunded after HELD_MAX_AGE_MS like every other hold', async () => {
  const { userId } = await refused();
  await refused(userId);
  const third = await h.gameOrder({ userId });
  await run(third.orderId);
  const rc = await h.boot();
  const maxAge = buildE2eEnv().HELD_MAX_AGE_MS;
  expect(await sweep(rc, third.orderId, maxAge - 1)).toEqual({ 'keep:customerReviews': 1 });
  expect(await sweep(rc, third.orderId, maxAge)).toMatchObject({ refunded: 1 });
  expect(await statusOf(third.orderId)).toBe('REFUNDED');
  expect(await attemptsOf(t.db, third.orderId)).toEqual([]);
});

it('a purchase still without an answer counts: the next order does not slip in beside it', async () => {
  const { userId } = await refused();
  const [second, third] = [await h.gameOrder({ userId }), await h.gameOrder({ userId })];
  t.script.set(second.orderId, 'NOT_SENT');
  const [a, b] = [await t.boot(), await t.boot()];
  // The second order's SENDING row is committed, its answer not yet there.
  a.hooks.afterSendingFn = async () => {
    await run(third.orderId, b);
  };
  await run(second.orderId, a);
  expect(await statusOf(second.orderId)).toBe('NEEDS_REVIEW');
  expect(await statusOf(third.orderId)).toBe('HELD');
  expect(await attemptsOf(t.db, third.orderId)).toEqual([]);
});

it('the first question answered too early (no lock): the SENDING commit still refuses', async () => {
  const { userId } = await refused();
  await refused(userId);
  const third = await h.gameOrder({ userId });
  const worker = await t.boot();
  const early = jest.spyOn(worker.moduleRef.get(AttemptsRepository), 'customerReviewsFull');
  early.mockResolvedValue(false);
  await run(third.orderId, worker);
  expect(early).toHaveBeenCalledTimes(1);
  expect(await statusOf(third.orderId)).toBe('HELD');
  expect(await attemptsOf(t.db, third.orderId)).toEqual([]);
});

it('two orders at the same moment with one review: only one of them gets an attempt', async () => {
  const { userId } = await refused();
  const pair = [await h.gameOrder({ userId }), await h.gameOrder({ userId })];
  for (const { orderId } of pair) t.script.set(orderId, 'NOT_SENT');
  const workers = [await t.boot(), await t.boot()];
  await Promise.all(pair.map(({ orderId }, i) => run(orderId, workers[i])));
  const statuses = await Promise.all(pair.map(({ orderId }) => statusOf(orderId)));
  expect(statuses.sort()).toEqual(['HELD', 'NEEDS_REVIEW']);
  const attempts = await Promise.all(pair.map(({ orderId }) => attemptsOf(t.db, orderId)));
  expect(attempts.flat()).toHaveLength(1);
});

it('Stars of the same customer are not held', async () => {
  pinChain(t.gateway, 0);
  const stars = await h.order();
  await refused(stars.userId);
  await refused(stars.userId);
  await run(stars.orderId);
  expect(await statusOf(stars.orderId)).toBe('DELIVERED');
});
