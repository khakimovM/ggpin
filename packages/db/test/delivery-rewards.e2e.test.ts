import type { OrderStatus } from '@repo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { StaleOrderStateError, refundFailedOrder, transitionOrder } from '../src/index';
import { db } from './client';
import { captureError, OPERATOR, orderIn, PRICE, RECONCILER, tonTxProof } from './order-fixtures';
import { resolve } from './order-resolve';
import {
  BONUS_OF_FACTORY_ORDER,
  COINS_OF_FACTORY_ORDER,
  deliverByTransition,
  inviterAndBuyer,
  processingOrder,
  reviewOrderOf,
  rewardRows,
  setPromoSettings,
  userWithWallet,
} from './reward-fixtures';

// Phase 10 S3, roadmap criterion 1 ("referral / cashback only on DELIVERED"): the applyTransition
// hook grants the rewards in the delivery's own transaction, on every delivery path and only there.

beforeEach(() => setPromoSettings());

const NOTHING = { reward: null, bonus: [], cashback: [] };

async function moveTo(orderId: string, status: OrderStatus): Promise<void> {
  const step = (from: OrderStatus, to: OrderStatus, reason?: 'ADAPTER_ERROR' | 'RECIPIENT_GONE') =>
    db.$transaction((tx) =>
      reason === undefined
        ? transitionOrder(tx, {
            orderId,
            from,
            to: to as Exclude<OrderStatus, 'HELD' | 'NEEDS_REVIEW' | 'FAILED'>,
            actor: 'system',
          })
        : transitionOrder(tx, {
            orderId,
            from,
            to: to as 'HELD' | 'NEEDS_REVIEW' | 'FAILED',
            reason,
            actor: 'system',
          }),
    );
  switch (status) {
    case 'HELD':
    case 'NEEDS_REVIEW':
      await step('PROCESSING', status, 'ADAPTER_ERROR');
      return;
    case 'FAILED':
      await step('PROCESSING', 'FAILED', 'RECIPIENT_GONE');
      return;
    case 'REFUNDED':
      await step('PROCESSING', 'FAILED', 'RECIPIENT_GONE');
      await db.$transaction((tx) => refundFailedOrder(tx, { orderId, actor: 'system' }));
      return;
    default:
      throw new Error(`no step to ${status}`);
  }
}

describe('criterion 1: no reward on any move but DELIVERED', () => {
  it('PAID -> QUEUED -> PROCESSING writes nothing', async () => {
    const { buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer); // walked PAID -> QUEUED -> PROCESSING
    expect(await rewardRows(order.id)).toEqual(NOTHING);
  });

  it.each(['HELD', 'NEEDS_REVIEW', 'FAILED', 'REFUNDED'] as const)(
    'PROCESSING -> %s writes nothing',
    async (status) => {
      const { buyer } = await inviterAndBuyer();
      const order = await processingOrder(buyer);
      await moveTo(order.id, status);
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(status);
      expect(await rewardRows(order.id)).toEqual(NOTHING);
    },
  );

  it('PAID -> CANCELLED (admin) writes nothing', async () => {
    const { buyer } = await inviterAndBuyer();
    const order = await orderIn(buyer, 'PAID');
    await db.$transaction((tx) =>
      transitionOrder(tx, {
        orderId: order.id,
        from: 'PAID',
        to: 'CANCELLED',
        actor: 'admin',
        actorRef: 'owner-1',
      }),
    );
    expect(await rewardRows(order.id)).toEqual(NOTHING);
  });

  it('PROCESSING -> DELIVERED (worker) grants exactly one bonus and one cashback', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    const rows = await rewardRows(order.id);
    expect(rows.reward).toMatchObject({
      buyerId: buyer.id,
      referrerId: inviter.id,
      referralBps: 100,
      referralTiyin: BONUS_OF_FACTORY_ORDER,
      cashbackBps: 50,
      cashbackCoins: COINS_OF_FACTORY_ORDER,
      coinUnitTiyin: 10_000n,
      skipReason: null,
    });
    expect(rows.bonus).toMatchObject([
      { userId: inviter.id, amountTiyin: BONUS_OF_FACTORY_ORDER, refType: 'REFERRAL' },
    ]);
    expect(rows.cashback).toMatchObject([
      { userId: buyer.id, coins: COINS_OF_FACTORY_ORDER, refType: 'ORDER' },
    ]);
  });

  it.each([
    ['reconciler', RECONCILER],
    ['operator', OPERATOR],
  ] as const)('NEEDS_REVIEW -> DELIVERED (%s resolve) grants exactly once', async (_, resolver) => {
    const { inviter, buyer } = await inviterAndBuyer();
    const { order, transfer } = await reviewOrderOf(buyer);
    await resolve({ orderId: order.id, to: 'DELIVERED', proof: tonTxProof(transfer), resolver });
    const rows = await rewardRows(order.id);
    expect(rows.reward).toMatchObject({ referrerId: inviter.id, skipReason: null });
    expect(rows.bonus).toHaveLength(1);
    expect(rows.cashback).toHaveLength(1);
  });
});

describe('amounts: what was paid, rounded down', () => {
  it('the base is price minus discount (Q4)', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer, 250_000n);
    await deliverByTransition(order.id);
    // paid 47 500 so'm: 1% = 475 so'm; 0.5% = 237.5 so'm = 2.375 coins -> 2.
    const rows = await rewardRows(order.id);
    expect(rows.reward).toMatchObject({ referralTiyin: 47_500n, cashbackCoins: 2n });
    expect(rows.bonus[0]).toMatchObject({ userId: inviter.id, amountTiyin: 47_500n });
  });

  it('a rate change applies to the next delivery and is snapshotted (Q14)', async () => {
    const { buyer } = await inviterAndBuyer();
    const first = await processingOrder(buyer);
    await deliverByTransition(first.id);
    await setPromoSettings({ referralBps: 200, cashbackBps: 300, coinUnitTiyin: '5000' });
    const second = await processingOrder(buyer);
    await deliverByTransition(second.id);
    expect((await rewardRows(first.id)).reward).toMatchObject({
      referralBps: 100,
      cashbackBps: 50,
      coinUnitTiyin: 10_000n,
    });
    // 2% of 50 000 so'm = 1 000 so'm; 3% = 1 500 so'm = 30 coins of 50 so'm (CR #12 snapshot).
    expect((await rewardRows(second.id)).reward).toMatchObject({
      referralBps: 200,
      referralTiyin: 100_000n,
      cashbackBps: 300,
      cashbackCoins: 30n,
      coinUnitTiyin: 5_000n,
    });
  });
});

describe('skip reasons', () => {
  it('no inviter: cashback only, NO_REFERRER', async () => {
    const buyer = await userWithWallet();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    const rows = await rewardRows(order.id);
    expect(rows.reward).toMatchObject({
      referrerId: null,
      referralTiyin: 0n,
      cashbackCoins: COINS_OF_FACTORY_ORDER,
      skipReason: 'NO_REFERRER',
    });
    expect(rows.bonus).toEqual([]);
    expect(rows.cashback).toHaveLength(1);
  });

  it('a blocked inviter gets nothing (REFERRER_BLOCKED); the buyer keeps the cashback', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    await db.user.update({ where: { id: inviter.id }, data: { isBlocked: true } });
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    const rows = await rewardRows(order.id);
    expect(rows.reward).toMatchObject({
      referrerId: inviter.id,
      referralTiyin: 0n,
      skipReason: 'REFERRER_BLOCKED',
    });
    expect(rows.bonus).toEqual([]);
    expect(rows.cashback).toHaveLength(1);
  });

  it('referral rate 0: RATE_ZERO; cashback rate 0: no coin entry', async () => {
    await setPromoSettings({ referralBps: 0, cashbackBps: 0 });
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    expect(await rewardRows(order.id)).toMatchObject({
      reward: {
        referrerId: inviter.id,
        referralTiyin: 0n,
        cashbackCoins: 0n,
        skipReason: 'RATE_ZERO',
      },
      bonus: [],
      cashback: [],
    });
  });

  it.each([
    ['a missing row', { referralDailyCapTiyin: undefined }],
    ['a rate above 3%', { referralBps: 301 }],
    ['money as a JSON number', { coinUnitTiyin: 10_000 }],
    ['a zero coin unit', { coinUnitTiyin: '0' }],
    ['a coin unit below 1 000 tiyin', { coinUnitTiyin: '999' }],
    ['a coin unit above 1 000 000 tiyin', { coinUnitTiyin: '1000001' }],
    ['referral + cashback above 5%', { referralBps: 300, cashbackBps: 201 }],
  ] as const)(
    'broken settings (%s): nothing granted, SETTINGS_INVALID, still DELIVERED',
    async (_, rows) => {
      await setPromoSettings(rows);
      const { inviter, buyer } = await inviterAndBuyer();
      const order = await processingOrder(buyer);
      await deliverByTransition(order.id);
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
        'DELIVERED',
      );
      expect(await rewardRows(order.id)).toMatchObject({
        reward: {
          referrerId: inviter.id,
          referralBps: 0,
          referralTiyin: 0n,
          cashbackBps: 0,
          cashbackCoins: 0n,
          // The D-72 default, inside OrderReward_coin_unit_check's 1 000..1 000 000 (SA N-1).
          coinUnitTiyin: 10_000n,
          skipReason: 'SETTINGS_INVALID',
        },
        bonus: [],
        cashback: [],
      });
    },
  );
});

describe('one decision per order', () => {
  it('a second DELIVERED of the same order is refused (stale CAS) and writes nothing more', async () => {
    const { buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    // The very move again (the attempt is CONFIRMED already): the status CAS finds DELIVERED.
    const error = await captureError(
      db.$transaction((tx) =>
        transitionOrder(tx, {
          orderId: order.id,
          from: 'PROCESSING',
          to: 'DELIVERED',
          actor: 'system',
        }),
      ),
    );
    expect(error).toBeInstanceOf(StaleOrderStateError);
    const rows = await rewardRows(order.id);
    expect(rows.bonus).toHaveLength(1);
    expect(rows.cashback).toHaveLength(1);
    expect(await db.orderReward.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('the buyer paid the price; the inviter got the bonus without a wallet debit', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    const sum = async (userId: string) =>
      (await db.ledgerEntry.findMany({ where: { userId } })).reduce(
        (s, e) => s + e.amountTiyin,
        0n,
      );
    expect(await sum(buyer.id)).toBe(-PRICE);
    expect(await sum(inviter.id)).toBe(BONUS_OF_FACTORY_ORDER);
  });
});
