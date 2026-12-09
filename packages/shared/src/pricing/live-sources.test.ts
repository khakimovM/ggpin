import { describe, expect, it } from 'vitest';
import {
  LIVE_FX_SOURCES,
  LIVE_SOURCE_PREFIX,
  compareRates,
  derivedFxProblem,
  higherRate,
  isLiveFragmentCostSource,
  isLiveFxSource,
  liveFragmentCostSource,
  rateMovedMoreThan,
  type FxRateCheckRow,
} from './live-sources';
import { derivedFxSource } from './price-sources';
import { parsePriceAlertRef, priceAlertRef } from './price-alerts';

const NOW = new Date('2026-12-08T07:00:00.000Z');
const ton: FxRateCheckRow = {
  id: 'pton',
  pair: 'TON_USDT',
  rate: '3.3',
  source: LIVE_FX_SOURCES.TON_USDT,
  createdAt: NOW,
};
const usdt: FxRateCheckRow = {
  id: 'pusdt',
  pair: 'USDT_UZS',
  rate: '12700',
  source: LIVE_FX_SOURCES.USDT_UZS,
  createdAt: NOW,
};
const derived: FxRateCheckRow = {
  id: 'd',
  pair: 'TON_UZS',
  rate: '41910',
  source: derivedFxSource('pton', 'pusdt'),
  createdAt: NOW,
};

describe('live source labels (D-35 (h))', () => {
  it('every live label starts with the prefix the database trigger keys on', () => {
    for (const label of Object.values(LIVE_FX_SOURCES))
      expect(label.startsWith(LIVE_SOURCE_PREFIX)).toBe(true);
    expect(liveFragmentCostSource(15_000n).startsWith(LIVE_SOURCE_PREFIX)).toBe(true);
  });

  it('a live FX label belongs to its own pair only', () => {
    expect(isLiveFxSource('TON_USDT', LIVE_FX_SOURCES.TON_USDT)).toBe(true);
    expect(isLiveFxSource('USDT_UZS', LIVE_FX_SOURCES.TON_USDT)).toBe(false);
    expect(isLiveFxSource('TON_UZS', 'live:cbu')).toBe(false);
  });

  it('the Fragment cost label carries a positive integer price, nothing else', () => {
    expect(liveFragmentCostSource(12_000_000n)).toBe('live:fragment-usd:12000000');
    expect(() => liveFragmentCostSource(0n)).toThrow(RangeError);
    expect(isLiveFragmentCostSource('live:fragment-usd:15000')).toBe(true);
    for (const bad of [
      'live:fragment-usd:',
      'live:fragment-usd:015',
      'live:fragment-usd:1.5',
      'fragment',
    ]) {
      expect(isLiveFragmentCostSource(bad)).toBe(false);
    }
  });
});

describe('rate comparison', () => {
  it('compares exactly, whatever the trailing zeros', () => {
    expect(compareRates('TON_USDT', '3.20', '3.2')).toBe(0);
    expect(compareRates('TON_USDT', '3.2000001', '3.2')).toBe(1);
    expect(compareRates('TON_USDT', '3.1', '3.2')).toBe(-1);
    expect(higherRate('TON_USDT', '3.2', '3.21')).toBe('3.21');
    expect(higherRate('TON_USDT', '3.20', '3.2')).toBe('3.20');
  });

  it('a move of exactly the limit is allowed, one step more is not', () => {
    expect(rateMovedMoreThan('USDT_UZS', '10000', '11000', 1000)).toBe(false);
    expect(rateMovedMoreThan('USDT_UZS', '10000', '11000.01', 1000)).toBe(true);
    expect(rateMovedMoreThan('USDT_UZS', '10000', '8999.99', 1000)).toBe(true);
  });
});

describe('derivedFxProblem (D-35 (h): recompute from the parents, check their age)', () => {
  it("passes a derived rate equal to its parents' product, and any non-derived rate", () => {
    expect(derivedFxProblem(derived, [ton, usdt], NOW)).toBeNull();
    expect(derivedFxProblem({ ...ton }, [], NOW)).toBeNull();
  });

  it('tolerates the 18th-decimal rounding (1 bp), not more', () => {
    expect(derivedFxProblem({ ...derived, rate: '41910.000001' }, [ton, usdt], NOW)).toBeNull();
    expect(derivedFxProblem({ ...derived, rate: '41915' }, [ton, usdt], NOW)).toBe(
      'derived rate differs from its parents',
    );
  });

  it('refuses a missing, a stale or a later-stamped parent', () => {
    expect(derivedFxProblem(derived, [ton], NOW)).toBe('a parent of the derived rate is missing');
    const old = new Date(NOW.getTime() - 1_800_001);
    expect(derivedFxProblem(derived, [{ ...ton, createdAt: old }, usdt], NOW)).toBe(
      'parent TON_USDT of the derived rate is stale',
    );
    const later = new Date(NOW.getTime() + 60_001);
    expect(derivedFxProblem(derived, [ton, { ...usdt, createdAt: later }], later)).toBe(
      'parent USDT_UZS is stamped after the derived rate',
    );
  });

  it('refuses a malformed derived source and a rate it cannot recompute', () => {
    expect(derivedFxProblem({ ...derived, source: 'derived:only-one' }, [ton, usdt], NOW)).toBe(
      'derived rate names no parents',
    );
    for (const [row, parents] of [
      [{ ...derived, rate: '1e3' }, [ton, usdt]],
      [derived, [{ ...ton, rate: '0' }, usdt]],
      [derived, [ton, { ...usdt, rate: '-12700' }]],
    ] as const) {
      expect(derivedFxProblem(row, parents, NOW)).toBe('derived rate cannot be recomputed');
    }
  });
});

describe('price alert refs', () => {
  it('round-trip scope and cause; one ref per hour', () => {
    const ref = priceAlertRef('TONUSDT', 'DIVERGENCE', NOW.getTime());
    expect(parsePriceAlertRef(ref)).toEqual({ scope: 'TONUSDT', cause: 'DIVERGENCE' });
    expect(
      priceAlertRef(
        'TONUSDT',
        'DIVERGENCE',
        NOW.getTime() + 3_599_999 - (NOW.getTime() % 3_600_000),
      ),
    ).toBe(ref);
    expect(parsePriceAlertRef('TONUSDT_OTHER_1')).toBeNull();
    expect(parsePriceAlertRef(`x${ref}`)).toBeNull();
  });
});
