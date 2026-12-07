import { beforeEach, describe, expect, it } from 'vitest';
import { RewardIsolationError, transitionOrder, type Prisma } from '../src/index';
import { grantDeliveryRewards } from '../src/rewards/delivery-rewards';
import { db } from './client';
import { expectPrismaCode } from './check-helpers';
import { bypassingGuards, captureError } from './order-fixtures';
import {
  BONUS_OF_FACTORY_ORDER,
  deliverByTransition,
  inviterAndBuyer,
  processingOrder,
  rewardRows,
  setPromoSettings,
  userWithWallet,
} from './reward-fixtures';

// Phase 10 S3 review round (2026-11-30): a blocked or frozen buyer earns nothing (owner, SA L-4);
// one decision per order even when the hook is called twice (CR #5); the cap refuses any isolation
// but READ COMMITTED (CR #8, SA L-1, fulfillment L-1); the cap's day is the Tashkent day of the
// database clock, checked one minute either side of its midnight (CR #3, SA L-2).

beforeEach(() => setPromoSettings());

const NOTHING_GRANTED = { referralTiyin: 0n, cashbackCoins: 0n, skipReason: 'BUYER_BLOCKED' };

describe('BUYER_BLOCKED: a blocked or frozen buyer earns nobody anything', () => {
  it.each([
    ['blocked by an admin', { isBlocked: true }],
    ['purchase-frozen', { purchaseFrozen: true }],
  ] as const)('buyer %s: no bonus, no coins, still DELIVERED, no alert reason', async (_, flag) => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await db.user.update({ where: { id: buyer.id }, data: flag });
    await deliverByTransition(order.id);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'DELIVERED',
    );
    expect(await rewardRows(order.id)).toMatchObject({
      reward: { ...NOTHING_GRANTED, referrerId: inviter.id, referralBps: 100, cashbackBps: 50 },
      bonus: [],
      cashback: [],
    });
  });

  it('a buyer without an inviter: BUYER_BLOCKED too (no cashback)', async () => {
    const buyer = await userWithWallet();
    const order = await processingOrder(buyer);
    await db.user.update({ where: { id: buyer.id }, data: { isBlocked: true } });
    await deliverByTransition(order.id);
    expect(await rewardRows(order.id)).toMatchObject({
      reward: { ...NOTHING_GRANTED, referrerId: null },
      cashback: [],
    });
  });
});

describe('one decision per order (CR #5)', () => {
  it('the hook called again for a delivered order fails on the decision (P2002), nothing more', async () => {
    const { buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    const before = await rewardRows(order.id);
    await expectPrismaCode(
      db.$transaction((tx) => grantDeliveryRewards(tx, order.id)),
      'P2002',
    );
    expect(await rewardRows(order.id)).toEqual(before);
    expect(before.bonus).toHaveLength(1);
    expect(before.cashback).toHaveLength(1);
  });
});

describe('the cap runs in READ COMMITTED only (CR #8)', () => {
  it.each(['RepeatableRead', 'Serializable'] as const)(
    '%s: the delivery is refused before anything is written',
    async (isolationLevel: Prisma.TransactionIsolationLevel) => {
      const { buyer } = await inviterAndBuyer();
      const order = await processingOrder(buyer);
      const error = await captureError(
        db.$transaction(
          async (tx) => {
            const attempt = await tx.fulfillmentAttempt.create({
              data: {
                orderId: order.id,
                attemptNo: 1,
                adapter: 'FRAGMENT',
                status: 'SENDING',
                request: {},
                externalRef: `iso-${order.id}`,
              },
            });
            await tx.fulfillmentAttempt.update({
              where: { id: attempt.id },
              data: { status: 'CONFIRMED' },
            });
            await transitionOrder(tx, {
              orderId: order.id,
              from: 'PROCESSING',
              to: 'DELIVERED',
              actor: 'system',
            });
          },
          { isolationLevel },
        ),
      );
      expect(error).toBeInstanceOf(RewardIsolationError);
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
        'PROCESSING',
      );
      expect(await rewardRows(order.id)).toEqual({ reward: null, bonus: [], cashback: [] });
    },
  );
});

/** The Tashkent midnight that starts today, by the DATABASE clock, in epoch milliseconds. */
async function tashkentMidnightMs(): Promise<number> {
  const rows = await db.$queryRaw<{ ms: bigint }[]>`
    SELECT (extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'Asia/Tashkent')
      AT TIME ZONE 'Asia/Tashkent')) * 1000)::bigint AS "ms"`;
  const ms = rows[0]?.ms;
  if (ms === undefined) throw new Error('no database clock');
  return Number(ms);
}

describe('the cap day is the Tashkent day of the database clock (CR #3)', () => {
  it.each([
    ['one minute before its midnight: yesterday, not counted', -60_000, BONUS_OF_FACTORY_ORDER],
    ['one minute after its midnight: today, counted', 60_000, 0n],
  ] as const)('a bonus %s', async (_, offsetMs, granted) => {
    await setPromoSettings({ referralDailyCapTiyin: BONUS_OF_FACTORY_ORDER.toString() });
    const inviter = await userWithWallet();
    const createdAt = new Date((await tashkentMidnightMs()) + offsetMs);
    // An earlier bonus that fills the whole cap (guards off: it has no decision of its own here).
    await bypassingGuards((tx) =>
      tx.ledgerEntry.create({
        data: {
          userId: inviter.id,
          kind: 'REFERRAL_BONUS',
          amountTiyin: BONUS_OF_FACTORY_ORDER,
          refType: 'REFERRAL',
          refId: `edge-${String(offsetMs)}`,
          createdAt,
        },
      }),
    );
    const buyer = await userWithWallet(inviter.id);
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    expect((await rewardRows(order.id)).reward).toMatchObject({
      referralTiyin: granted,
      skipReason: granted === 0n ? 'DAILY_CAP' : null,
    });
  });
});
