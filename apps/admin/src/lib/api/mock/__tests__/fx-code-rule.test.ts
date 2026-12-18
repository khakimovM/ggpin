// The dev mock's code rule of `POST /admin/fx` follows the server's M-1 rule: a rate more than 10%
// from the pair's newest live row needs the code even when the owner's own newer row is near it.
import { MANUAL_FX_SOURCE } from '@repo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { fxCodeNeeded } from '../fx-view';
import { readJournal } from '../mock-journal';

beforeEach(() => {
  window.sessionStorage.clear();
});

describe('fxCodeNeeded (mock)', () => {
  it('compares with the newest live row, not only with the owner’s newer one', () => {
    const journal = readJournal();
    // The fixtures' newest live TON_USDT is 3.45; the owner then set 3.12 (-9.6%, no code).
    expect(fxCodeNeeded('TON_USDT', '3.12', journal)).toBe(false);
    journal.fxRates.unshift({
      id: 'mkfxm0001',
      pair: 'TON_USDT',
      rate: '3.12',
      source: MANUAL_FX_SOURCE,
      createdAt: new Date().toISOString(),
    });
    // 3.1 is -0.6% from the owner's 3.12 but -10.1% from the live 3.45.
    expect(fxCodeNeeded('TON_USDT', '3.1', journal)).toBe(true);
    expect(fxCodeNeeded('TON_USDT', '3.2', journal)).toBe(false);
  });
});
