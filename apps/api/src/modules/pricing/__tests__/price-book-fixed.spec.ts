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

// D-87 + SA M-1: the owner's fixed package price. Fixture cost: 0.0025 TON per star at TON_UZS
// 40 000, so one star costs 10 000 tiyin (100 so'm), a 50-star pack 500 000 tiyin, and the formula
// (10 % markup) asks 550 000. A fixed price must also carry the TON fee of one payout (0.05 TON =
// 200 000 tiyin) and the worst-case rewards (5 % of the price):
//   floor(50 stars, margin 0) = ceil((500 000 + 200 000) / 0.95) = 736 843.
silenceRefusalLogs();

const BELOW_FLOOR =
  'fixed price is below its floor (cost + rewards + network fee + minimum margin)';

describe('PriceBookService with a fixed package price', () => {
  const book = () => priceBook({ rates: [fx()], snapshots: [snapshot()] });

  it('sells the pack at its fixed price, with a cost ceiling', async () => {
    const result = await book().price(request({ pricingSku: pack({ fixedPriceTiyin: 800_000n }) }));
    expect(result).toMatchObject({ priceTiyin: 800_000n, costMinor: 125_000_000n });
    expect(result.maxCostMinor).toBeGreaterThanOrEqual(result.costMinor);
  });

  it('exactly at the floor is sold; one tiyin of margin more is refused', async () => {
    // margin 12 500: (500 000 + 200 000 + 12 500) / 0.95 = 750 000 exactly.
    const atFloor = await book().price(
      request({ pricingSku: pack({ fixedPriceTiyin: 750_000n, minMarginTiyin: 12_500n }) }),
    );
    expect(atFloor.priceTiyin).toBe(750_000n);
    // SA L-4: the ceiling also keeps rewards (37 500) and the fee (200 000): exactly at the floor
    // 750 000 − 37 500 − 200 000 − 12 500 = 500 000 tiyin = the cost, so no drift room is left.
    expect(atFloor.maxCostMinor).toBe(125_000_000n);
    await expectRefused(
      book().price(
        request({ pricingSku: pack({ fixedPriceTiyin: 750_000n, minMarginTiyin: 12_501n }) }),
      ),
      BELOW_FLOOR,
    );
    // Cost + margin alone is no longer enough: the fee and the rewards are not covered.
    await expectRefused(
      book().price(request({ pricingSku: pack({ fixedPriceTiyin: 600_000n }) })),
      BELOW_FLOOR,
    );
  });

  it('a fixed-pack product (Premium) is refused below its floor, like a Stars pack', async () => {
    const premium = priceBook({
      rates: [fx()],
      snapshots: [snapshot({ productId: 'p_prem', skuId: 'sku_3', basisQuantity: 3 })],
    });
    // The pack-level row prices 3 months at 2 500 000 nano = 10 000 tiyin: 99 so'm is below it.
    const premiumPack = pack({ id: 'sku_3', quantity: 3, fixedPriceTiyin: 9_900n });
    await expectRefused(
      premium.price(
        request({ product: PREMIUM, pricingSku: premiumPack, sku: { id: 'sku_3' }, quantity: 3 }),
      ),
      BELOW_FLOOR,
    );
  });

  it('a typed Stars quantity scales the fixed price of its pack, up to a whole so‘m', async () => {
    const fixed = pack({ fixedPriceTiyin: 800_100n });
    const result = await book().price(request({ pricingSku: fixed, sku: null, quantity: 51 }));
    // 800 100 x 51 / 50 = 816 102 tiyin -> 8 162 so'm (floor of 51: 747 369)
    expect(result.priceTiyin).toBe(816_200n);
    expect(result.costMinor).toBe(127_500_000n);
  });

  it('evaluateUnchecked() reports a loss without refusing it (the admin preview shows it)', async () => {
    const evaluation = await book().evaluateUnchecked(
      request({ pricingSku: pack({ fixedPriceTiyin: 400_000n }) }),
    );
    expect(evaluation.resolved).toEqual({
      costTiyin: 500_000n,
      formulaPriceTiyin: 550_000n,
      priceTiyin: 400_000n,
      source: 'FIXED',
      floorTiyin: 736_843n,
      belowFloor: true,
    });
    expect(evaluation.fx.id).toBe('fx_ton_uzs');
  });

  it('a formula price is never held to the fixed-price floor', async () => {
    const formula = await book().evaluateUnchecked(request());
    expect(formula.resolved).toMatchObject({
      priceTiyin: 550_000n,
      floorTiyin: 736_843n,
      source: 'FORMULA',
      belowFloor: false,
    });
    expect((await book().price(request())).priceTiyin).toBe(550_000n);
  });

  it('the catalog shows fixed prices, hides a pack below its floor and never flags it', async () => {
    const product = (fixed50: bigint | null, fixed100: bigint | null) => ({
      id: 'p_stars',
      allowCustomQty: true,
      skus: [
        pack({ id: 'sku_50', quantity: 50, fixedPriceTiyin: fixed50 }),
        pack({ id: 'sku_100', quantity: 100, fixedPriceTiyin: fixed100 }),
      ],
    });
    const cheapFixed = (await book().displayPrices([product(800_000n, null)], NOW)).get('p_stars');
    expect(cheapFixed?.skuPriceTiyin.get('sku_50')).toBe(800_000n);
    expect(cheapFixed?.skuPriceTiyin.get('sku_100')).toBe(1_100_000n);
    expect(cheapFixed?.fromPriceTiyin).toBe(800_000n);
    expect(cheapFixed?.unitPriceTiyin).toBe(16_000n);

    // floor(100 stars) = ceil((1 000 000 + 200 000) / 0.95) = 1 263 158
    const lossy = (await book().displayPrices([product(450_000n, 1_300_000n)], NOW)).get('p_stars');
    expect(lossy?.skuPriceTiyin.has('sku_50')).toBe(false);
    expect(lossy?.fromPriceTiyin).toBe(1_300_000n);
    // The smallest pack has no price, so there is no per-unit hint.
    expect(lossy?.unitPriceTiyin).toBeNull();
  });

  it('the catalog and the quote agree on a lossy pack', async () => {
    const lossyPack = pack({ fixedPriceTiyin: 700_000n });
    const shown = await book().displayPrices(
      [{ id: 'p_stars', allowCustomQty: true, skus: [lossyPack] }],
      NOW,
    );
    expect(shown.get('p_stars')?.fromPriceTiyin).toBeNull();
    await expectRefused(book().price(request({ pricingSku: lossyPack })), BELOW_FLOOR);
  });
});
