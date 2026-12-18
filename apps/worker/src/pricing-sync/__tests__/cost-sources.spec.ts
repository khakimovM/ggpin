import type { BuypinClient } from '../../adapters/buypin/buypin-client';
import { TEST_KEY } from '../../adapters/buypin/__tests__/buypin-fakes';
import { BuypinApiKey } from '../../config/buypin-env';
import { buildTestEnv } from '../../config/__tests__/test-env';
import type { WorkerConfig } from '../../config/config.module';
import type { LivePriceRepository } from '../live-price.repository';
import { costSources } from '../pricing-sync.module';

// Which cost sources a process holds: BuyPin's only where its payout adapter exists too
// (BUYPIN_MODE=live, real fulfillment), so nothing is ever priced that could not be bought.

const LIVE: WorkerConfig = {
  ...buildTestEnv(),
  FULFILLMENT_DRY_RUN: false,
  TON_NETWORK: 'mainnet',
  FRAGMENT_STAR_PRICE_MICRO_USD: 15_000n,
  FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD: 11_990_000n,
  FRAGMENT_PREMIUM_6M_PRICE_MICRO_USD: 15_990_000n,
  FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD: 28_990_000n,
};
const BUYPIN = { key: new BuypinApiKey(TEST_KEY), costSurchargeBps: 200, minBalanceMicroUsdt: 1n };
const reads = {} as unknown as LivePriceRepository;
const client = {} as unknown as BuypinClient;

const adapters = (config: WorkerConfig, buypin: BuypinClient | null = client) =>
  costSources(config, reads, { refused: () => Promise.resolve() }, buypin, {
    current: () => Promise.resolve(2000),
  }).map((s) => s.adapter);

it('BUYPIN prices only with BUYPIN_MODE=live', () => {
  expect(adapters({ ...LIVE, BUYPIN: { mode: 'live', ...BUYPIN } })).toEqual([
    'FRAGMENT',
    'RESELLER_STARS',
    'BUYPIN',
  ]);
  const without = ['FRAGMENT', 'RESELLER_STARS'];
  expect(adapters({ ...LIVE, BUYPIN: { mode: 'readonly', ...BUYPIN } })).toEqual(without);
  expect(adapters(LIVE)).toEqual(without);
  expect(adapters({ ...LIVE, BUYPIN: { mode: 'live', ...BUYPIN } }, null)).toEqual(without);
});

it('never in a dry run', () => {
  expect(adapters({ ...buildTestEnv(), BUYPIN: { mode: 'live', ...BUYPIN } })).toEqual([
    'FRAGMENT',
    'RESELLER_STARS',
    'SIM_GAMES',
  ]);
});
