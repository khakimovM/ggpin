import { resolveSkuPrice, type ResolveSkuPriceInput } from '@repo/shared';
import type { SkuPriceBook } from '../fulfillment-alert.renderer';
import type { NotifySourcesRepository } from '../notify-sources.repository';
import type { PriceEvaluation, PriceRequest } from '../../pricing/price-book.types';

// The pack of the fixed-price alerts (D-87 (5)) and a price book that prices it from one TON of
// cost at TON_UZS 40 000 (40 000 so'm). Its loss floor (resolveSkuPrice, money-fixed-floor.ts) is
// (cost 4 000 000 + TON fee 200 000 + minimum margin 100 000) / 0.95 = 4 526 316 tiyin (rounded up),
// shown rounded UP to a whole so'm: 45 264 so'm.
// Synthetic ids, names and prices only.
type SkuRow = NonNullable<Awaited<ReturnType<NotifySourcesRepository['sku']>>>;

export const SKU_ROW: SkuRow = {
  id: 'cmsku1',
  labelUz: '3 oylik',
  quantity: 3,
  markupBps: 1_000,
  minMarginTiyin: 100_000n,
  fixedPriceTiyin: 4_000_000n,
  supplierSku: 'code_cmsku1',
  product: { id: 'cmproduct1', nameUz: 'Telegram Premium', allowCustomQty: false },
};

/** Every request the fake price book was asked. */
export const PRICE_REQUESTS: PriceRequest[] = [];

export const FLOOR_BOOK: SkuPriceBook = {
  evaluateUnchecked: (request: PriceRequest): Promise<PriceEvaluation> => {
    PRICE_REQUESTS.push(request);
    const input: ResolveSkuPriceInput = {
      costMinor: 1_000_000_000n,
      costCurrency: 'TON',
      rate: '40000',
      markupBps: request.pricingSku.markupBps,
      minMarginTiyin: request.pricingSku.minMarginTiyin,
      fixedPriceTiyin: request.pricingSku.fixedPriceTiyin,
      packQuantity: request.pricingSku.quantity,
      quantity: request.quantity,
    };
    return Promise.resolve({
      costSnapshotId: 'cmsnapshot1',
      fx: {
        id: 'cmfx1',
        pair: 'TON_UZS',
        rate: '40000',
        source: 'fixture',
        createdAt: new Date('2030-01-01T08:58:00.000Z'),
      },
      input,
      resolved: resolveSkuPrice(input),
    });
  },
};
