import { describe, expect, it } from 'vitest';
import {
  TON_JUMP_LIMIT_DEFAULT_BPS,
  TON_JUMP_LIMIT_MAX_BPS,
  TON_JUMP_LIMIT_MIN_BPS,
  isTonJumpLimitBps,
  liveFxMaxJumpBps,
  safeTonJumpLimitBps,
} from './fx-jump-limit';

describe('the owner’s TON jump limit', () => {
  it('lies in 500..3000 bps, 2000 without a stored row', () => {
    expect([TON_JUMP_LIMIT_MIN_BPS, TON_JUMP_LIMIT_DEFAULT_BPS, TON_JUMP_LIMIT_MAX_BPS]).toEqual([
      500, 2000, 3000,
    ]);
    for (const ok of [500, 2000, 3000]) expect(isTonJumpLimitBps(ok)).toBe(true);
    for (const bad of [499, 3001, 0, -1, 1000.5, Number.NaN, '2000', null, undefined]) {
      expect(isTonJumpLimitBps(bad)).toBe(false);
    }
  });

  it('falls to the safe side: never above the default, nor above the last value read', () => {
    expect(safeTonJumpLimitBps(null)).toBe(2000);
    expect(safeTonJumpLimitBps(3000)).toBe(2000);
    expect(safeTonJumpLimitBps(800)).toBe(800);
  });

  it('moves TON_USDT and the derived TON_UZS, never USDT_UZS', () => {
    expect(liveFxMaxJumpBps('TON_USDT', 3000)).toBe(3000);
    expect(liveFxMaxJumpBps('TON_UZS', 700)).toBe(700);
    expect(liveFxMaxJumpBps('USDT_UZS', 3000)).toBe(1000);
  });
});
