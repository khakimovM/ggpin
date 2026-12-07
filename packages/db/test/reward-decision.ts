import type { Order, Prisma, Tx, User } from '../src/index';
import { grantDeliveryRewards } from '../src/rewards/delivery-rewards';
import { db } from './client';
import { createOrder, createUser } from './factories';
import { walkTo } from './order-fixtures';

// For the e2e files that write a DELIVERED or a reward row by hand (phase 10 S3, migration
// p10_rewards_guard): the database accepts a DELIVERED only with its OrderReward in the same
// transaction, an OrderReward only for a delivered order of its buyer, and a REFERRAL_BONUS or a
// cashback EARN only when a decision made it. These helpers write the exact rows the guards want.

/** The decision of the delivery hook, in `tx` (after the order's DELIVERED write). */
export const decideRewards = (tx: Tx, orderId: string) => grantDeliveryRewards(tx, orderId);

/** A hand-written decision for `order` (no inviter, nothing granted unless `data` says so). */
export function decision(
  order: Pick<Order, 'id' | 'userId'>,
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
    // 10 so'm a coin: the factory order (50 000 so'm at 50 bps) allows up to 25 coins, room for
    // the files that test the coin columns themselves (the cashback bound of p10_rewards_guard).
    coinUnitTiyin: 1_000n,
    skipReason: 'NO_REFERRER',
    ...data,
  };
}

/** The decision row plus the entries it grants (bonus to the inviter, cashback to the buyer). */
export async function writeDecision(
  tx: Tx,
  data: Prisma.OrderRewardUncheckedCreateInput,
): Promise<{ id: string }> {
  const row = await tx.orderReward.create({ data, select: { id: true } });
  const bonus = data.referralTiyin ?? 0n;
  if (typeof bonus === 'bigint' && bonus > 0n && typeof data.referrerId === 'string') {
    await tx.ledgerEntry.create({
      data: {
        userId: data.referrerId,
        kind: 'REFERRAL_BONUS',
        amountTiyin: bonus,
        refType: 'REFERRAL',
        refId: data.orderId,
      },
    });
  }
  const coins = data.cashbackCoins ?? 0n;
  if (typeof coins === 'bigint' && coins > 0n) {
    await tx.coinEntry.create({
      data: {
        userId: data.buyerId,
        kind: 'EARN',
        coins,
        refType: 'ORDER',
        refId: data.orderId,
      },
    });
  }
  return row;
}

/** Attempt SENDING -> CONFIRMED and the raw DELIVERED write of a PROCESSING order, in `tx`. */
export async function rawDelivered(tx: Tx, orderId: string): Promise<void> {
  const attempt = await tx.fulfillmentAttempt.create({
    data: {
      orderId,
      attemptNo: 1,
      adapter: 'FRAGMENT',
      status: 'SENDING',
      request: {},
      externalRef: `decided-${orderId}`,
    },
  });
  await tx.fulfillmentAttempt.update({ where: { id: attempt.id }, data: { status: 'CONFIRMED' } });
  await tx.order.update({ where: { id: orderId }, data: { status: 'DELIVERED' } });
}

/** The worker's commit by hand: the attempt CONFIRMED, the order DELIVERED, its decision. */
export function confirmAndDeliver(orderId: string, attemptId: string): Promise<void> {
  return db.$transaction(async (tx) => {
    await tx.fulfillmentAttempt.update({ where: { id: attemptId }, data: { status: 'CONFIRMED' } });
    await tx.order.update({ where: { id: orderId }, data: { status: 'DELIVERED' } });
    await decideRewards(tx, orderId);
  });
}

/**
 * A delivered order of `buyer` whose decision is `data` (written by hand, with its entries), for
 * the files that test the OrderReward or CoinEntry columns themselves. `buyer` defaults to a new
 * user; an inviter in `data` must already be the buyer's `referredById`.
 */
export async function decidedOrder(
  data: Partial<Prisma.OrderRewardUncheckedCreateInput> = {},
  buyer?: User,
) {
  const user = buyer ?? (await createUser());
  const order = await createOrder(user);
  await walkTo(order.id, 'PROCESSING');
  const reward = await db.$transaction(async (tx) => {
    await rawDelivered(tx, order.id);
    return writeDecision(tx, decision(order, data));
  });
  return { order, reward };
}
