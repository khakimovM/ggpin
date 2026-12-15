import {
  NOW,
  PREMIUM,
  expectRefused,
  fx,
  ownerTonUzs,
  pack,
  priceBook,
  request,
  silenceRefusalLogs,
  snapshot,
} from './price-book.fixtures';

// D-108 (1): a supplier's cost row prices a pack only while the pack still has the code the price
// was asked for. Quote and catalog give the same answer.
silenceRefusalLogs();

const GAME = { id: 'p_game', allowCustomQty: false };
const costOf = (supplierSku: string | null, createdAt = NOW) =>
  snapshot({
    id: `cost_${String(supplierSku)}`,
    productId: GAME.id,
    skuId: 'sku_60',
    adapter: 'SIM_GAMES',
    currency: 'USDT',
    basisQuantity: 60,
    costMinor: 900_000n,
    source: 'simulator',
    supplierSku,
    createdAt,
  });
const packOf = (supplierSku: string | null) => pack({ id: 'sku_60', quantity: 60, supplierSku });
const USDT_UZS = fx({ id: 'fx_usdt', pair: 'USDT_UZS', rate: '12500' });

const book = (...costs: ReturnType<typeof costOf>[]) =>
  priceBook({ rates: [USDT_UZS], snapshots: costs });
const ask = (supplierSku: string | null) =>
  request({
    product: GAME,
    pricingSku: packOf(supplierSku),
    sku: { id: 'sku_60' },
    quantity: 60,
  });
const shown = async (costs: ReturnType<typeof costOf>[], supplierSku: string | null) =>
  (await book(...costs).displayPrices([{ ...GAME, skus: [packOf(supplierSku)] }], NOW))
    .get(GAME.id)
    ?.skuPriceTiyin.get('sku_60');

describe('a supplier cost row and the pack code', () => {
  it('the same code: priced, quote and catalog alike', async () => {
    const price = await book(costOf('pubg/60')).price(ask('pubg/60'));
    expect(price).toMatchObject({ costMinor: 900_000n, costSnapshotId: 'cost_pubg/60' });
    expect(await shown([costOf('pubg/60')], 'pubg/60')).toBe(price.priceTiyin);
  });

  it.each([
    ['the pack has another code now', 'pubg/60', 'pubg/325'],
    ['the pack has no code now', 'pubg/60', null],
    ['the row has no code', null, 'pubg/60'],
    ['neither has a code', null, null],
  ])('%s: no price', async (_why, priced, current) => {
    await expectRefused(
      book(costOf(priced)).price(ask(current)),
      'cost snapshot is for another supplier code',
    );
    expect(await shown([costOf(priced)], current)).toBeUndefined();
  });

  it('never falls back to an older row that has the right code', async () => {
    const costs = [costOf('new'), costOf('old', new Date(NOW.getTime() - 60_000))];
    await expectRefused(book(...costs).price(ask('old')), 'another supplier code');
    expect(await shown(costs, 'old')).toBeUndefined();
  });
});

describe('Stars and Premium (Fragment) have no code: priced as before, in production too', () => {
  const live = (cost: ReturnType<typeof snapshot>) =>
    priceBook({ rates: ownerTonUzs(), snapshots: [cost] }, { NODE_ENV: 'production' });

  it.each([null, 'typed by an admin'])('pack code %s', async (supplierSku) => {
    const stars = await live(snapshot()).price(request({ pricingSku: pack({ supplierSku }) }));
    expect(stars.costMinor).toBe(125_000_000n);

    const premium = snapshot({ productId: PREMIUM.id, skuId: 'sku_3', basisQuantity: 3 });
    const month3 = pack({ id: 'sku_3', quantity: 3, supplierSku });
    const price = await live(premium).price(
      request({ product: PREMIUM, pricingSku: month3, sku: { id: 'sku_3' }, quantity: 3 }),
    );
    expect(price.costMinor).toBe(2_500_000n);
  });
});
