import { describe, expect, it } from 'vitest';
import { notifyJobId, notifyJobSchema } from '../notify';
import { REWARD_SKIP_REASONS } from '../promo/reward-alerts';
import { rewardEffectsOf, type DeliveryRewardFacts } from './reward-effects-plan';

// Synthetic ids only. 2026-11-29 20:30 UTC is 2026-11-30 01:30 in Tashkent.
const facts: DeliveryRewardFacts = {
  orderId: 'cmorder1abc',
  buyerId: 'cmbuyer1abc',
  referrerId: 'cminviter1abc',
  referralTiyin: 10_000n,
  cashbackCoins: 1n,
  skipReason: null,
  decidedAt: new Date('2026-11-29T20:30:00.000Z'),
};

describe('rewardEffectsOf (phase 10, plan 3.1)', () => {
  it('a bonus and cashback: the inviter is told, both caches go', () => {
    const plan = rewardEffectsOf(facts);
    expect(plan.notifyJobs).toEqual([{ kind: 'REFERRAL_BONUS', refId: 'cmorder1abc' }]);
    expect(plan.notifyJobs.map((job) => notifyJobId(notifyJobSchema.parse(job)))).toEqual([
      'referral-cmorder1abc',
    ]);
    expect(plan.invalidateWalletOf).toBe('cminviter1abc');
    expect(plan.invalidateCoinsOf).toBe('cmbuyer1abc');
  });

  it('no inviter: no message and no wallet cache, cashback still clears the coin cache', () => {
    const plan = rewardEffectsOf({
      ...facts,
      referrerId: null,
      referralTiyin: 0n,
      skipReason: 'NO_REFERRER',
    });
    expect(plan).toEqual({
      notifyJobs: [],
      invalidateWalletOf: null,
      invalidateCoinsOf: 'cmbuyer1abc',
    });
  });

  it('a bonus of 0 (daily cap, rate 0) tells nobody; no cashback clears nothing', () => {
    for (const skipReason of ['DAILY_CAP', 'RATE_ZERO', 'REFERRER_BLOCKED'] as const) {
      const plan = rewardEffectsOf({ ...facts, referralTiyin: 0n, cashbackCoins: 0n, skipReason });
      expect(plan).toEqual({ notifyJobs: [], invalidateWalletOf: null, invalidateCoinsOf: null });
    }
  });

  it('broken settings: only the owner hears, once per Tashkent day of the decision', () => {
    const plan = rewardEffectsOf({
      ...facts,
      referralTiyin: 0n,
      cashbackCoins: 0n,
      skipReason: 'SETTINGS_INVALID',
    });
    expect(plan).toEqual({
      notifyJobs: [{ kind: 'OWNER_ALERT', alert: 'rewardsSettingsInvalid', refId: '20261130' }],
      invalidateWalletOf: null,
      invalidateCoinsOf: null,
    });
    const [job] = plan.notifyJobs;
    expect(job && notifyJobId(notifyJobSchema.parse(job))).toBe(
      'alert-rewardsSettingsInvalid-20261130',
    );
    // A later delivery of the same Tashkent day plans the very same job (BullMQ drops it).
    const later = rewardEffectsOf({
      ...facts,
      orderId: 'cmorder2abc',
      referralTiyin: 0n,
      cashbackCoins: 0n,
      skipReason: 'SETTINGS_INVALID',
      decidedAt: new Date('2026-11-30T18:59:59.000Z'),
    });
    expect(later.notifyJobs).toEqual(plan.notifyJobs);
  });

  it('only SETTINGS_INVALID raises the alert', () => {
    for (const skipReason of REWARD_SKIP_REASONS.filter((r) => r !== 'SETTINGS_INVALID')) {
      const plan = rewardEffectsOf({ ...facts, skipReason });
      expect(plan.notifyJobs.some((job) => job.kind === 'OWNER_ALERT')).toBe(false);
    }
  });

  it('the same facts plan the same ids (a replay after a crash queues nothing new)', () => {
    expect(rewardEffectsOf(facts)).toEqual(rewardEffectsOf({ ...facts }));
  });
});
