// What a delivery decided about its rewards (phase 10 S3, plan 3.1, D-72 (6)) and the owner alert
// it can raise. The skip reasons are the values the OrderReward_values_check CHECK accepts
// (migration p10_promo_checks); a db e2e test holds the two lists together.
import { z } from 'zod';

/**
 * Why a delivery granted no referral bonus, in the order they are checked:
 * - SETTINGS_INVALID: a promo Setting row is missing or out of range: nothing is granted, not even
 *   cashback, and the owner is alerted; the delivery itself is never stopped;
 * - BUYER_BLOCKED: the buyer is blocked by an admin (`User.isBlocked`) or frozen for a negative
 *   balance (`User.purchaseFrozen`) at the moment of delivery: neither the inviter's bonus nor the
 *   buyer's cashback is granted (owner decision 2026-11-30, SA L-4); the delivery stands, no alert;
 * - NO_REFERRER: the buyer has no inviter;
 * - REFERRER_BLOCKED: the inviter is blocked by an admin (`User.isBlocked`);
 * - RATE_ZERO: REFERRAL_BPS is 0;
 * - DAILY_CAP: the inviter already got REFERRAL_DAILY_CAP_TIYIN today (Tashkent day), nothing is
 *   left. A bonus cut down to what is left is granted with no skip reason (docs/04).
 * A bonus that rounds down to 0 so'm (a tiny order) has no skip reason either: no rule refused it.
 */
export const REWARD_SKIP_REASONS = [
  'SETTINGS_INVALID',
  'BUYER_BLOCKED',
  'NO_REFERRER',
  'REFERRER_BLOCKED',
  'RATE_ZERO',
  'DAILY_CAP',
] as const;
export const RewardSkipReasonSchema = z.enum(REWARD_SKIP_REASONS);
export type RewardSkipReason = z.infer<typeof RewardSkipReasonSchema>;

/**
 * Owner alerts of the delivery rewards. `rewardsSettingsInvalid`: deliveries grant nothing because
 * the promo settings are broken. refId = the Tashkent day (`yyyymmdd`) of the delivery, so one
 * alert per day however many orders are delivered meanwhile.
 */
export const REWARD_ALERT_KINDS = ['rewardsSettingsInvalid'] as const;
export const RewardAlertKindSchema = z.enum(REWARD_ALERT_KINDS);
export type RewardAlertKind = z.infer<typeof RewardAlertKindSchema>;

/** The catalog key of each reward alert (packages/i18n, both locales). */
export const REWARD_ALERT_KEYS: Readonly<Record<RewardAlertKind, string>> = Object.freeze({
  rewardsSettingsInvalid: 'alerts.rewards.settingsInvalid',
});

/** The placeholders of each reward alert text; the renderer passes exactly these. */
export const REWARD_ALERT_PARAMS: Readonly<Record<RewardAlertKind, readonly string[]>> =
  Object.freeze({ rewardsSettingsInvalid: ['day'] });

const DAY_KEY = /^\d{8}$/;

/** The `day` of a `rewardsSettingsInvalid` refId (`yyyymmdd`), or null for anything else. */
export function parseRewardAlertDay(refId: string): string | null {
  return DAY_KEY.test(refId) ? refId : null;
}
