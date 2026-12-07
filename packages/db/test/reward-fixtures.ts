import type { Prisma, User } from '../src/index';
import { transitionOrder } from '../src/index';
import { db } from './client';
import { createUser } from './factories';
import { addAttempt, addTransfer, orderIn } from './order-fixtures';

// Shared by the delivery-reward e2e files (phase 10 S3, plan 3.1, migration p10_rewards_guard).
// The factory order costs 50 000 so'm (5 000 000 tiyin): with the D-72 settings the inviter gets
// 1% = 500 so'm (50 000 tiyin) and the buyer 0.5% = 250 so'm = 2 coins (2.5 rounded down).

export const BONUS_OF_FACTORY_ORDER = 50_000n;
export const COINS_OF_FACTORY_ORDER = 2n;

export interface PromoSettingsRows {
  readonly referralBps?: Prisma.InputJsonValue | undefined;
  readonly cashbackBps?: Prisma.InputJsonValue | undefined;
  readonly coinUnitTiyin?: Prisma.InputJsonValue | undefined;
  readonly referralDailyCapTiyin?: Prisma.InputJsonValue | undefined;
}

const KEY_OF = {
  referralBps: 'REFERRAL_BPS',
  cashbackBps: 'CASHBACK_BPS',
  coinUnitTiyin: 'COIN_UNIT_TIYIN',
  referralDailyCapTiyin: 'REFERRAL_DAILY_CAP_TIYIN',
} as const;

/**
 * The four promo Setting rows, the D-72 values unless overridden (the e2e setup TRUNCATEs every
 * table before a test, so a test that delivers writes its own). `undefined` in `rows` leaves a key
 * out (a missing row); any other value is stored as given, valid or not.
 */
export async function setPromoSettings(rows: PromoSettingsRows = {}): Promise<void> {
  const values: Record<keyof typeof KEY_OF, Prisma.InputJsonValue | undefined> = {
    referralBps: 100,
    cashbackBps: 50,
    coinUnitTiyin: '10000',
    referralDailyCapTiyin: '10000000',
    ...rows,
  };
  await db.setting.deleteMany();
  for (const field of Object.keys(KEY_OF) as (keyof typeof KEY_OF)[]) {
    const value = values[field];
    if (value === undefined) continue;
    await db.setting.create({ data: { key: KEY_OF[field], value } });
  }
}

/** A user with a wallet row (the inviter, a buyer). */
export async function userWithWallet(referredById: string | null = null): Promise<User> {
  const user = await createUser();
  await db.wallet.create({ data: { userId: user.id } });
  if (referredById === null) return user;
  // Bound before the first order (User_referrer_guard allows the late link only then).
  return db.user.update({ where: { id: user.id }, data: { referredById } });
}

export async function inviterAndBuyer(): Promise<{ inviter: User; buyer: User }> {
  const inviter = await userWithWallet();
  const buyer = await userWithWallet(inviter.id);
  return { inviter, buyer };
}

/** A PROCESSING order of `buyer` (with its PURCHASE entry), ready to be delivered. */
export const processingOrder = (buyer: User, discountTiyin = 0n) =>
  orderIn(buyer, 'PROCESSING', { discountTiyin });

let attempts = 0;

/**
 * The worker's delivery: attempt born SENDING, confirmed, and the order moved PROCESSING ->
 * DELIVERED through `transitionOrder`, all in ONE transaction (attempt CONFIRMED only together with
 * the delivery). The rewards are granted by the applyTransition hook in that transaction.
 */
export function deliverByTransition(orderId: string) {
  return db.$transaction(
    async (tx) => {
      const attempt = await tx.fulfillmentAttempt.create({
        data: {
          orderId,
          attemptNo: 1,
          adapter: 'FRAGMENT',
          status: 'SENDING',
          request: {},
          externalRef: `rw-${++attempts}-${orderId}`,
        },
      });
      await tx.fulfillmentAttempt.update({
        where: { id: attempt.id },
        data: { status: 'CONFIRMED' },
      });
      return transitionOrder(tx, {
        orderId,
        from: 'PROCESSING',
        to: 'DELIVERED',
        actor: 'system',
      });
    },
    { maxWait: 60_000, timeout: 60_000 },
  );
}

/** A NEEDS_REVIEW order of `buyer` whose one UNKNOWN attempt paid with a CONFIRMED transfer. */
export async function reviewOrderOf(buyer: User) {
  const order = await processingOrder(buyer);
  const sending = await addAttempt(order.id, 'SENDING');
  const transfer = await addTransfer(sending.id, 'CONFIRMED');
  await db.fulfillmentAttempt.update({ where: { id: sending.id }, data: { status: 'UNKNOWN' } });
  const review = await db.order.update({
    where: { id: order.id },
    data: { status: 'NEEDS_REVIEW', statusReason: 'CONFIRM_TIMEOUT' },
  });
  return { order: review, transfer };
}

export const rewardOf = (orderId: string) => db.orderReward.findUnique({ where: { orderId } });
export const bonusEntries = (orderId: string) =>
  db.ledgerEntry.findMany({
    where: { refType: 'REFERRAL', refId: orderId, kind: 'REFERRAL_BONUS' },
  });
export const cashbackEntries = (orderId: string) =>
  db.coinEntry.findMany({ where: { refType: 'ORDER', refId: orderId, kind: 'EARN' } });

/** Every reward row of an order: the decision, the bonus entries and the cashback entries. */
export async function rewardRows(orderId: string) {
  return {
    reward: await rewardOf(orderId),
    bonus: await bonusEntries(orderId),
    cashback: await cashbackEntries(orderId),
  };
}

/** The inviter's gross REFERRAL_BONUS (every day). */
export async function bonusTotal(userId: string): Promise<bigint> {
  const rows = await db.ledgerEntry.findMany({ where: { userId, kind: 'REFERRAL_BONUS' } });
  return rows.reduce((sum, row) => sum + row.amountTiyin, 0n);
}
