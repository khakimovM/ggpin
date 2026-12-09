import {
  NOW,
  PREMIUM,
  expectRefused,
  fx,
  pack,
  priceBook,
  request,
  silenceRefusalLogs,
  snapshot,
} from './price-book.fixtures';

// K7: CHECKOUT_MAX_TON_NANO, the API copy of the worker's TON_MAX_PER_ORDER_NANO. A pack whose
// TON cost is above it is never quoted (503 PRICE_UNAVAILABLE) and has no catalog price, fixed
// price or formula alike. Fixture cost: 2 500 000 nano per star, so 50 stars cost 125 000 000
// nano and 100 stars 250 000 000.
silenceRefusalLogs();

const ABOVE_LIMIT = 'TON cost is above CHECKOUT_MAX_TON_NANO';
const COST_50 = 125_000_000n;
const limited = (limit: bigint) =>
  priceBook({ rates: [fx()], snapshots: [snapshot()] }, { CHECKOUT_MAX_TON_NANO: limit });

describe('PriceBookService.price under the checkout TON limit', () => {
  it('a TON cost exactly at the limit is quoted', async () => {
    const result = await limited(COST_50).price(request());
    expect(result).toMatchObject({ costCurrency: 'TON', costMinor: COST_50, priceTiyin: 550_000n });
  });

  it('one nanoton above the limit: PRICE_UNAVAILABLE for that reason', async () => {
    await expectRefused(limited(COST_50 - 1n).price(request()), ABOVE_LIMIT);
  });

  it('a fixed price (D-87) is refused too, even far above its floor', async () => {
    const fixed = request({ pricingSku: pack({ fixedPriceTiyin: 5_000_000n }) });
    expect((await limited(COST_50).price(fixed)).priceTiyin).toBe(5_000_000n);
    await expectRefused(limited(COST_50 - 1n).price(fixed), ABOVE_LIMIT);
  });

  it('a typed quantity is limited by its own scaled cost', async () => {
    const typed = request({ sku: null, quantity: 51 });
    const cost51 = 51n * 2_500_000n;
    expect((await limited(cost51).price(typed)).costMinor).toBe(cost51);
    await expectRefused(limited(cost51 - 1n).price(typed), ABOVE_LIMIT);
  });

  it('a fixed-pack product (Premium) is limited like a Stars pack', async () => {
    const book = (limit: bigint) =>
      priceBook(
        {
          rates: [fx()],
          snapshots: [snapshot({ productId: 'p_prem', skuId: 'sku_3', basisQuantity: 3 })],
        },
        { CHECKOUT_MAX_TON_NANO: limit },
      );
    const premium = request({
      product: PREMIUM,
      pricingSku: pack({ id: 'sku_3', quantity: 3 }),
      sku: { id: 'sku_3' },
      quantity: 3,
    });
    expect((await book(2_500_000n).price(premium)).costMinor).toBe(2_500_000n);
    await expectRefused(book(2_499_999n).price(premium), ABOVE_LIMIT);
  });

  it('a USDT cost (supplier, no TON payout) is not limited', async () => {
    const book = priceBook(
      {
        rates: [fx({ id: 'fx_usdt', pair: 'USDT_UZS', rate: '12800' })],
        snapshots: [snapshot({ currency: 'USDT', costMinor: 10n ** 12n })],
      },
      { CHECKOUT_MAX_TON_NANO: 1n },
    );
    expect((await book.price(request())).costCurrency).toBe('USDT');
  });
});

describe('PriceBookService.displayPrices under the checkout TON limit', () => {
  const skus = [
    pack({ id: 'sku_50', quantity: 50 }),
    pack({ id: 'sku_100', quantity: 100, fixedPriceTiyin: 5_000_000n }),
  ];
  const product = { id: 'p_stars', allowCustomQty: true, skus };

  it('a pack above the limit has no price (null), the one at the limit keeps it', async () => {
    const prices = (await limited(COST_50).displayPrices([product], NOW)).get('p_stars');
    expect(prices?.skuPriceTiyin.get('sku_50')).toBe(550_000n);
    // 100 stars cost 250 000 000 nano: above the limit, its fixed price is not shown either.
    expect(prices?.skuPriceTiyin.has('sku_100')).toBe(false);
    expect(prices?.fromPriceTiyin).toBe(550_000n);
  });

  it('every pack above the limit: "from" and unit prices are null', async () => {
    const prices = (await limited(COST_50 - 1n).displayPrices([product], NOW)).get('p_stars');
    expect(prices?.skuPriceTiyin.size).toBe(0);
    expect(prices?.fromPriceTiyin).toBeNull();
    expect(prices?.unitPriceTiyin).toBeNull();
  });
});
