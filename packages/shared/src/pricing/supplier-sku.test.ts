import { describe, expect, it } from 'vitest';
import { costMatchesSupplierSku, costPricedBySupplierSku } from './supplier-sku';

const pack = (adapter: string, supplierSku: string | null) => ({
  adapter,
  skuId: 'sku1',
  supplierSku,
});

describe('costMatchesSupplierSku', () => {
  it('a supplier pack row prices only the very code it was asked for', () => {
    expect(costPricedBySupplierSku(pack('BUYPIN', 'pubg/60'))).toBe(true);
    expect(costMatchesSupplierSku(pack('BUYPIN', 'pubg/60'), 'pubg/60')).toBe(true);
    for (const [priced, current] of [
      ['pubg/60', 'pubg/325'],
      ['pubg/60', 'PUBG/60'],
      ['pubg/60', null],
      [null, 'pubg/60'],
      [null, null],
    ] as const) {
      expect(costMatchesSupplierSku(pack('BUYPIN', priced), current)).toBe(false);
    }
  });

  it('Fragment packs and product-level rows have no code: the pack code is never looked at', () => {
    for (const current of [null, 'anything']) {
      expect(costMatchesSupplierSku(pack('FRAGMENT', null), current)).toBe(true);
      const unit = { adapter: 'RESELLER_STARS', skuId: null, supplierSku: null };
      expect(costMatchesSupplierSku(unit, current)).toBe(true);
    }
  });
});
