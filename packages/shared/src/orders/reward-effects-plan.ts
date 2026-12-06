// The after-commit effects of the rewards of one delivery (phase 10 S3, plan 3.1). Split from
// order-effects-plan.ts when the phase 9 refund effects landed next to it (file size).
import type { NotifyJob } from '../notify';
import type { RewardSkipReason } from '../promo/reward-alerts';
import { tashkentDayKey } from '../tashkent-time';

/** What a DELIVERED transition granted (its OrderReward row, phase 10 S3), after its commit. */
export interface DeliveryRewardFacts {
  readonly orderId: string;
  readonly buyerId: string;
  /** The inviter the decision looked at; null when the buyer has none (or it was the buyer). */
  readonly referrerId: string | null;
  readonly referralTiyin: bigint;
  readonly cashbackCoins: bigint;
  readonly skipReason: RewardSkipReason | null;
  /** OrderReward.createdAt: its Tashkent day is the refId of the settings alert. */
  readonly decidedAt: Date;
}

export interface RewardEffectsPlan {
  /**
   * REFERRAL_BONUS (`referral-<orderId>`) for the inviter; `rewardsSettingsInvalid` for the owner
   * (one per Tashkent day) when the settings were broken; nothing for cashback or another skip.
   */
  readonly notifyJobs: readonly NotifyJob[];
  /** The inviter, whose `wallet:{userId}` cache is stale after the REFERRAL_BONUS entry. */
  readonly invalidateWalletOf: string | null;
  /** The buyer, whose coin balance cache is stale after the cashback EARN entry. */
  readonly invalidateCoinsOf: string | null;
}

/**
 * The after-commit effects of the rewards of one delivery (plan 3.1). Pure, so the delivery path
 * and the reconciler's replay from the OrderReward row queue the same ids. Zero amounts plan
 * nothing: no message about a bonus of 0, no cache to delete.
 */
export function rewardEffectsOf(facts: DeliveryRewardFacts): RewardEffectsPlan {
  const inviter = facts.referralTiyin > 0n ? facts.referrerId : null;
  const jobs: NotifyJob[] = [];
  if (inviter !== null) jobs.push({ kind: 'REFERRAL_BONUS', refId: facts.orderId });
  if (facts.skipReason === 'SETTINGS_INVALID') {
    const refId = tashkentDayKey(facts.decidedAt);
    jobs.push({ kind: 'OWNER_ALERT', alert: 'rewardsSettingsInvalid', refId });
  }
  return {
    notifyJobs: jobs,
    invalidateWalletOf: inviter,
    invalidateCoinsOf: facts.cashbackCoins > 0n ? facts.buyerId : null,
  };
}
