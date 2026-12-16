import { Logger } from '@nestjs/common';
import { LIVE_BUYPIN_COST_SOURCE } from '@repo/shared';
import products from '../__fixtures__/public-products.json';
import { BuypinCostSource, type BuypinCostProduct } from '../buypin-cost.source';
import { clientOver, fakeBuypin, json } from './buypin-fakes';

const UC = products.products['pubg-mobile-buykos-v2'];
const product = (...codes: readonly (string | null)[]): BuypinCostProduct => ({
  productId: 'p1',
  slug: 'pubg-mobile',
  allowCustomQty: false,
  skus: codes.map((supplierSku, i) => ({ id: `s${String(i)}`, quantity: 60, supplierSku })),
});

beforeEach(() => void jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('BuypinCostSource (D-108)', () => {
  it('prices exactly the asked codes, the surcharge rounded up, one list per game', async () => {
    const { fetch, seen } = fakeBuypin(json(UC));
    const lines = await new BuypinCostSource(clientOver(fetch), 333).costs(
      product('pubg-mobile-buykos-v2/60uc', 'pubg-mobile-buykos-v2/325uc'),
    );
    // 907000 x 1.0333 = 937203.1 and 4532000 x 1.0333 = 4682915.6: up, never down.
    const line = { basisQuantity: 60, currency: 'USDT', source: LIVE_BUYPIN_COST_SOURCE };
    expect(lines).toEqual([
      { ...line, skuId: 's0', costMinor: 937_204n },
      { ...line, skuId: 's1', costMinor: 4_682_916n },
    ]);
    expect(seen).toHaveLength(1);
  });

  it('a manual, unknown, foreign or missing code, or a price out of bounds, gets no row', async () => {
    const rows = [
      { id: 'tiny', price: '0.049', is_active: true },
      { id: 'huge', price: '1000.01', is_active: true },
    ];
    const { fetch } = fakeBuypin(json({ success: true, data: [...UC.data, ...rows] }));
    const lines = await new BuypinCostSource(clientOver(fetch), 0).costs(
      product(
        'pubg-mobile-buykos-v2/3850uc',
        'pubg-mobile-buykos-v2/61uc',
        'steam/60uc',
        '60uc',
        null,
        'pubg-mobile-buykos-v2/tiny',
        'pubg-mobile-buykos-v2/huge',
      ),
    );
    expect(lines).toEqual([]);
  });

  it('Stars, Premium and a custom quantity are never asked about', async () => {
    const { fetch, seen } = fakeBuypin(json(UC));
    const source = new BuypinCostSource(clientOver(fetch), 0);
    const pack = product('pubg-mobile-buykos-v2/60uc');
    expect(await source.costs({ ...pack, slug: 'telegram-premium' })).toEqual([]);
    expect(await source.costs({ ...pack, allowCustomQty: true })).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('a failed list fails this product: no row is made up', async () => {
    const source = new BuypinCostSource(clientOver(fakeBuypin(json({}, 503)).fetch), 0);
    await expect(source.costs(product('oxide/p1'))).rejects.toThrow('SERVER');
  });

  it('a failed list leaves only its own game unpriced, and is asked once', async () => {
    const { fetch, seen } = fakeBuypin(json({}, 503), json(UC));
    const lines = await new BuypinCostSource(clientOver(fetch), 0).costs(
      product('oxide/p1', 'oxide/p2', 'pubg-mobile-buykos-v2/60uc'),
    );
    expect(lines.map(({ skuId }) => skuId)).toEqual(['s2']);
    expect(seen).toHaveLength(2);
  });
});
