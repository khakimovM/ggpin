import { Logger } from '@nestjs/common';
import { SimulatedFragmentPrices } from '../../adapters/simulator/simulated-fragment-prices';
import { SimulatedGamesPrices } from '../../adapters/simulator/simulated-games-prices';
import type { CostLine, CostSource } from '../cost-sources/cost-source';
import type { CostCandidate } from '../pricing-sync.repository';
import { CostSyncService } from '../cost-sync.service';
import { FakeCostStore, candidate, dryRunConfig } from './pricing-fakes';

// D-108 (1): a supplier's cost row carries the code its price was asked for. One run writes every
// product in one INSERT, so a pack without a storable code must not cost Stars its price.

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const sku = (id: string, supplierSku: string | null): CostCandidate['skus'][number] => ({
  id,
  quantity: 60,
  supplierSku,
  isActive: true,
});
const game = (...skus: CostCandidate['skus'][number][]) =>
  candidate({ productId: 'p-game', routes: [{ adapter: 'SIM_GAMES', isEnabled: true }], skus });
const stars = candidate({ productId: 'p-stars', allowCustomQty: true });

async function codesWritten(...products: CostCandidate[]) {
  const config = dryRunConfig(true);
  const store = new FakeCostStore(products);
  const sources = [new SimulatedFragmentPrices(), new SimulatedGamesPrices(config)];
  await new CostSyncService(config, sources, store).run();
  return store.inserted.map((row) => [row.productId, row.skuId, row.supplierSku]);
}

it('each pack row of a supplier carries its own pack code', async () => {
  expect(await codesWritten(game(sku('a', 'pubg/60'), sku('b', 'pubg/325')))).toEqual([
    ['p-game', 'a', 'pubg/60'],
    ['p-game', 'b', 'pubg/325'],
  ]);
});

it('a pack without a storable code gets no row; the other rows of the run are still written', async () => {
  const bad = [sku('none', null), sku('empty', ''), sku('long', 'x'.repeat(129))];
  expect(await codesWritten(game(...bad, sku('max', 'x'.repeat(128))), stars)).toEqual([
    ['p-game', 'max', 'x'.repeat(128)],
    ['p-stars', null, null],
  ]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('supplier code is too long'));
});

it('a Fragment row never carries a code, even when an admin typed one on the pack', async () => {
  const premium = candidate({
    productId: 'p-premium',
    skus: [{ ...sku('m3', 'typed by an admin'), quantity: 3 }],
  });
  expect(await codesWritten(premium)).toEqual([['p-premium', 'm3', null]]);
});

describe('BuyPin rows (CostSnapshot_buypin_check) beside Stars', () => {
  const line = { skuId: 'a', basisQuantity: 60, currency: 'USDT' as const, costMinor: 900_000n };
  const buypin = (lines: readonly CostLine[]): CostSource => ({
    adapter: 'BUYPIN',
    name: 'buypin',
    simulated: false,
    live: true,
    costs: () => Promise.resolve(lines),
  });
  const pack = candidate({
    productId: 'p-game',
    routes: [{ adapter: 'BUYPIN', isEnabled: true }],
    skus: [sku('a', 'oxide/60')],
  });
  const written = async (store: FakeCostStore, ...lines: CostLine[]) => {
    const sources = [new SimulatedFragmentPrices(), buypin(lines)];
    await new CostSyncService(dryRunConfig(true), sources, store).run();
    return store.inserted.map((row) => [row.productId, row.skuId, row.source]);
  };

  it('its own live label is accepted, with the code; another adapter’s label is not', async () => {
    const good = { ...line, source: 'live:buypin' };
    expect(await written(new FakeCostStore([pack]), good)).toEqual([
      ['p-game', 'a', 'live:buypin'],
    ]);
    for (const source of ['live:fragment-usd:15000', 'live:buypin2', undefined]) {
      expect(await written(new FakeCostStore([pack]), { ...line, source })).toEqual([]);
    }
  });

  it('a row the CHECK would refuse never reaches the INSERT', async () => {
    const bad = { ...line, source: 'live:buypin', currency: 'TON' as const };
    expect(await written(new FakeCostStore([pack]), bad)).toEqual([]);
    const wide = { ...pack, allowCustomQty: true };
    const productRow = { ...line, source: 'live:buypin', skuId: null, basisQuantity: 1 };
    expect(await written(new FakeCostStore([wide]), productRow)).toEqual([]);
  });

  it('a product the database refuses anyway costs the others nothing', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const store = new FakeCostStore([pack, stars]);
    const insert = store.insertCostSnapshots.bind(store);
    store.insertCostSnapshots = (rows) =>
      rows.some((row) => row.adapter === 'BUYPIN')
        ? Promise.reject(new Error('violates check constraint'))
        : insert(rows);
    const rows = await written(store, { ...line, source: 'live:buypin' });
    expect(rows.map(([productId]) => productId)).toEqual(['p-stars']);

    // The refused product is not counted as priced (n-4).
    expect(log).toHaveBeenCalledWith('cost sync: wrote 1 snapshot(s) for 1 product(s)');

    store.insertCostSnapshots = () => Promise.reject(new Error('database down'));
    await expect(written(store, { ...line, source: 'live:buypin' })).rejects.toThrow('down');
  });
});
