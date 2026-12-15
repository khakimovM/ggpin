import { resolveSkuPrice, type CostCurrency } from '@repo/shared';
import { fixedPriceVerdict } from '../fixed-price-verdict';
import type { FixedPriceFx } from '../fixed-price-watch.repository';
import { FLOOR_TIYIN, TON_RATE, fixedSku, snapshot, snapshotsOf } from './fixed-price-fakes';

const TON_ONLY: ReadonlyMap<CostCurrency, FixedPriceFx | null> = new Map([
  ['TON', TON_RATE],
  ['USDT', null],
]);

describe('fixedPriceVerdict (D-87 (3))', () => {
  it('the floor of the fixture is the money module’s (cost + rewards + TON fee + margin)', () => {
    const resolved = resolveSkuPrice({
      costMinor: 1_000_000_000n,
      costCurrency: 'TON',
      rate: TON_RATE.rate,
      markupBps: 1_000,
      minMarginTiyin: 75_000n,
      fixedPriceTiyin: 4_000_000n,
      packQuantity: 3,
      quantity: 3,
    });
    expect(resolved.floorTiyin).toBe(FLOOR_TIYIN);
  });

  it.each([
    [FLOOR_TIYIN - 100n, 'below'],
    [FLOOR_TIYIN, 'ok'],
    [FLOOR_TIYIN + 100n, 'ok'],
  ] as const)('fixed price %s tiyin: %s (exactly at the floor is sold)', (price, verdict) => {
    const sku = fixedSku({ fixedPriceTiyin: price });
    expect(fixedPriceVerdict(sku, snapshotsOf(snapshot()), TON_ONLY)).toBe(verdict);
  });

  it('a custom-quantity pack is priced from the product-level row, scaled to the pack', () => {
    const stars = fixedSku({
      id: 'skustars50',
      productId: 'prodstars1',
      allowCustomQty: true,
      quantity: 50,
      // 50 Stars at 0.02 TON each = 1 TON: the same floor as the fixture.
      fixedPriceTiyin: FLOOR_TIYIN - 100n,
    });
    const productRow = snapshot({
      productId: 'prodstars1',
      skuId: null,
      basisQuantity: 1,
      costMinor: 20_000_000n,
    });
    expect(fixedPriceVerdict(stars, snapshotsOf(productRow), TON_ONLY)).toBe('below');
    const priced = { ...stars, fixedPriceTiyin: FLOOR_TIYIN };
    expect(fixedPriceVerdict(priced, snapshotsOf(productRow), TON_ONLY)).toBe('ok');
  });

  it('a fixed-pack product never takes a product-level row', () => {
    const productRow = snapshot({ skuId: null, basisQuantity: 1 });
    expect(fixedPriceVerdict(fixedSku(), snapshotsOf(productRow), TON_ONLY)).toBe('unknown');
  });

  it('no cost row, no rate of its currency, an unknown currency: unknown', () => {
    expect(fixedPriceVerdict(fixedSku(), new Map(), TON_ONLY)).toBe('unknown');
    const usdt = snapshot({ currency: 'USDT', costMinor: 3_000_000n });
    expect(fixedPriceVerdict(fixedSku(), snapshotsOf(usdt), TON_ONLY)).toBe('unknown');
    const odd = snapshot({ currency: 'BTC' });
    expect(fixedPriceVerdict(fixedSku(), snapshotsOf(odd), TON_ONLY)).toBe('unknown');
  });

  it('a supplier row for another code than the pack has now is unknown (the api has no price)', () => {
    const usdt = new Map([['USDT', { ...TON_RATE, pair: 'USDT_UZS' }]] as const);
    const row = snapshot({ adapter: 'SUPPLIER', currency: 'USDT', supplierSku: 'pubg/60' });
    const verdict = (supplierSku: string | null) =>
      fixedPriceVerdict(fixedSku({ supplierSku }), snapshotsOf(row), usdt);
    expect(verdict('pubg/60')).toBe('below');
    expect(verdict('pubg/325')).toBe('unknown');
    expect(verdict(null)).toBe('unknown');
  });

  it('inconsistent data (a pack row for another quantity) is unknown, never a guess', () => {
    const other = snapshot({ basisQuantity: 6 });
    expect(fixedPriceVerdict(fixedSku(), snapshotsOf(other), TON_ONLY)).toBe('unknown');
  });
});
