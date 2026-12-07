import { Logger } from '@nestjs/common';
import { NOTIFY_JOB_NAME, type DeliveryRewardFacts } from '@repo/shared';
import type { Queue } from 'bullmq';
import type { CoinsCache } from '../../../wallet/coins-cache';
import type { WalletCache } from '../../../wallet/wallet-cache';
import { OrderRewardEffects } from '../order-reward-effects';
import type { OrderRewardRepository } from '../order-reward.repository';

// Phase 10 S3: the after-commit effects of an owner's resolution to DELIVERED. Synthetic ids only.

const FACTS: DeliveryRewardFacts = {
  orderId: 'cmorder1abc',
  buyerId: 'cmbuyer1abc',
  referrerId: 'cminviter1abc',
  referralTiyin: 50_000n,
  cashbackCoins: 2n,
  skipReason: null,
  decidedAt: new Date('2026-11-29T10:00:00Z'),
};

function harness(
  facts: DeliveryRewardFacts | null,
  failAdd = false,
  failCache: readonly ('wallet' | 'coins')[] = [],
) {
  const steps: string[] = [];
  const repo = { factsOf: jest.fn(() => Promise.resolve(facts)) };
  const cache = (what: 'wallet' | 'coins') => ({
    invalidate: (id: string) => {
      steps.push(`${what}:${id}`);
      return failCache.includes(what) ? Promise.reject(new Error('redis down')) : Promise.resolve();
    },
  });
  const wallets = cache('wallet');
  const coins = cache('coins');
  const queue = {
    add: (name: string, _data: unknown, opts: { jobId: string }) => {
      steps.push(`${name}:${opts.jobId}`);
      return failAdd ? Promise.reject(new Error('redis down')) : Promise.resolve();
    },
  };
  const effects = new OrderRewardEffects(
    repo as unknown as OrderRewardRepository,
    wallets as unknown as WalletCache,
    coins as unknown as CoinsCache,
    queue as unknown as Queue,
  );
  return { effects, steps, repo };
}

describe('OrderRewardEffects', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('a granted bonus and cashback: inviter wallet, buyer coins, then the notice', async () => {
    const h = harness(FACTS);
    await h.effects.afterDelivered(FACTS.orderId);
    expect(h.repo.factsOf).toHaveBeenCalledWith(FACTS.orderId);
    expect(h.steps).toEqual([
      'wallet:cminviter1abc',
      'coins:cmbuyer1abc',
      `${NOTIFY_JOB_NAME}:referral-cmorder1abc`,
    ]);
  });

  it('invalid settings: only the owner alert of that Tashkent day', async () => {
    const h = harness({
      ...FACTS,
      referrerId: null,
      referralTiyin: 0n,
      cashbackCoins: 0n,
      skipReason: 'SETTINGS_INVALID',
    });
    await h.effects.afterDelivered(FACTS.orderId);
    expect(h.steps).toEqual([`${NOTIFY_JOB_NAME}:alert-rewardsSettingsInvalid-20261129`]);
  });

  it('no decision row: nothing at all', async () => {
    const h = harness(null);
    await h.effects.afterDelivered(FACTS.orderId);
    expect(h.steps).toEqual([]);
  });

  it('a notice whose id fails the schema is skipped and logged with ids only (CR #10)', async () => {
    const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const bad = { ...FACTS, orderId: 'not a valid/id' };
    const h = harness(bad);
    await expect(h.effects.afterDelivered(bad.orderId)).resolves.toBeUndefined();
    // The caches still go; nothing invalid is queued.
    expect(h.steps).toEqual(['wallet:cminviter1abc', 'coins:cmbuyer1abc']);
    const logged = errors.mock.calls.map((call) => String(call[0]));
    expect(logged).toEqual([
      'order not a valid/id: reward notice REFERRAL_BONUS has an invalid id, not queued',
    ]);
    expect(logged.join(' ')).not.toMatch(/50000|cminviter1abc/);
  });

  it.each([
    ['the wallet cache', ['wallet'] as const],
    ['the coin cache', ['coins'] as const],
    ['both caches', ['wallet', 'coins'] as const],
  ])('%s failing still runs the rest and queues the notice (CR N1)', async (_, fail) => {
    const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const h = harness(FACTS, false, fail);
    await expect(h.effects.afterDelivered(FACTS.orderId)).resolves.toBeUndefined();
    expect(h.steps).toEqual([
      'wallet:cminviter1abc',
      'coins:cmbuyer1abc',
      `${NOTIFY_JOB_NAME}:referral-cmorder1abc`,
    ]);
    const logged = errors.mock.calls.map((call) => String(call[0]));
    expect(logged).toEqual(
      fail.map((what) => `order cmorder1abc: ${what} cache not invalidated: Error: redis down`),
    );
    // Ids only: no amount and no user id of the inviter or the buyer.
    expect(logged.join(' ')).not.toMatch(/50000|cminviter1abc|cmbuyer1abc/);
  });

  it('a failed add never throws (the worker reward step replays it)', async () => {
    const h = harness(FACTS, true);
    await expect(h.effects.afterDelivered(FACTS.orderId)).resolves.toBeUndefined();
    expect(h.steps).toHaveLength(3);
  });
});
