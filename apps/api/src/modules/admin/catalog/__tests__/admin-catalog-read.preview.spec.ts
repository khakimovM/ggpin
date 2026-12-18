import { AdminPricePreviewResponseSchema } from '@repo/shared';
import {
  NOW,
  fx,
  priceBook,
  silenceRefusalLogs,
  snapshot,
} from '../../../pricing/__tests__/price-book.fixtures';
import type { AdminCatalogReadRepository } from '../admin-catalog-read.repository';
import { AdminCatalogReadService } from '../admin-catalog-read.service';
import type { AdapterHealthReader } from '../adapter-health.reader';
import { FakeCatalogRepo, IDS } from './catalog-write.fake';

// K7: the admin price preview applies CHECKOUT_MAX_TON_NANO like the quote and the catalog do. A
// pack whose TON cost is above it is never sold, so the preview answers its numbers with
// `available: false` (the store shows no price for it), never as sellable. Real PriceBookService
// on fake rows: the 50-pack costs 50 x 2 500 000 = 125 000 000 nano, at TON_UZS 40 000 that is
// 5 000 so'm, +15% markup = 575 000 tiyin.
silenceRefusalLogs();

const COST_50 = 125_000_000n;

function service(limit: bigint): AdminCatalogReadService {
  const fake = new FakeCatalogRepo();
  const product = { ...fake.productRow, skus: fake.skus, routes: [] };
  const repo = { product: () => Promise.resolve(product) } as unknown as AdminCatalogReadRepository;
  const book = priceBook(
    { rates: [fx()], snapshots: [snapshot({ productId: IDS.product })] },
    { CHECKOUT_MAX_TON_NANO: limit },
  );
  const health = { snapshot: () => Promise.resolve(new Map()) } as unknown as AdapterHealthReader;
  return new AdminCatalogReadService(repo, book, { now: () => NOW }, health);
}

const preview = async (limit: bigint, query: { readonly fixedPriceTiyin?: string } = {}) =>
  AdminPricePreviewResponseSchema.parse(
    await service(limit).pricePreview(IDS.product, { skuId: IDS.sku, ...query }),
  );

describe('AdminCatalogReadService.pricePreview under the checkout TON limit (K7)', () => {
  it('a TON cost exactly at the limit is available', async () => {
    expect(await preview(COST_50)).toMatchObject({
      costCurrency: 'TON',
      costMinor: COST_50.toString(),
      priceTiyin: '575000',
      priceSource: 'FORMULA',
      available: true,
    });
  });

  it('one nanoton above: the same numbers, available false (the store shows no price)', async () => {
    const above = await preview(COST_50 - 1n);
    // Not the floor's reason: that one is only a FIXED price's (docs/04), this is the formula's.
    expect(above).toMatchObject({ priceTiyin: '575000', priceSource: 'FORMULA', available: false });
  });

  it('a fixed price far above its floor is unavailable above the limit too', async () => {
    const query = { fixedPriceTiyin: '5000000' };
    expect(await preview(COST_50, query)).toMatchObject({
      priceSource: 'FIXED',
      priceTiyin: '5000000',
      available: true,
    });
    expect(await preview(COST_50 - 1n, query)).toMatchObject({
      priceSource: 'FIXED',
      available: false,
    });
  });
});
