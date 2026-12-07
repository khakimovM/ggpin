// The rewards of a delivered order (phase 10 S3, plan 3.1, D-72 (3), (4), (6)): the inviter's
// referral bonus (LedgerEntry REFERRAL_BONUS, REFERRAL/<orderId>), the buyer's cashback coins
// (CoinEntry EARN, ORDER/<orderId>) and the decision row (OrderReward), written in the SAME
// transaction as the move to DELIVERED. Called ONLY from applyTransition (order-transition-core.ts)
// when `to === 'DELIVERED'`, so every delivery path (the worker's runners and TON outcomes, the
// reconciler, the owner's resolve) grants through here and nowhere else; a static test holds the
// REFERRAL_BONUS and EARN writes to this folder. The migration p10_rewards_guard refuses, at
// COMMIT, a DELIVERED without a matching OrderReward.
//
// Write order (review CR #2): every amount is decided first, then the decision row is written,
// and only then the entries it grants. An entry is therefore never written before the decision
// that justifies it, so a row-level policy on the ledger (p11 RLS: `EXISTS OrderReward`) can be
// strict. The guards themselves are deferred and would accept either order.
//
// Amounts come only from the shared reward math (@repo/shared promo/reward-math): what the buyer
// paid is `priceTiyin - discountTiyin`; bonus and cashback round DOWN.
//
// Locks: the order row is already locked by the status update. The inviter's daily cap is
// serialised by `pg_advisory_xact_lock('referral-cap:<referrerId>')`; the inviter's WALLET row is
// NOT locked (a credit never lowers a balance, and "wallet -> order" stays the only lock order
// that involves a wallet: the inviter's own purchase holds its wallet, never this advisory key).
import {
  PROMO_SETTINGS_DEFAULT,
  capReferralBonus,
  cashbackCoins,
  referralBonusTiyin,
  type DeliveryRewardFacts,
  type PromoSettings,
  type RewardSkipReason,
} from '@repo/shared';
import { appendLedgerEntry, assertInTransaction, type Tx } from '../ledger/ledger.js';
import { readPromoSettings } from './reward-settings.js';

/** The advisory key of an inviter's daily cap (one delivery transaction at a time per inviter). */
export function referralCapLockKey(referrerId: string): string {
  return `referral-cap:${referrerId}`;
}

/**
 * The daily cap was asked to run outside READ COMMITTED. Its sum must see every bonus committed
 * before the advisory lock was granted, and only READ COMMITTED takes a new snapshot per statement
 * (REPEATABLE READ / SERIALIZABLE keep the first statement's): the same rule as the p11 card cap
 * (GG006). Thrown before anything is written; the whole delivery transaction rolls back.
 */
export class RewardIsolationError extends Error {
  constructor(
    readonly orderId: string,
    readonly isolation: string,
  ) {
    super(`Order ${orderId}: delivery rewards need READ COMMITTED, not ${isolation}`);
    this.name = 'RewardIsolationError';
  }
}

interface ReferralPart {
  readonly referrerId: string | null;
  readonly tiyin: bigint;
  readonly skipReason: RewardSkipReason | null;
}

interface DeliveredOrder {
  readonly id: string;
  readonly buyerId: string;
  readonly inviterId: string | null;
  /** `User.isBlocked || User.purchaseFrozen` of the buyer, read in this transaction. */
  readonly buyerBlocked: boolean;
  readonly paidTiyin: bigint;
}

/**
 * Gross REFERRAL_BONUS the inviter got today: the Tashkent calendar day of the database clock
 * (`now()`, the transaction's start). Reversals do not free the cap (docs/04). `createdAt` is a
 * UTC timestamp, so the Tashkent midnight is turned back into UTC before the comparison.
 */
async function grantedTodayTiyin(tx: Tx, referrerId: string): Promise<bigint> {
  const rows = await tx.$queryRaw<{ total: bigint }[]>`
    SELECT COALESCE(SUM("amountTiyin"), 0)::bigint AS "total" FROM "LedgerEntry"
    WHERE "userId" = ${referrerId} AND "kind"::text = 'REFERRAL_BONUS'
      AND "createdAt" >= ((date_trunc('day', now() AT TIME ZONE 'Asia/Tashkent')
        AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'UTC')`;
  return rows[0]?.total ?? 0n;
}

/** Refuses any isolation but READ COMMITTED before the cap lock is taken (review L-1 / CR #8). */
async function assertReadCommitted(tx: Tx, orderId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ level: string }[]>`
    SELECT pg_catalog.current_setting('transaction_isolation') AS "level"`;
  const level = rows[0]?.level ?? 'unknown';
  if (level !== 'read committed') throw new RewardIsolationError(orderId, level);
}

/** The inviter's bonus, decided (capped under the lock) but NOT written yet. */
async function decideReferral(
  tx: Tx,
  order: DeliveredOrder,
  settings: PromoSettings,
): Promise<ReferralPart> {
  const referrerId = order.inviterId;
  // The DB forbids self-referral (User CHECK); checked again because a bonus to oneself is money.
  if (referrerId === null || referrerId === order.buyerId) {
    return { referrerId: null, tiyin: 0n, skipReason: 'NO_REFERRER' };
  }
  const referrer = await tx.user.findUniqueOrThrow({
    where: { id: referrerId },
    select: { isBlocked: true },
  });
  if (referrer.isBlocked) return { referrerId, tiyin: 0n, skipReason: 'REFERRER_BLOCKED' };
  if (settings.referralBps === 0) return { referrerId, tiyin: 0n, skipReason: 'RATE_ZERO' };
  const bonus = referralBonusTiyin(order.paidTiyin, settings.referralBps);
  if (bonus === 0n) return { referrerId, tiyin: 0n, skipReason: null };
  await assertReadCommitted(tx, order.id);
  const key = referralCapLockKey(referrerId);
  await tx.$queryRaw`SELECT 1 AS "locked" FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  // Read only AFTER the lock: under READ COMMITTED this statement's snapshot already holds the
  // bonus of the transaction that released the lock.
  const capped = capReferralBonus({
    bonusTiyin: bonus,
    grantedTodayTiyin: await grantedTodayTiyin(tx, referrerId),
    capTiyin: settings.referralDailyCapTiyin,
  });
  if (capped === 0n) return { referrerId, tiyin: 0n, skipReason: 'DAILY_CAP' };
  return { referrerId, tiyin: capped, skipReason: null };
}

async function loadOrder(tx: Tx, orderId: string): Promise<DeliveredOrder> {
  const row = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      id: true,
      userId: true,
      priceTiyin: true,
      discountTiyin: true,
      user: { select: { referredById: true, isBlocked: true, purchaseFrozen: true } },
    },
  });
  return {
    id: row.id,
    buyerId: row.userId,
    inviterId: row.user.referredById,
    buyerBlocked: row.user.isBlocked || row.user.purchaseFrozen,
    paidTiyin: row.priceTiyin - row.discountTiyin,
  };
}

/** What the delivery decided: the decision row's values (entries follow from them). */
interface Decision {
  readonly referral: ReferralPart;
  readonly coins: bigint;
  readonly settings: PromoSettings | null;
}

/** Nothing granted, for a reason that stops both rewards; the inviter is still recorded. */
function nothing(order: DeliveredOrder, skipReason: RewardSkipReason): ReferralPart {
  const referrerId = order.inviterId === order.buyerId ? null : order.inviterId;
  return { referrerId, tiyin: 0n, skipReason };
}

async function decide(tx: Tx, order: DeliveredOrder): Promise<Decision> {
  const settings = await readPromoSettings(tx);
  // Broken settings first: the owner must hear of them whoever the buyer is.
  if (settings === null) {
    return { referral: nothing(order, 'SETTINGS_INVALID'), coins: 0n, settings };
  }
  // A blocked or frozen buyer earns nobody anything (owner decision 2026-11-30, SA L-4).
  if (order.buyerBlocked) {
    return { referral: nothing(order, 'BUYER_BLOCKED'), coins: 0n, settings };
  }
  const referral = await decideReferral(tx, order, settings);
  const coins = cashbackCoins(order.paidTiyin, settings.cashbackBps, settings.coinUnitTiyin);
  return { referral, coins, settings };
}

/**
 * Grants and records the rewards of a delivered order, inside the delivery's transaction. Returns
 * the facts the after-commit effects are planned from (`rewardEffectsOf`). A second call for the
 * same order fails on the unique keys (OrderReward.orderId, the entries' refs): there is exactly
 * one decision per order. Broken settings grant nothing and say so (`SETTINGS_INVALID`); the
 * delivery itself goes on, because what was delivered cannot be taken back.
 */
export async function grantDeliveryRewards(tx: Tx, orderId: string): Promise<DeliveryRewardFacts> {
  assertInTransaction(tx, 'grantDeliveryRewards');
  const order = await loadOrder(tx, orderId);
  const { referral, coins, settings } = await decide(tx, order);
  // The decision row first (see the header). With broken settings no rate was applied: the rates
  // are recorded as 0 and the coin unit as the D-72 default (NOT NULL; nothing was converted).
  const row = await tx.orderReward.create({
    data: {
      orderId: order.id,
      buyerId: order.buyerId,
      referrerId: referral.referrerId,
      referralBps: settings?.referralBps ?? 0,
      referralTiyin: referral.tiyin,
      cashbackBps: settings?.cashbackBps ?? 0,
      cashbackCoins: coins,
      coinUnitTiyin: settings?.coinUnitTiyin ?? PROMO_SETTINGS_DEFAULT.coinUnitTiyin,
      skipReason: referral.skipReason,
    },
    select: { createdAt: true },
  });
  if (referral.referrerId !== null && referral.tiyin > 0n) {
    await appendLedgerEntry(tx, {
      userId: referral.referrerId,
      kind: 'REFERRAL_BONUS',
      amountTiyin: referral.tiyin,
      refType: 'REFERRAL',
      refId: order.id,
    });
  }
  if (coins > 0n) {
    await tx.coinEntry.create({
      data: { userId: order.buyerId, kind: 'EARN', coins, refType: 'ORDER', refId: order.id },
    });
  }
  return {
    orderId: order.id,
    buyerId: order.buyerId,
    referrerId: referral.referrerId,
    referralTiyin: referral.tiyin,
    cashbackCoins: coins,
    skipReason: referral.skipReason,
    decidedAt: row.createdAt,
  };
}
