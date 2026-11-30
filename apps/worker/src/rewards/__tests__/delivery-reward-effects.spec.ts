import { Logger } from '@nestjs/common';
import {
  AUDIT_EFFECTS_MIN_AGE_MS,
  AUDIT_EFFECTS_WINDOW_MS,
  NOTIFY_JOB_NAME,
  RECONCILE_BATCH_LIMIT,
} from '@repo/shared';
import type { WalletCacheInvalidator } from '../../bank-feed/wallet-cache-invalidator';
import { RewardEffectsStep } from '../../reconcile/orders/reward-effects.step';
import type { NoticeQueue } from '../../ton/ton-notifier';
import type { CoinsCacheInvalidator } from '../coins-cache-invalidator';
import { DeliveryRewardEffects } from '../delivery-reward-effects';
import type { RewardEffectsRepository, RewardEffectsRow } from '../reward-effects.repository';

// Phase 10 S3: the delivery-reward effects in the worker (notifier hook + reconciler step).
// Synthetic ids only.

const NOW = Date.parse('2026-11-29T12:00:00Z');

function row(over: Partial<RewardEffectsRow> = {}): RewardEffectsRow {
  return {
    id: 'cmreward1abc',
    createdAt: new Date(NOW - 600_000),
    orderId: 'cmorder1abc',
    buyerId: 'cmbuyer1abc',
    referrerId: 'cminviter1abc',
    referralTiyin: 50_000n,
    cashbackCoins: 2n,
    skipReason: null,
    decidedAt: new Date(NOW - 600_000),
    ...over,
  };
}

function build(
  options: { facts?: RewardEffectsRow | null; page?: RewardEffectsRow[]; failAdd?: boolean } = {},
) {
  const steps: string[] = [];
  const jobs = new Set<string>();
  const repository = {
    factsOf: jest.fn(() => Promise.resolve(options.facts === undefined ? row() : options.facts)),
    page: jest.fn((..._args: unknown[]) => Promise.resolve(options.page ?? [])),
  };
  const wallets = {
    invalidate: (id: string) => {
      steps.push(`wallet:${id}`);
      return Promise.resolve();
    },
  };
  const coins = {
    invalidate: (id: string) => {
      steps.push(`coins:${id}`);
      return Promise.resolve();
    },
  };
  const queue: NoticeQueue = {
    add: (name, _data, opts) => {
      steps.push(`${name}:${opts.jobId}`);
      if (options.failAdd === true) return Promise.reject(new Error('redis down'));
      jobs.add(opts.jobId);
      return Promise.resolve();
    },
  };
  const repo = repository as unknown as RewardEffectsRepository;
  const effects = new DeliveryRewardEffects(
    repo,
    wallets as unknown as WalletCacheInvalidator,
    coins as unknown as CoinsCacheInvalidator,
    queue,
  );
  return { effects, step: new RewardEffectsStep(repo, effects), steps, jobs, repository };
}

describe('DeliveryRewardEffects', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a granted decision: inviter wallet, buyer coins, then referral-<orderId>', async () => {
    const h = build();
    await h.effects.afterDelivered('cmorder1abc');
    expect(h.steps).toEqual([
      'wallet:cminviter1abc',
      'coins:cmbuyer1abc',
      `${NOTIFY_JOB_NAME}:referral-cmorder1abc`,
    ]);
  });

  it('a skipped bonus (cap): only the buyer coins, no notice', async () => {
    const h = build({ facts: row({ referralTiyin: 0n, skipReason: 'DAILY_CAP' }) });
    await h.effects.afterDelivered('cmorder1abc');
    expect(h.steps).toEqual(['coins:cmbuyer1abc']);
  });

  it('invalid settings: the one owner alert of the Tashkent day', async () => {
    const h = build({
      facts: row({
        referrerId: null,
        referralTiyin: 0n,
        cashbackCoins: 0n,
        skipReason: 'SETTINGS_INVALID',
        decidedAt: new Date('2026-11-29T20:30:00Z'),
      }),
    });
    await h.effects.afterDelivered('cmorder1abc');
    expect(h.steps).toEqual([`${NOTIFY_JOB_NAME}:alert-rewardsSettingsInvalid-20261130`]);
  });

  it('no decision (delivered before S3): nothing', async () => {
    const h = build({ facts: null });
    await h.effects.afterDelivered('cmorder1abc');
    expect(h.steps).toEqual([]);
  });

  it('never throws: a failed read or add is logged and reported false', async () => {
    const h = build({ failAdd: true });
    h.repository.factsOf.mockRejectedValueOnce(new Error('db down'));
    await expect(h.effects.afterDelivered('cmorder1abc')).resolves.toBeUndefined();
    await expect(h.effects.run(row())).resolves.toEqual([false]);
  });
});

describe('RewardEffectsStep', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads [now - 24 h, now - 2 min] on the tick clock, at most one batch', async () => {
    const h = build();
    await h.step.run({ nowMs: NOW });
    expect(h.repository.page).toHaveBeenCalledWith(
      new Date(NOW - AUDIT_EFFECTS_WINDOW_MS),
      new Date(NOW - AUDIT_EFFECTS_MIN_AGE_MS),
      null,
      RECONCILE_BATCH_LIMIT,
    );
  });

  it('replays the very ids of the delivery path (a repeat is one job)', async () => {
    const h = build({
      page: [
        row(),
        row({
          id: 'cmreward2abc',
          orderId: 'cmorder2abc',
          referralTiyin: 0n,
          cashbackCoins: 0n,
          skipReason: 'NO_REFERRER',
          referrerId: null,
        }),
      ],
    });
    await h.effects.afterDelivered('cmorder1abc');
    const report = await h.step.run({ nowMs: NOW });
    expect([...h.jobs]).toEqual(['referral-cmorder1abc']);
    expect(report.counts).toEqual({ nothing: 1, replayed: 1 });
  });

  it('a lost add is counted for the next lap', async () => {
    const h = build({ page: [row()], failAdd: true });
    const report = await h.step.run({ nowMs: NOW });
    expect(report.counts).toEqual({ notQueued: 1, replayed: 1 });
  });

  it('a full page keeps the cursor, a short one resets it', async () => {
    const full = Array.from({ length: RECONCILE_BATCH_LIMIT }, (_, i) =>
      row({
        id: `cmreward${String(i)}x`,
        referralTiyin: 0n,
        cashbackCoins: 0n,
        skipReason: 'RATE_ZERO',
      }),
    );
    const h = build({ page: full });
    await h.step.run({ nowMs: NOW });
    h.repository.page.mockResolvedValueOnce([]);
    await h.step.run({ nowMs: NOW });
    const last = full[full.length - 1];
    expect(h.repository.page.mock.calls[1]?.[2]).toBe(last);
    await h.step.run({ nowMs: NOW });
    expect(h.repository.page.mock.calls[2]?.[2]).toBeNull();
  });
});
