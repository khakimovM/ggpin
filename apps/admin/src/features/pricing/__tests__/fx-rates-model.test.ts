import type { AdminFxRate } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import {
  ageParts,
  fxAlert,
  rateInBounds,
  rateState,
  signedMoveBps,
  sourceKind,
  typedRate,
  type FxPair,
} from '../fx-rates-model';

const NOW = Date.parse('2026-12-17T09:00:00Z');
const MAX = 1_800_000;
const aged = (pair: FxPair, minutes: number): AdminFxRate => ({
  id: 'mkfx000001',
  pair,
  rate: '1',
  source: 'manual',
  createdAt: new Date(NOW - minutes * 60_000).toISOString(),
});
const rates = (usdt: number, ton: number, derived: number) => ({
  USDT_UZS: aged('USDT_UZS', usdt),
  TON_USDT: aged('TON_USDT', ton),
  TON_UZS: aged('TON_UZS', derived),
});

describe('rate freshness', () => {
  it('two missed syncs are "soon"; the limit itself still sells (inclusive)', () => {
    const at = (minutes: number) => rateState(aged('TON_USDT', minutes), NOW, MAX);
    expect([5, 11, 12, 30, 31].map(at)).toEqual(['fresh', 'fresh', 'soon', 'soon', 'stale']);
    expect(rateState(null, NOW, MAX)).toBe('stale');
  });

  it('no alert while every rate is fresh', () => {
    expect(fxAlert(rates(4, 4, 4), NOW, MAX)).toBeNull();
  });

  it('an old TON rate warns with the minutes left, for Stars and Premium only', () => {
    expect(fxAlert(rates(4, 20, 20), NOW, MAX)).toEqual({
      state: 'soon',
      pairs: ['TON_USDT', 'TON_UZS'],
      affected: 'ton',
      sinceMin: 20,
      leftMin: 10,
    });
  });

  it('a stale rate outranks an ageing one; USDT/UZS stops everything', () => {
    expect(fxAlert(rates(20, 31, 31), NOW, MAX)).toMatchObject({
      state: 'stale',
      pairs: ['TON_USDT', 'TON_UZS'],
      affected: 'ton',
    });
    expect(fxAlert({ ...rates(4, 4, 4), USDT_UZS: null }, NOW, MAX)).toMatchObject({
      state: 'stale',
      pairs: ['USDT_UZS'],
      affected: 'all',
    });
  });

  it('ages read as minutes, hours and days', () => {
    expect([0.5, 45, 180, 2880].map((minutes) => ageParts(minutes * 60_000))).toEqual([
      { unit: 'now', count: 0 },
      { unit: 'minutes', count: 45 },
      { unit: 'hours', count: 3 },
      { unit: 'days', count: 2 },
    ]);
  });
});

describe('the typed rate', () => {
  it('takes a comma and spaces; anything that is not a positive decimal is null', () => {
    expect(typedRate(' 12 650,5 ')).toBe('12650.5');
    expect(typedRate('0.83')).toBe('0.83');
    for (const bad of ['', '0', '1e3', '-3', '1,2,3', '012']) expect(typedRate(bad)).toBeNull();
  });

  it('bounds and the signed move', () => {
    expect(rateInBounds('TON_USDT', '0.83')).toBe(true);
    expect(rateInBounds('USDT_UZS', '126500')).toBe(false);
    expect(signedMoveBps('TON_USDT', '2', '2.3')).toBe(1500);
    expect(signedMoveBps('TON_USDT', '2', '1.7')).toBe(-1500);
    expect(signedMoveBps('TON_USDT', '2', '2')).toBe(0);
  });

  it('names the source class', () => {
    expect(['manual', 'live:cbu', 'derived:a*b', 'sim'].map(sourceKind)).toEqual([
      'manual',
      'live',
      'derived',
      'other',
    ]);
  });
});
