import { FX_MAX_AGE_MS, MANUAL_FX_MIN_INTERVAL_MS, MANUAL_FX_SOURCE } from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import { jumpFlag, planFx } from '../fx-admin.plan';
import type { FxAdminRepository, FxRow } from '../fx-admin.repository';

// planFx without a database (phase 5 S10 fix round, item 4): the per-pair interval, the cumulative
// 24 h rule against the window's extremes, and the age of the other pair's rate for TON_UZS.

const NOW = new Date('2026-11-15T10:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const MIN = 60_000;

const row = (id: string, pair: string, rate: string, createdAt: Date, source = MANUAL_FX_SOURCE) =>
  ({ id, pair, rate, source, createdAt }) satisfies FxRow;

function repoWith(options: {
  recent?: boolean;
  extremes?: FxRow[];
  other?: FxRow | null;
  derived?: FxRow[];
  /** The newest trusted row of TON_USDT, the pair being set (owner's or live). */
  current?: FxRow;
  /** The newest LIVE row of TON_USDT. */
  live?: FxRow;
  /** The newest TON_UZS with both parents live, and with any trusted parents. */
  derivedLive?: FxRow;
  derivedTrusted?: FxRow;
}) {
  const repo = {
    manualSetAfter: jest.fn().mockResolvedValue(options.recent ?? false),
    manualExtremes: jest.fn().mockResolvedValue(options.extremes ?? []),
    manualDerivedExtremes: jest.fn().mockResolvedValue(options.derived ?? []),
    latest: jest.fn().mockResolvedValue(null),
    latestDerived: jest.fn((_db: Db, _notAfter: Date, liveOnly: boolean) =>
      Promise.resolve((liveOnly ? options.derivedLive : options.derivedTrusted) ?? null),
    ),
    latestLive: jest.fn((_db: Db, pair: string) =>
      Promise.resolve(pair === 'TON_USDT' ? (options.live ?? null) : null),
    ),
    // The fake keeps only trusted rows, like the query (manual or the pair's live label).
    latestTrusted: jest.fn((_db: Db, pair: string) => {
      const other = (pair === 'USDT_UZS' ? options.other : options.current) ?? null;
      const trusted =
        other !== null && ['manual', 'live:cbu', 'live:tonapi'].includes(other.source);
      return Promise.resolve(trusted ? other : null);
    }),
  };
  return { repo, asRepo: repo as unknown as FxAdminRepository };
}

const db = {} as Db;

describe('planFx', () => {
  it('refuses a second manual rate of the pair within the interval (audit L-1), before reading history', async () => {
    const { repo, asRepo } = repoWith({ recent: true });
    await expect(
      planFx(asRepo, db, { pair: 'USDT_UZS', rate: '12800', now: NOW }),
    ).rejects.toMatchObject({ details: { field: 'rate', reason: 'TOO_SOON' } });
    expect(repo.manualSetAfter).toHaveBeenCalledWith(
      db,
      'USDT_UZS',
      ago(MANUAL_FX_MIN_INTERVAL_MS),
    );
    expect(repo.manualExtremes).not.toHaveBeenCalled();
  });

  it('cumulative 24 h rule: 12800 -> 13900 -> 14100 is 1.4% from the last but 10.16% from the first', async () => {
    // The repository hands over the window's highest and lowest rate (highest first).
    const first = row('fx-first', 'USDT_UZS', '12800', ago(20 * MIN));
    const last = row('fx-last', 'USDT_UZS', '13900', ago(10 * MIN));
    const { asRepo } = repoWith({ extremes: [last, first] });
    const plan = await planFx(asRepo, db, { pair: 'USDT_UZS', rate: '14100', now: NOW });
    expect(plan.flags).toBe('USDT_UZS: 1016 bps from fx-first');
    expect(jumpFlag('USDT_UZS', '14100', [last])).toBeNull();
  });

  describe('M-1: far from the live rate', () => {
    const manual = row('fx-m', 'TON_USDT', '3.5', ago(60 * MIN));
    const live = (rate: string, age = MIN) =>
      row('fx-l', 'TON_USDT', rate, ago(age), 'live:tonapi');
    const flagsAt = async (rate: string, options: Parameters<typeof repoWith>[0]) =>
      (await planFx(repoWith(options).asRepo, db, { pair: 'TON_USDT', rate, now: NOW })).flags;
    const FAR = 'TON_USDT: far from the current rate';

    it('manual 3.5, live 4.2: 3.15 is 10% from the owner’s rate but 25% below the market', async () => {
      const at = (rate: string) => flagsAt(rate, { extremes: [manual], live: live('4.2') });
      expect(await at('3.15')).toBe(FAR);
      // The same flag while the live rate moves: a code sent before still fits.
      expect(await flagsAt('3.15', { extremes: [manual], live: live('4.25') })).toBe(FAR);
      expect(await at('3.78')).toBe(''); // exactly 10% below, 8% above the owner's
      expect(await at('3.779')).toBe(FAR);
    });

    it('a chain of owner steps cannot walk away from the market (delta review, 2026-12-18)', async () => {
      // Owner 3.5, live 4.2: 3.82 is +9.1% / -9.0%, no code.
      expect(
        await flagsAt('3.82', { extremes: [manual], current: live('4.2'), live: live('4.2') }),
      ).toBe('');
      // Then 3.44: -9.9% from 3.82, -1.7% from 3.5, but -18.1% from the live 4.2. The owner's
      // 3.82 is now the newest trusted row; it must not stand in for the market.
      const step = row('fx-m2', 'TON_USDT', '3.82', ago(2 * MIN));
      expect(
        await flagsAt('3.44', { extremes: [step, manual], current: step, live: live('4.2') }),
      ).toBe(FAR);
    });

    it('an honest owner near the market needs no extra code', async () => {
      const options = { extremes: [manual], current: manual, live: live('3.52') };
      expect(await flagsAt('3.5', options)).toBe('');
      expect(await flagsAt('3.6', options)).toBe('');
    });

    it('a stale live rate still counts; with no live row at all the newest trusted row is used', async () => {
      const days = live('4.2', 72 * 60 * MIN);
      expect(await flagsAt('3.15', { extremes: [manual], current: manual, live: days })).toBe(FAR);
      expect(await flagsAt('5', { extremes: [manual], current: manual })).toBe(
        `TON_USDT: 4286 bps from fx-m; ${FAR}`,
      );
      expect(await flagsAt('3.6', { extremes: [manual], current: manual })).toBe('');
      const old = { ...manual, createdAt: ago(25 * 60 * MIN) };
      expect(await flagsAt('5', { current: old })).toBe(`TON_USDT: no manual rate in 24 h; ${FAR}`);
      expect(await flagsAt('5', {})).toBe('TON_USDT: no manual rate in 24 h');
    });

    it('the derived TON_UZS is compared with the newest all-live derived row', async () => {
      const usdt = row('fx-u', 'USDT_UZS', '12800', ago(MIN), 'live:cbu');
      const reference = row('fx-d', 'TON_UZS', '44800', ago(60 * MIN)); // 3.5 x 12800
      const derived = (rate: string, source = 'derived:x*y') =>
        row('fx-d2', 'TON_UZS', rate, ago(MIN), source);
      const at = (options: Parameters<typeof repoWith>[0]) =>
        flagsAt('3.5', { extremes: [manual], other: usdt, derived: [reference], ...options });
      const DFAR = 'TON_UZS: far from the current rate';
      expect(await at({ derivedLive: derived('50000') })).toBe(DFAR);
      expect(await at({ derivedLive: derived('44800') })).toBe('');
      // An owner-parent row near the new rate does not hide the live one.
      expect(await at({ derivedLive: derived('50000'), derivedTrusted: derived('46000') })).toBe(
        DFAR,
      );
      // No all-live derived row: the newest trusted one is the reference.
      expect(await at({ derivedTrusted: derived('50000') })).toBe(DFAR);
      expect(await at({ derivedTrusted: derived('44800') })).toBe('');
    });
  });

  it('TON_UZS is derived only from a trusted USDT_UZS rate at most FX_MAX_AGE_MS old', async () => {
    const stale = repoWith({
      other: row('fx-u', 'USDT_UZS', '12800', ago(FX_MAX_AGE_MS + MIN)),
    });
    const skipped = await planFx(stale.asRepo, db, { pair: 'TON_USDT', rate: '3.1', now: NOW });
    expect(skipped.derived).toBeNull();
    expect(skipped.derivedSkip).toBe('the newest USDT_UZS rate is stale');
    expect(stale.repo.manualDerivedExtremes).not.toHaveBeenCalled();

    const fresh = repoWith({ other: row('fx-u', 'USDT_UZS', '12800', ago(FX_MAX_AGE_MS)) });
    const derived = await planFx(fresh.asRepo, db, { pair: 'TON_USDT', rate: '3.1', now: NOW });
    expect(derived.derived?.rate).toBe('39680');
    expect(derived.derivedSkip).toBeNull();

    const simulated = repoWith({
      other: row('fx-s', 'USDT_UZS', '12800', ago(MIN), 'simulator'),
    });
    const notManual = await planFx(simulated.asRepo, db, {
      pair: 'TON_USDT',
      rate: '3.1',
      now: NOW,
    });
    expect(notManual.derivedSkip).toBe('no manual or live USDT_UZS rate');

    // Decision 1c: the other pair's live row derives too (fx:set of one pair).
    const live = repoWith({ other: row('fx-l', 'USDT_UZS', '12800', ago(MIN), 'live:cbu') });
    const fromLive = await planFx(live.asRepo, db, { pair: 'TON_USDT', rate: '3.1', now: NOW });
    expect(fromLive.derived).toMatchObject({ rate: '39680', other: { id: 'fx-l' } });
  });
});
