import { describe, expect, it } from 'vitest';
import { convertPairForCost } from './money';
import {
  COST_MAX_JUMP_BPS,
  amountMovesMoreThan,
  fxRateMovesMoreThan,
  inverseJumpLimitBps,
} from './money-fx';
import { FX_MAX_JUMP_BPS } from './pricing/pricing-constants';

// K1 delta CR item 3: the Fragment cost is the USD price over TON_USDT, so its JUMP limit follows
// from the FX one (ceil(10000² / (10000 − m)) − 10000), never the same 10%.
describe('inverseJumpLimitBps / COST_MAX_JUMP_BPS', () => {
  it('a 10% rate limit gives 1112 bps for the cost; 0 gives 0', () => {
    expect(inverseJumpLimitBps(1000)).toBe(1112);
    expect(COST_MAX_JUMP_BPS).toBe(inverseJumpLimitBps(FX_MAX_JUMP_BPS));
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
    const limit = COST_MAX_JUMP_BPS;
    expect(amountMovesMoreThan(previous, 11_112_000n, limit)).toBe(false);
    expect(amountMovesMoreThan(previous, 11_113_000n, limit)).toBe(true);
    expect(amountMovesMoreThan(previous, 11_112_001n, limit)).toBe(true);
    expect(amountMovesMoreThan(previous, 8_888_000n, limit)).toBe(false);
    expect(amountMovesMoreThan(previous, 8_887_000n, limit)).toBe(true);
  });

  it('a legal 10% TON_USDT move never trips the cost limit; a larger drop does', () => {
    const cost = (rate: string) =>
      convertPairForCost({ amount: 15_300n, pair: 'TON_USDT', from: 'USDT', rate });
    const before = cost('3.2');
    // −10% exactly is legal for FX (a move of the limit is not a jump): +11.11% cost passes.
    expect(fxRateMovesMoreThan('TON_USDT', '3.2', '2.88', FX_MAX_JUMP_BPS)).toBe(false);
    expect(amountMovesMoreThan(before, cost('2.88'), COST_MAX_JUMP_BPS)).toBe(false);
    // +10% for FX: −9.09% cost passes.
    expect(amountMovesMoreThan(before, cost('3.52'), COST_MAX_JUMP_BPS)).toBe(false);
    // −10.3% is an FX jump and a cost jump.
    expect(fxRateMovesMoreThan('TON_USDT', '3.2', '2.87', FX_MAX_JUMP_BPS)).toBe(true);
    expect(amountMovesMoreThan(before, cost('2.87'), COST_MAX_JUMP_BPS)).toBe(true);
  });
});
