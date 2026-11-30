import { beforeEach, describe, expect, it } from 'vitest';
import { appendLedgerEntry, lockWallet, transitionOrder } from '../src/index';
import { db } from './client';
import { bypassingGuards } from './order-fixtures';
import { heldTransaction, TEST_MS } from './race-utils';
import {
  BONUS_OF_FACTORY_ORDER,
  bonusTotal,
  deliverByTransition,
  inviterAndBuyer,
  processingOrder,
  rewardRows,
  setPromoSettings,
  userWithWallet,
} from './reward-fixtures';

// Phase 10 S3, D-72 (3): an inviter gets at most REFERRAL_DAILY_CAP_TIYIN of referral bonus per
// Tashkent day; what fits is granted (whole so'm, down), the rest never; the cap is held under the
// `referral-cap:<referrerId>` advisory lock, and the inviter's wallet is never locked for it.

beforeEach(() => setPromoSettings());

/** Delivers one factory order (bonus 500 so'm) of a fresh buyer invited by `inviterId`. */
async function deliverFor(inviterId: string) {
  const buyer = await userWithWallet(inviterId);
  const order = await processingOrder(buyer);
  await deliverByTransition(order.id);
  return rewardRows(order.id);
}

describe('the daily cap, at the edge (±1 tiyin)', () => {
  it.each([
    ['cap = today + bonus: the whole bonus', 2n * BONUS_OF_FACTORY_ORDER, 50_000n],
    ['cap 1 tiyin less: cut, down to a whole so‘m', 2n * BONUS_OF_FACTORY_ORDER - 1n, 49_900n],
    ['cap 1 tiyin more: the whole bonus', 2n * BONUS_OF_FACTORY_ORDER + 1n, 50_000n],
  ])('%s', async (_, cap, granted) => {
    await setPromoSettings({ referralDailyCapTiyin: cap.toString() });
    const { inviter } = await inviterAndBuyer();
    expect((await deliverFor(inviter.id)).reward).toMatchObject({ referralTiyin: 50_000n });
    const second = await deliverFor(inviter.id);
    expect(second.reward).toMatchObject({ referralTiyin: granted, skipReason: null });
    expect(second.bonus).toMatchObject([{ amountTiyin: granted }]);
    expect(await bonusTotal(inviter.id)).toBe(50_000n + granted);
  });

  it('nothing left: no entry, DAILY_CAP, the buyer still gets the cashback', async () => {
    await setPromoSettings({ referralDailyCapTiyin: BONUS_OF_FACTORY_ORDER.toString() });
    const { inviter } = await inviterAndBuyer();
    await deliverFor(inviter.id);
    const second = await deliverFor(inviter.id);
    expect(second.reward).toMatchObject({
      referrerId: inviter.id,
      referralTiyin: 0n,
      skipReason: 'DAILY_CAP',
    });
    expect(second.bonus).toEqual([]);
    expect(second.cashback).toHaveLength(1);
  });

  it('the cap lowered below today’s grants: DAILY_CAP, the order is still delivered', async () => {
    const { inviter } = await inviterAndBuyer();
    await deliverFor(inviter.id);
    await setPromoSettings({ referralDailyCapTiyin: (BONUS_OF_FACTORY_ORDER - 100n).toString() });
    const second = await deliverFor(inviter.id);
    expect(second.reward).toMatchObject({ referralTiyin: 0n, skipReason: 'DAILY_CAP' });
    expect(second.bonus).toEqual([]);
    expect(await bonusTotal(inviter.id)).toBe(BONUS_OF_FACTORY_ORDER);
  });

  it('less than one so‘m left: DAILY_CAP (a credit has no tiyin)', async () => {
    await setPromoSettings({ referralDailyCapTiyin: (BONUS_OF_FACTORY_ORDER + 99n).toString() });
    const { inviter } = await inviterAndBuyer();
    await deliverFor(inviter.id);
    expect((await deliverFor(inviter.id)).reward).toMatchObject({ skipReason: 'DAILY_CAP' });
  });

  it('counts only today (Tashkent): an older bonus does not use the cap', async () => {
    await setPromoSettings({ referralDailyCapTiyin: BONUS_OF_FACTORY_ORDER.toString() });
    const inviter = await userWithWallet();
    // A bonus of a day and a half ago (written with the guards off: it has no OrderReward here).
    await bypassingGuards((tx) =>
      tx.ledgerEntry.create({
        data: {
          userId: inviter.id,
          kind: 'REFERRAL_BONUS',
          amountTiyin: 9_000_000n,
          refType: 'REFERRAL',
          refId: 'older-order',
          createdAt: new Date(Date.now() - 36 * 3_600_000),
        },
      }),
    );
    expect((await deliverFor(inviter.id)).reward).toMatchObject({
      referralTiyin: BONUS_OF_FACTORY_ORDER,
      skipReason: null,
    });
  });

  it('a reversal does not free the cap (gross, docs/04)', async () => {
    await setPromoSettings({ referralDailyCapTiyin: (2n * BONUS_OF_FACTORY_ORDER).toString() });
    const { inviter } = await inviterAndBuyer();
    const first = await deliverFor(inviter.id);
    await bypassingGuards((tx) =>
      tx.ledgerEntry.create({
        data: {
          userId: inviter.id,
          kind: 'REFERRAL_BONUS_REVERSAL',
          amountTiyin: -BONUS_OF_FACTORY_ORDER,
          refType: 'REFERRAL',
          refId: first.reward?.orderId ?? 'missing',
        },
      }),
    );
    expect((await deliverFor(inviter.id)).reward).toMatchObject({ referralTiyin: 50_000n });
    expect((await deliverFor(inviter.id)).reward).toMatchObject({ skipReason: 'DAILY_CAP' });
  });
});

describe('the cap under concurrency', () => {
  it(
    '20 deliveries for one inviter at once never pass the cap',
    async () => {
      // 20 x 500 so'm = 10 000 so'm of bonus against a cap of 4 200 so'm: 8 whole bonuses, one of
      // 200 so'm, 11 DAILY_CAP. Without the advisory lock the parallel transactions all read the
      // same "granted today" and every one of them pays.
      await setPromoSettings({ referralDailyCapTiyin: '420000' });
      const inviter = await userWithWallet();
      const orders = [];
      for (let i = 0; i < 20; i += 1) {
        orders.push(await processingOrder(await userWithWallet(inviter.id)));
      }
      const results = await Promise.allSettled(orders.map((o) => deliverByTransition(o.id)));
      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
      expect(await bonusTotal(inviter.id)).toBe(420_000n);
      const rewards = await db.orderReward.findMany({ where: { referrerId: inviter.id } });
      expect(rewards).toHaveLength(20);
      expect(rewards.filter((r) => r.skipReason === 'DAILY_CAP')).toHaveLength(11);
      expect(rewards.filter((r) => r.referralTiyin === 20_000n)).toHaveLength(1);
      expect(rewards.filter((r) => r.referralTiyin === BONUS_OF_FACTORY_ORDER)).toHaveLength(8);
    },
    TEST_MS * 3,
  );
});

describe('no deadlock with the inviter’s own purchase (plan 3.1)', () => {
  it(
    'a referral’s delivery commits while the inviter’s wallet is held by a purchase',
    async () => {
      const { inviter, buyer } = await inviterAndBuyer();
      const order = await processingOrder(buyer);
      // The inviter's purchase: wallet lock (and a debit) held open, as the purchase holds it.
      const purchase = heldTransaction(async (tx) => {
        await lockWallet(tx, inviter.id);
        await appendLedgerEntry(tx, {
          userId: inviter.id,
          kind: 'ADJUSTMENT',
          amountTiyin: 100n,
          refType: 'ADMIN_ACTION',
          refId: `held-${inviter.id}`,
        });
      });
      await purchase.ready;
      await deliverByTransition(order.id); // must not wait for the wallet
      purchase.release();
      expect((await purchase.done).ok).toBe(true);
      expect((await rewardRows(order.id)).bonus).toHaveLength(1);
    },
    TEST_MS,
  );

  it(
    'the inviter’s purchase goes through while a referral’s delivery holds the cap lock',
    async () => {
      const { inviter, buyer } = await inviterAndBuyer();
      const order = await processingOrder(buyer);
      const delivery = heldTransaction(async (tx) => {
        const attempt = await tx.fulfillmentAttempt.create({
          data: {
            orderId: order.id,
            attemptNo: 1,
            adapter: 'FRAGMENT',
            status: 'SENDING',
            request: {},
            externalRef: `dl-${order.id}`,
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
      });
      await delivery.ready;
      // The purchase side: wallet lock + a debit of the inviter, while the delivery is open.
      await db.$transaction(
        async (tx) => {
          await lockWallet(tx, inviter.id);
          await appendLedgerEntry(tx, {
            userId: inviter.id,
            kind: 'ADJUSTMENT',
            amountTiyin: -100n,
            refType: 'ADMIN_ACTION',
            refId: `purchase-${inviter.id}`,
          });
        },
        { maxWait: 5_000, timeout: 10_000 },
      );
      delivery.release();
      expect((await delivery.done).ok).toBe(true);
      expect((await rewardRows(order.id)).bonus).toHaveLength(1);
    },
    TEST_MS,
  );
});
