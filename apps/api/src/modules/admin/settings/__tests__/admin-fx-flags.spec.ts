import { fxBindingFlags, jumpLimitBindingFlag, parseFxFlag } from '../admin-fx-flags';

describe('the FX writes’ binding flags', () => {
  it('the same jump stays the same flag when only its size moved (a live rate of the other pair)', () => {
    const at = (bps: number) =>
      fxBindingFlags(`TON_USDT: 1500 bps from r1; TON_UZS: ${String(bps)} bps from d1`);
    expect(at(1420)).toEqual(['TON_USDT: jump from r1', 'TON_UZS: jump from d1']);
    expect(at(1433)).toEqual(at(1420));
  });

  it('another row to jump from, a new flag or a first rate is another binding', () => {
    expect(fxBindingFlags('')).toEqual([]);
    expect(fxBindingFlags('TON_USDT: 1500 bps from r2')).not.toEqual(
      fxBindingFlags('TON_USDT: 1500 bps from r1'),
    );
    const first = 'TON_USDT: no manual rate in 24 h';
    expect(fxBindingFlags(first)).toEqual([first]);
    const far = 'TON_USDT: far from the current rate';
    expect(fxBindingFlags(`${first}; ${far}`)).toEqual([first, far]);
  });

  it('a flag is read back as data; any other text is not an FX flag', () => {
    expect(parseFxFlag('TON_USDT: jump from r1')).toEqual({ kind: 'JUMP', pair: 'TON_USDT' });
    const first = { kind: 'FIRST', pair: 'USDT_UZS' };
    expect(parseFxFlag('USDT_UZS: no manual rate in 24 h')).toEqual(first);
    const far = { kind: 'FAR', pair: 'TON_UZS' };
    expect(parseFxFlag('TON_UZS: far from the current rate')).toEqual(far);
    expect(parseFxFlag(jumpLimitBindingFlag(2000))).toEqual({ kind: 'LIMIT', fromBps: 2000 });
    for (const other of ['', 'override: blocked', 'jump limit from x', 'TON_USDT: jump from']) {
      expect(parseFxFlag(other)).toBeNull();
    }
  });
});
