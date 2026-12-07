import { REWARD_SKIP_REASONS } from '@repo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Order, Prisma, Tx } from '../src/index';
import { grantDeliveryRewards } from '../src/rewards/delivery-rewards';
import { db } from './client';
import { refusedAtCommit } from './promo-fixtures';
import {
  BONUS_OF_FACTORY_ORDER,
  COINS_OF_FACTORY_ORDER,
  deliverByTransition,
  inviterAndBuyer,
  processingOrder,
  setPromoSettings,
  userWithWallet,
} from './reward-fixtures';

// Phase 10 S3, migration p10_rewards_guard (deviation 2026-11-27: the S2 guard, moved here). The
// database refuses at COMMIT a DELIVERED without its OrderReward, a decision that does not match
// its entries, and a REFERRAL_BONUS or a cashback EARN that no decision made.

beforeEach(() => setPromoSettings());

/** Attempt SENDING -> CONFIRMED and the raw status write, then `extra` (all in one transaction). */
function deliverRaw(order: Order, extra: (tx: Tx) => Promise<unknown> = () => Promise.resolve()) {
  return db.$transaction(async (tx) => {
    const attempt = await tx.fulfillmentAttempt.create({
      data: {
        orderId: order.id,
        attemptNo: 1,
        adapter: 'FRAGMENT',
        status: 'SENDING',
        request: {},
        externalRef: `raw-${order.id}`,
      },
    });
    await tx.fulfillmentAttempt.update({
      where: { id: attempt.id },
      data: { status: 'CONFIRMED' },
    });
    await tx.order.update({ where: { id: order.id }, data: { status: 'DELIVERED' } });
    await extra(tx);
  });
}

function decision(
  order: Order,
  data: Partial<Prisma.OrderRewardUncheckedCreateInput> = {},
): Prisma.OrderRewardUncheckedCreateInput {
  return {
    orderId: order.id,
    buyerId: order.userId,
    referrerId: null,
    referralBps: 100,
    referralTiyin: 0n,
    cashbackBps: 50,
    cashbackCoins: 0n,
    coinUnitTiyin: 10_000n,
    skipReason: 'NO_REFERRER',
    ...data,
  };
}

describe('Order -> DELIVERED needs its OrderReward', () => {
  it('a raw DELIVERED without a decision is refused', async () => {
    const order = await processingOrder(await userWithWallet());
    await refusedAtCommit(deliverRaw(order), 'became DELIVERED without its OrderReward');
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      'PROCESSING',
    );
  });

  it('the hook in the same transaction satisfies it', async () => {
    const order = await processingOrder(await userWithWallet());
    await deliverRaw(order, (tx) => grantDeliveryRewards(tx, order.id));
    expect(await db.orderReward.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('a decision for another buyer is refused', async () => {
    const order = await processingOrder(await userWithWallet());
    const other = await userWithWallet();
    await refusedAtCommit(
      deliverRaw(order, (tx) =>
        tx.orderReward.create({ data: decision(order, { buyerId: other.id }) }),
      ),
      /another buyer|not the decision of an order/,
    );
  });

  it('an inviter that is not the buyer’s inviter is refused', async () => {
    const { buyer } = await inviterAndBuyer();
    const stranger = await userWithWallet();
    const order = await processingOrder(buyer);
    await refusedAtCommit(
      deliverRaw(order, (tx) =>
        tx.orderReward.create({
          data: decision(order, { referrerId: stranger.id, skipReason: 'RATE_ZERO' }),
        }),
      ),
      "not the buyer's inviter",
    );
  });

  it('a bonus above referralBps of what was paid is refused', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    const tooMuch = BONUS_OF_FACTORY_ORDER + 1n;
    await refusedAtCommit(
      deliverRaw(order, async (tx) => {
        await tx.orderReward.create({
          data: decision(order, {
            referrerId: inviter.id,
            referralTiyin: tooMuch,
            skipReason: null,
          }),
        });
        await tx.ledgerEntry.create({
          data: {
            userId: inviter.id,
            kind: 'REFERRAL_BONUS',
            amountTiyin: tooMuch,
            refType: 'REFERRAL',
            refId: order.id,
          },
        });
      }),
      'more than referralBps',
    );
  });

  it('a decided bonus without its entry is refused', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await refusedAtCommit(
      deliverRaw(order, (tx) =>
        tx.orderReward.create({
          data: decision(order, {
            referrerId: inviter.id,
            referralTiyin: BONUS_OF_FACTORY_ORDER,
            skipReason: null,
          }),
        }),
      ),
      'REFERRAL_BONUS entry does not equal',
    );
  });

  it('decided cashback without its coin entry is refused', async () => {
    const order = await processingOrder(await userWithWallet());
    await refusedAtCommit(
      deliverRaw(order, (tx) =>
        tx.orderReward.create({ data: decision(order, { cashbackCoins: COINS_OF_FACTORY_ORDER }) }),
      ),
      'cashback EARN entry does not equal',
    );
  });

  it('a coin entry the decision did not grant is refused', async () => {
    const order = await processingOrder(await userWithWallet());
    await refusedAtCommit(
      deliverRaw(order, async (tx) => {
        await tx.orderReward.create({ data: decision(order) });
        await tx.coinEntry.create({
          data: {
            userId: order.userId,
            kind: 'EARN',
            coins: 1n,
            refType: 'ORDER',
            refId: order.id,
          },
        });
      }),
      /grants none|not the cashback an OrderReward decided/,
    );
  });
});

describe('no reward without a delivery and its decision', () => {
  it('an OrderReward of an order that is not delivered is refused', async () => {
    const order = await processingOrder(await userWithWallet());
    await refusedAtCommit(
      db.orderReward.create({ data: decision(order) }),
      'not the decision of an order',
    );
  });

  it('a REFERRAL_BONUS no decision made is refused (hand-written bonus)', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    await refusedAtCommit(
      db.ledgerEntry.create({
        data: {
          userId: inviter.id,
          kind: 'REFERRAL_BONUS',
          amountTiyin: 100n,
          refType: 'ADMIN_ACTION',
          refId: order.id,
        },
      }),
      'not the bonus an OrderReward decided',
    );
  });

  it('a cashback EARN no decision made is refused', async () => {
    const order = await processingOrder(await userWithWallet());
    await deliverByTransition(order.id);
    const other = await processingOrder(await userWithWallet());
    await refusedAtCommit(
      db.coinEntry.create({
        data: { userId: other.userId, kind: 'EARN', coins: 2n, refType: 'ORDER', refId: other.id },
      }),
      'not the cashback an OrderReward decided',
    );
  });
});

describe('the skip reasons of the code are the ones the CHECK accepts', () => {
  it.each(REWARD_SKIP_REASONS)('%s is stored', async (skipReason) => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverRaw(order, (tx) =>
      tx.orderReward.create({
        data: decision(order, {
          referrerId: skipReason === 'NO_REFERRER' ? null : inviter.id,
          skipReason,
        }),
      }),
    );
    expect(
      (await db.orderReward.findUniqueOrThrow({ where: { orderId: order.id } })).skipReason,
    ).toBe(skipReason);
  });
});
