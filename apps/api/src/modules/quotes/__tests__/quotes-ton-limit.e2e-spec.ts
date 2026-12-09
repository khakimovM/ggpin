import { useQuotesE2e, type TestUser } from './quotes-e2e.helpers';
import {
  createCategory,
  createFxRate,
  createPackProduct,
  createTonCost,
  type PackProduct,
  type RowCtx,
} from './quotes-e2e.rows';

// K7: CHECKOUT_MAX_TON_NANO, the API copy of the worker's TON_MAX_PER_ORDER_NANO. The whole app
// (real routes, real PriceBookService, real Postgres) with a limit of exactly 125 000 000 nano:
// a 50-pack costing that much is quoted and shown; one nanoton more is 503 PRICE_UNAVAILABLE with
// no Quote row, and the catalog shows no price for it, a fixed (D-87) price included.
// Production price rules (K1/K2 SA L1, L-b): only trusted rows price here, so the cost is a live
// Fragment row (TON nano, as the worker's live cost sync writes it) and TON_UZS is derived from the
// owner's two `manual` rows: the limit check sees exactly the cost K2 stores.

type BuildCtx = RowCtx & { readonly base: Date };

const LIMIT = 125_000_000n;
// 50 stars at 2 500 000 nano = LIMIT; at TON_UZS 40 000 that is 5 000 so'm, +10% = 550 000 tiyin.
const PRICE = '550000';
const FIXED = 9_000_000n;

interface Products {
  readonly atLimit: PackProduct;
  readonly above: PackProduct;
  readonly aboveFixed: PackProduct;
  readonly abovePremium: PackProduct;
}

async function build(ctx: BuildCtx): Promise<Products> {
  const category = await createCategory(ctx, 'tonlim-cat');
  const cost = (
    productId: string,
    skuId: string | null,
    basisQuantity: number,
    costMinor: bigint,
  ) =>
    createTonCost(ctx, {
      productId,
      skuId,
      basisQuantity,
      costMinor,
      // SA L1 (K2): a FRAGMENT cost prices in production only with a live Fragment label.
      source: 'live:fragment-usd:15000',
      createdAt: ctx.base,
    });
  const atLimit = await createPackProduct(ctx, category, 'tonlim-at');
  await cost(atLimit.id, null, 1, 2_500_000n);
  const above = await createPackProduct(ctx, category, 'tonlim-above');
  await cost(above.id, null, 50, LIMIT + 1n);
  const aboveFixed = await createPackProduct(ctx, category, 'tonlim-fixed');
  await cost(aboveFixed.id, null, 50, LIMIT + 1n);
  await ctx.db.sku.update({ where: { id: aboveFixed.skuId }, data: { fixedPriceTiyin: FIXED } });
  const abovePremium = await createPackProduct(ctx, category, 'tonlim-prem', { custom: false });
  await cost(abovePremium.id, abovePremium.skuId, 50, LIMIT + 1n);
  return { atLimit, above, aboveFixed, abovePremium };
}

describe('the checkout TON limit on quotes and the catalog (K7, e2e)', () => {
  const t = useQuotesE2e(build, {
    config: {
      CHECKOUT_MAX_TON_NANO: LIMIT,
      NODE_ENV: 'development',
      PRICING_ALLOW_SIMULATED: false,
    },
  });
  const quoteCount = (userId: string) => t.db.quote.count({ where: { userId } });

  // FX rows are global (the newest TON_UZS wins): each case writes its own one second later and
  // moves the app clock to it, so its row is the newest and every row stays fresh.
  let step = 0;
  const freshFx = async () => {
    step += 1;
    const at = new Date(t.base.getTime() + step * 1000);
    t.setNow(at);
    const rowCtx = { db: t.db, sfx: 'tonlim', track: t.track };
    // A trusted TON_UZS (SA L-b): derived from the owner's rows, 3.2 x 12 500 = 40 000.
    const tonUsdt = await createFxRate(rowCtx, 'TON_USDT', '3.2', 'manual', at);
    const usdtUzs = await createFxRate(rowCtx, 'USDT_UZS', '12500', 'manual', at);
    await createFxRate(rowCtx, 'TON_UZS', '40000', `derived:${tonUsdt}*${usdtUzs}`, at);
  };
  const quote = async (user: TestUser, product: PackProduct, choice?: { quantity: number }) => {
    const recipientToken = await t.token(user.id, product.id);
    const selection = choice ?? { skuId: product.skuId };
    return t.post({ productId: product.id, ...selection, recipientToken }, user);
  };
  const skuPrices = async (product: PackProduct) => {
    const res = await t.get(`/catalog/products/${product.slug}`);
    expect(res.status).toBe(200);
    return (res.body.data as { skus: { fromPriceTiyin: string | null }[] }).skus.map(
      (sku) => sku.fromPriceTiyin,
    );
  };

  it('a TON cost exactly at the limit is quoted and keeps its catalog price', async () => {
    await freshFx();
    const user = await t.newUser();
    const res = await quote(user, t.fixtures().atLimit);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ priceTiyin: PRICE });
    const row = await t.db.quote.findFirstOrThrow({ where: { userId: user.id } });
    expect([row.costCurrency, row.costMinor]).toEqual(['TON', LIMIT]);
    expect(await skuPrices(t.fixtures().atLimit)).toEqual([PRICE]);
  });

  it.each([
    ['a formula price', 'above'],
    ['a fixed price (D-87)', 'aboveFixed'],
    ['a fixed-pack product (Premium-like)', 'abovePremium'],
  ] as const)(
    'one nanoton above the limit, %s: 503 PRICE_UNAVAILABLE, no Quote row, catalog null',
    async (_name, key) => {
      await freshFx();
      const user = await t.newUser();
      const product = t.fixtures()[key];
      const res = await quote(user, product);
      expect([res.status, res.body.error?.code]).toEqual([503, 'PRICE_UNAVAILABLE']);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(await quoteCount(user.id)).toBe(0);
      expect(await skuPrices(product)).toEqual([null]);
    },
  );

  it('a typed quantity whose scaled cost passes the limit is refused (51 stars)', async () => {
    await freshFx();
    const user = await t.newUser();
    const res = await quote(user, t.fixtures().atLimit, { quantity: 51 });
    expect([res.status, res.body.error?.code]).toEqual([503, 'PRICE_UNAVAILABLE']);
    expect(await quoteCount(user.id)).toBe(0);
  });
});
