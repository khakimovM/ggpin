import { describe, expect, it } from 'vitest';
import { convertPairForCost } from './money';
import {
  amountMovesMoreThan,
  costMaxJumpBps,
  fxRateMovesMoreThan,
  inverseJumpLimitBps,
  scaleFxRateBps,
} from './money-fx';
import { LIVE_FX_MAX_JUMP_BPS } from './pricing/pricing-constants';

// K1 delta CR item 3: the Fragment cost is the USD price over TON_USDT, so its JUMP limit follows
// from the FX one (ceil(10000² / (10000 − m)) − 10000), never the same number.
const TON_LIMIT = LIVE_FX_MAX_JUMP_BPS.TON_USDT;
const COST_LIMIT = costMaxJumpBps(TON_LIMIT);

describe('inverseJumpLimitBps / costMaxJumpBps', () => {
  it('a 10% rate limit gives 1112 bps for the cost, the live 20% gives 2500 + 1; 0 gives 0', () => {
    expect(inverseJumpLimitBps(1000)).toBe(1112);
    expect(COST_LIMIT).toBe(inverseJumpLimitBps(TON_LIMIT) + 1);
    expect(COST_LIMIT).toBe(2501);
    // The owner's setting moves it: 30% down is +42.86% of cost, 5% down +5.27%.
    expect(costMaxJumpBps(3000)).toBe(4287);
    expect(costMaxJumpBps(500)).toBe(528);
    expect(inverseJumpLimitBps(0)).toBe(0);
    expect(inverseJumpLimitBps(5000)).toBe(10_000); // exact: no rounding up
  });

  it('refuses a limit that is not an integer in [0, 10000)', () => {
    for (const bad of [-1, 10_000, 1.5, Number.NaN]) {
      expect(() => inverseJumpLimitBps(bad)).toThrow();
    }
  });

  it('exactly at the limit passes; one bps more is a jump (both directions)', () => {
    const previous = 10_000_000n;
    const limit = COST_LIMIT;
    expect(amountMovesMoreThan(previous, 12_501_000n, limit)).toBe(false);
    expect(amountMovesMoreThan(previous, 12_502_000n, limit)).toBe(true);
    expect(amountMovesMoreThan(previous, 12_501_001n, limit)).toBe(true);
    expect(amountMovesMoreThan(previous, 7_499_000n, limit)).toBe(false);
    expect(amountMovesMoreThan(previous, 7_498_000n, limit)).toBe(true);
  });

  it('a legal 20% TON_USDT move never trips the cost limit; a larger drop does', () => {
    const cost = (rate: string) =>
      convertPairForCost({ amount: 15_300n, pair: 'TON_USDT', from: 'USDT', rate });
    const before = cost('3.2');
    // −20% exactly is legal for FX (a move of the limit is not a jump): +25% cost passes.
    expect(fxRateMovesMoreThan('TON_USDT', '3.2', '2.56', TON_LIMIT)).toBe(false);
    expect(amountMovesMoreThan(before, cost('2.56'), COST_LIMIT)).toBe(false);
    // +20% for FX: −16.7% cost passes.
    expect(amountMovesMoreThan(before, cost('3.84'), COST_LIMIT)).toBe(false);
    // −20.3% is an FX jump and a cost jump.
    expect(fxRateMovesMoreThan('TON_USDT', '3.2', '2.55', TON_LIMIT)).toBe(true);
    expect(amountMovesMoreThan(before, cost('2.55'), COST_LIMIT)).toBe(true);
  });
});

describe('scaleFxRateBps', () => {
  it('scales a decimal rate exactly and rounds in the asked direction', () => {
    expect(scaleFxRateBps('3.5', 8000, 6, 'up')).toBe('2.8');
    expect(scaleFxRateBps('12650', 10_300, 6, 'down')).toBe('13029.5');
    expect(scaleFxRateBps('0.0000015', 10_000, 6, 'up')).toBe('0.000002');
    expect(scaleFxRateBps('0.0000015', 10_000, 6, 'down')).toBe('0.000001');
  });
});
