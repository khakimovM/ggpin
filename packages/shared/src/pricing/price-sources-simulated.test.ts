import { describe, expect, it } from 'vitest';
import {
  costSnapshotSimulated,
  derivedFxParentIds,
  derivedFxSource,
  fxRateSimulated,
  type FxRateSourceRow,
} from './price-sources';

// D-87 review CR M2: the simulated-data rule shared by the api's price book and the worker's
// fixed-price watch. Synthetic ids only.
const tonUsdt: FxRateSourceRow = { id: 'fxtonusdt1', pair: 'TON_USDT', source: 'binance' };
const usdtUzs: FxRateSourceRow = { id: 'fxusdtuzs1', pair: 'USDT_UZS', source: 'cbu' };
const derived = (a: string, b: string, pair = 'TON_UZS'): FxRateSourceRow => ({
  id: 'fxtonuzs1',
  pair,
  source: derivedFxSource(a, b),
});

describe('fxRateSimulated', () => {
  it('a real rate and a derived rate of two real, distinct, right-pair parents are real', () => {
    expect(fxRateSimulated(usdtUzs, [])).toBe(false);
    const fx = derived(tonUsdt.id, usdtUzs.id);
    expect(derivedFxParentIds(fx)).toEqual([tonUsdt.id, usdtUzs.id]);
    expect(fxRateSimulated(fx, [tonUsdt, usdtUzs])).toBe(false);
  });

  it('a simulator rate, or a derived one with a simulator or derived parent, is simulated', () => {
    expect(fxRateSimulated({ ...usdtUzs, source: 'simulator' }, [])).toBe(true);
    const fx = derived(tonUsdt.id, usdtUzs.id);
    expect(fxRateSimulated(fx, [{ ...tonUsdt, source: 'simulator' }, usdtUzs])).toBe(true);
    expect(fxRateSimulated(fx, [tonUsdt, { ...usdtUzs, source: 'derived:a*b' }])).toBe(true);
  });

  it('fails closed on a derived source it cannot prove well-formed', () => {
    expect(fxRateSimulated(derived(tonUsdt.id, usdtUzs.id), [tonUsdt])).toBe(true);
    expect(fxRateSimulated(derived(tonUsdt.id, tonUsdt.id), [tonUsdt])).toBe(true);
    expect(fxRateSimulated(derived(usdtUzs.id, tonUsdt.id), [tonUsdt, usdtUzs])).toBe(true);
    expect(fxRateSimulated(derived(tonUsdt.id, usdtUzs.id, 'USDT_UZS'), [])).toBe(true);
    expect(fxRateSimulated({ ...usdtUzs, pair: 'TON_UZS', source: 'derived:bad' }, [])).toBe(true);
  });

  it('asks for parents only for a well-formed derived TON_UZS row', () => {
    expect(derivedFxParentIds(usdtUzs)).toEqual([]);
    expect(derivedFxParentIds(derived(tonUsdt.id, tonUsdt.id))).toEqual([]);
    expect(derivedFxParentIds(derived(tonUsdt.id, usdtUzs.id, 'USDT_UZS'))).toEqual([]);
  });
});

describe('costSnapshotSimulated', () => {
  it('only the simulator label', () => {
    expect(costSnapshotSimulated({ source: 'simulator' })).toBe(true);
    expect(costSnapshotSimulated({ source: 'fragment' })).toBe(false);
  });
});
