import {
  AdminPricePreviewResponseSchema,
  CatalogProductDetailSchema,
  QuoteResponseSchema,
} from '@repo/shared';
import { RedisService } from '../../../infra/redis/redis.service';
import { RecipientTokenStore, recipientTokenKey } from '../../recipients/recipient-token.store';
import { quoteLimitKey } from '../../quotes/quotes.service';
import { ACW_FX_SOURCE, catalogKit, type CatalogRows } from './admin-catalog-write.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// D-87 + SA M-1: a fixed package price, end to end on the real app. A fixed-pack product, its
// 3-pack priced from a fresh pack-level cost of 1 USDT at USDT_UZS 12 500:
//   cost = 1 250 000 tiyin; formula (markup 1500) = 1 437 500.
// A fixed price must keep cost + minimum margin after the worst-case rewards (5 % of the price);
// a USDT cost has no TON fee: floor = ceil((cost + margin) / 0.95), 1 315 790 with margin 0.
// A Stars-like product (custom quantity 50..10 000), its 50-pack priced from a product-level cost
// of 0.02 USDT per unit: 50 units cost 1 250 000 tiyin, 77 units 1 925 000.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const cat = catalogKit(t, kit);
const A = '/api/v1/admin';

describe('fixed package price: quotes, catalog and preview (D-87)', () => {
  let owner: Session;
  let pack: CatalogRows;
  let stars: CatalogRows;
  const users: string[] = [];
  const tokens: string[] = [];

  beforeAll(async () => {
    owner = await kit.session('OWNER');
    pack = await cat.product({ allowCustomQty: false, isActive: true, quantity: 3 });
    stars = await cat.product({ allowCustomQty: true, isActive: true, quantity: 50 });
    // The public catalog parses the input form (the kit's stand-in form is not a valid one).
    await t.db().product.updateMany({
      where: { id: { in: [pack.productId, stars.productId] } },
      data: { inputSchema: [{ key: 'username', type: 'tgUsername', label: 'fields.tgUsername' }] },
    });
    const cost = (productId: string, skuId: string | null, basisQuantity: number, minor: bigint) =>
      t.db().costSnapshot.create({
        data: {
          productId,
          skuId,
          adapter: 'FRAGMENT',
          currency: 'USDT',
          basisQuantity,
          costMinor: minor,
          source: 'e2e-fixed-price',
        },
      });
    await cost(pack.productId, pack.skuId, 3, 1_000_000n);
    await cost(stars.productId, null, 1, 20_000n);
    await t
      .db()
      .fxRate.create({ data: { pair: 'USDT_UZS', rate: '12500', source: ACW_FX_SOURCE } });
    // The rows above were written just now: the clock is set after them (fresh, newest).
    t.clock.set(new Date());
  });

  t.onClose(async () => {
    const redis = t.app().get(RedisService).client;
    await redis.del(...users.map(quoteLimitKey), ...tokens.map(recipientTokenKey));
  });

  // A user per quote: the quote limit is 30 a minute per user.
  const quote = async (rows: CatalogRows, choice: { skuId: string } | { quantity: number }) => {
    const userId = await kit.user();
    users.push(userId);
    const token = await t
      .app()
      .get(RecipientTokenStore)
      .issue(userId, rows.productId, { username: 'acw_buyer', displayName: 'ACW' }, 'acw-ref');
    tokens.push(token);
    return t.request('POST', '/api/v1/quotes', kit.miniApp(userId), undefined, {
      productId: rows.productId,
      recipientToken: token,
      ...choice,
    });
  };
  const priceOf = async (rows: CatalogRows, choice: { skuId: string } | { quantity: number }) =>
    QuoteResponseSchema.parse(dataOf(await quote(rows, choice))).priceTiyin;

  const setFixed = async (skuId: string, fixedPriceTiyin: string | null) => {
    const res = await cat.patch(owner, `skus/${skuId}`, { fixedPriceTiyin });
    expect(res.statusCode).toBe(200);
  };
  const catalogPrice = async (rows: CatalogRows) => {
    const { slug } = await t.db().product.findUniqueOrThrow({ where: { id: rows.productId } });
    const res = await t.request('GET', `/api/v1/catalog/products/${slug}?locale=uz`, {});
    expect(res.statusCode).toBe(200);
    const detail = CatalogProductDetailSchema.parse(dataOf(res));
    return detail.skus.find((sku) => sku.id === rows.skuId)?.fromPriceTiyin;
  };
  const preview = async (rows: CatalogRows, query: string) => {
    const url = `${A}/products/${rows.productId}/price-preview?${query}`;
    return t.request('GET', url, t.spa({ cookie: owner.cookie }));
  };

  it('a quote sells the fixed price; the catalog shows it; the preview says FIXED', async () => {
    await setFixed(pack.skuId, '1400000');
    expect(await priceOf(pack, { skuId: pack.skuId })).toBe('1400000');
    expect(await catalogPrice(pack)).toBe('1400000');
    const shown = AdminPricePreviewResponseSchema.parse(
      dataOf(await preview(pack, `skuId=${pack.skuId}`)),
    );
    expect(shown).toMatchObject({
      priceTiyin: '1400000',
      fixedPriceTiyin: '1400000',
      formulaPriceTiyin: '1437500',
      floorTiyin: '1315790',
      priceSource: 'FIXED',
      available: true,
      marginTiyin: '150000',
      belowMinMargin: false,
    });
  });

  it('exactly at the floor sells; below it: quote 503, catalog null, preview available:false', async () => {
    // SA M-1: above cost + margin is not enough, the rewards are not covered (floor 1 315 790).
    await setFixed(pack.skuId, '1300000');
    expect((await quote(pack, { skuId: pack.skuId })).statusCode).toBe(503);
    // Minimum margin 80 000: floor = (1 250 000 + 80 000) / 0.95 = 1 400 000 exactly.
    const margin = await cat.patch(owner, `skus/${pack.skuId}`, {
      minMarginTiyin: '80000',
      fixedPriceTiyin: '1400000',
    });
    expect(margin.statusCode).toBe(200);
    expect(await priceOf(pack, { skuId: pack.skuId })).toBe('1400000');

    await setFixed(pack.skuId, '1399900');
    const refused = await quote(pack, { skuId: pack.skuId });
    expect(refused.statusCode).toBe(503);
    expect(errorOf(refused).code).toBe('PRICE_UNAVAILABLE');
    expect(await catalogPrice(pack)).toBeNull();
    const lossy = await preview(pack, `skuId=${pack.skuId}`);
    expect(lossy.statusCode).toBe(200);
    expect(AdminPricePreviewResponseSchema.parse(dataOf(lossy))).toMatchObject({
      priceTiyin: '1399900',
      floorTiyin: '1400000',
      marginTiyin: '149900',
      belowMinMargin: false,
      available: false,
    });
    // The package stays in the store (isActive is never written by pricing).
    const sku = await t.db().sku.findUniqueOrThrow({ where: { id: pack.skuId } });
    expect(sku.isActive).toBe(true);

    // A proposed price is previewed without saving; null in the store means the formula again.
    const proposed = await preview(pack, `skuId=${pack.skuId}&fixedPriceTiyin=1500000`);
    expect(dataOf(proposed)).toMatchObject({ priceTiyin: '1500000', available: true });
    const back = await cat.patch(owner, `skus/${pack.skuId}`, {
      minMarginTiyin: '0',
      fixedPriceTiyin: null,
    });
    expect(back.statusCode).toBe(200);
    expect(await priceOf(pack, { skuId: pack.skuId })).toBe('1437500');
    expect(await catalogPrice(pack)).toBe('1437500');
  });

  it('an existing quote keeps its locked price after the fixed price changes', async () => {
    await setFixed(pack.skuId, '1400000');
    const locked = QuoteResponseSchema.parse(dataOf(await quote(pack, { skuId: pack.skuId })));
    const before = await t.db().quote.findUniqueOrThrow({ where: { id: locked.quoteId } });
    expect(before.priceTiyin).toBe(1_400_000n);
    await setFixed(pack.skuId, '1600000');
    expect(await t.db().quote.findUniqueOrThrow({ where: { id: locked.quoteId } })).toEqual(before);
    expect(await priceOf(pack, { skuId: pack.skuId })).toBe('1600000');
  });

  it('quotes racing a fixed-price edit are each priced at the old or the new price', async () => {
    await setFixed(pack.skuId, '1400000');
    const answers = await Promise.all([
      ...Array.from({ length: 6 }, () => quote(pack, { skuId: pack.skuId })),
      cat.patch(owner, `skus/${pack.skuId}`, { fixedPriceTiyin: '1700000' }),
      ...Array.from({ length: 6 }, () => quote(pack, { skuId: pack.skuId })),
    ]);
    const patch = answers[6];
    expect(patch?.statusCode).toBe(200);
    const prices = answers
      .filter((_res, index) => index !== 6)
      .map((res) => QuoteResponseSchema.parse(dataOf(res)).priceTiyin);
    expect(prices).toHaveLength(12);
    for (const price of prices) expect(['1400000', '1700000']).toContain(price);
    expect(await priceOf(pack, { skuId: pack.skuId })).toBe('1700000');
  });

  it('Stars: a typed quantity scales the pack’s fixed price up to a whole so‘m', async () => {
    await setFixed(stars.skuId, '1333300'); // 13 333 so'm for 50
    expect(await priceOf(stars, { skuId: stars.skuId })).toBe('1333300');
    // 1 333 300 x 77 / 50 = 2 053 282 tiyin -> 20 533 so'm (cost of 77: 1 925 000)
    expect(await priceOf(stars, { quantity: 77 })).toBe('2053300');
    expect(dataOf(await preview(stars, 'quantity=77'))).toMatchObject({
      priceTiyin: '2053300',
      fixedPriceTiyin: '1333300',
      floorTiyin: '2026316', // ceil(1 925 000 / 0.95)
      priceSource: 'FIXED',
      available: true,
    });
    // Below the cost of 77 units (and of 50): refused, like the pack itself.
    await setFixed(stars.skuId, '1200000');
    expect((await quote(stars, { quantity: 77 })).statusCode).toBe(503);
    expect((await quote(stars, { skuId: stars.skuId })).statusCode).toBe(503);
  });

  it('a proposed fixed price outside the bounds is refused like the write (400 INVALID)', async () => {
    for (const fixed of ['150', '0', '10000000100']) {
      const res = await preview(pack, `skuId=${pack.skuId}&fixedPriceTiyin=${fixed}`);
      expect(res.statusCode).toBe(400);
      expect(errorOf(res)).toEqual({
        code: 'VALIDATION_ERROR',
        details: [{ path: 'fixedPriceTiyin', code: 'INVALID' }],
      });
    }
  });

  it('an unknown package: preview 404; a quote for it is PRODUCT_UNAVAILABLE (as before)', async () => {
    const unknown = 'cmnope0000000000000000001';
    const res = await preview(pack, `skuId=${unknown}`);
    expect(res.statusCode).toBe(404);
    expect(errorOf(res).code).toBe('NOT_FOUND');
    expect(errorOf(await quote(pack, { skuId: unknown })).code).toBe('PRODUCT_UNAVAILABLE');
  });
});
