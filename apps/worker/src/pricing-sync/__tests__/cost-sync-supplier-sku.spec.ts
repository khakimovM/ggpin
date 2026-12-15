import { Logger } from '@nestjs/common';
import { SimulatedFragmentPrices } from '../../adapters/simulator/simulated-fragment-prices';
import { SimulatedGamesPrices } from '../../adapters/simulator/simulated-games-prices';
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
