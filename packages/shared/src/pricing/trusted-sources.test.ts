import { describe, expect, it } from 'vitest';
import { derivedFxSource } from './price-sources';
import { isPlainPositiveRate } from './rate-shape';
import { costSnapshotTrusted, fxRateTrusted } from './trusted-sources';

// SA L1 (K1/K2 audit): the allowlist of price-source classes the api accepts in production.
const ton = { id: 'pt', pair: 'TON_USDT', source: 'live:tonapi+binance' };
const usdt = { id: 'pu', pair: 'USDT_UZS', source: 'live:cbu' };
const derived = { id: 'd', pair: 'TON_UZS', source: derivedFxSource('pt', 'pu') };

describe('fxRateTrusted', () => {
  it("trusts the owner rate and the pair's own live label only", () => {
    expect(fxRateTrusted({ ...usdt, source: 'manual' }, [])).toBe(true);
    expect(fxRateTrusted(usdt, [])).toBe(true);
    expect(fxRateTrusted(ton, [])).toBe(true);
    // SA L-b: the owner types USDT_UZS and TON_USDT only.
    expect(fxRateTrusted({ ...derived, source: 'manual' }, [])).toBe(false);
    for (const source of ['fixture', 'cbu', 'live:other', 'live:tonapi+binance', 'simulator']) {
      expect(fxRateTrusted({ ...usdt, source }, [])).toBe(false);
    }
  });

  it('trusts a derived TON_UZS only of two trusted parents, in order', () => {
    expect(fxRateTrusted(derived, [ton, usdt])).toBe(true);
    expect(
      fxRateTrusted(derived, [
        { ...ton, source: 'manual' },
        { ...usdt, source: 'manual' },
      ]),
    ).toBe(true);
    expect(fxRateTrusted(derived, [{ ...ton, source: 'binance' }, usdt])).toBe(false);
    expect(fxRateTrusted(derived, [ton])).toBe(false);
    expect(fxRateTrusted({ ...derived, source: 'derived:pu*pt' }, [ton, usdt])).toBe(false);
    expect(fxRateTrusted({ ...derived, source: 'derived:garbage' }, [ton, usdt])).toBe(false);
    expect(fxRateTrusted({ ...derived, pair: 'USDT_UZS' }, [ton, usdt])).toBe(false);
  });
});

describe('costSnapshotTrusted', () => {
  it('a FRAGMENT cost needs a live Fragment label; an adapter not in the allowlist is refused', () => {
    expect(costSnapshotTrusted({ adapter: 'FRAGMENT', source: 'live:fragment-usd:15000' })).toBe(
      true,
    );
    expect(costSnapshotTrusted({ adapter: 'FRAGMENT', source: 'fixture' })).toBe(false);
    for (const adapter of ['RESELLER_STARS', 'SIM_GAMES', 'MOOGOLD', 'fragment', 'constructor']) {
      for (const source of ['fixture', 'live:fragment-usd:15000']) {
        expect(costSnapshotTrusted({ adapter, source })).toBe(false);
      }
    }
  });
});

it('a BUYPIN cost needs exactly its live label (D-108)', () => {
  expect(costSnapshotTrusted({ adapter: 'BUYPIN', source: 'live:buypin' })).toBe(true);
  for (const source of ['buypin', 'live:buypin:1', 'live:fragment-usd:15000', 'simulator']) {
    expect(costSnapshotTrusted({ adapter: 'BUYPIN', source })).toBe(false);
  }
  expect(costSnapshotTrusted({ adapter: 'FRAGMENT', source: 'live:buypin' })).toBe(false);
});

describe('isPlainPositiveRate', () => {
  it('is the FxRate shape, zero excluded', () => {
    expect(isPlainPositiveRate('12650.5')).toBe(true);
    for (const bad of ['0', '0.00', '012', '1e3', '-1', '1.', '1234567890123']) {
      expect(isPlainPositiveRate(bad)).toBe(false);
    }
  });
});
