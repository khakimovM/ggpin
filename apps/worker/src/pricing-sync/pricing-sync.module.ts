import { Module } from '@nestjs/common';
import { FragmentCostSource } from '../adapters/fragment/fragment-cost.source';
import { AdaptersModule } from '../adapters/adapters.module';
import type { BuypinClient } from '../adapters/buypin/buypin-client';
import { BuypinCostSource } from '../adapters/buypin/buypin-cost.source';
import { BUYPIN_CLIENT } from '../adapters/buypin/buypin-health';
import { BuypinModule } from '../adapters/buypin/buypin.module';
import { SimulatedFragmentPrices } from '../adapters/simulator/simulated-fragment-prices';
import { SimulatedGamesPrices } from '../adapters/simulator/simulated-games-prices';
import { SimulatedResellerPrices } from '../adapters/simulator/simulated-reseller-prices';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.module';
import { AdapterRouter } from '../fulfillment/adapter-router';
import { RedisService } from '../infra/redis/redis.service';
import { COST_SOURCES, type CostSource } from './cost-sources/cost-source';
import { CostSyncService, ROUTE_HEALTH } from './cost-sync.service';
import { FIXED_PRICE_STATE, RedisFixedPriceState } from './fixed-price-state';
import { FixedPriceWatch } from './fixed-price-watch';
import { FixedPriceWatchRepository } from './fixed-price-watch.repository';
import { FX_SOURCE, type FxSource } from './fx-sources/fx-source';
import { PRICE_FETCH, type PriceFetch } from './fx-sources/json-get';
import { LiveFxSource } from './fx-sources/live-fx.source';
import { SimulatedFxSource } from './fx-sources/simulated-fx.source';
import { FxSyncService } from './fx-sync.service';
import { LiveFxSync } from './live-fx-sync';
import { LivePriceRepository } from './live-price.repository';
import { PRICE_ALERTS, PriceAlertQueue, type PriceAlerts } from './price-alert.queue';
import { PriceSyncProcessor } from './price-sync.processor';
import { PriceSyncScheduler } from './price-sync.scheduler';
import { PricingSyncRepository } from './pricing-sync.repository';
import { TonJumpLimit, type TonJumpLimitReader } from './ton-jump-limit';

/** The configured Fragment USD prices; a live config without them never builds (fail closed). */
function fragmentUsdPrices(config: WorkerConfig) {
  const star = config.FRAGMENT_STAR_PRICE_MICRO_USD;
  const m3 = config.FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD;
  const m6 = config.FRAGMENT_PREMIUM_6M_PRICE_MICRO_USD;
  const m12 = config.FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD;
  if (star === undefined || m3 === undefined || m6 === undefined || m12 === undefined) {
    throw new Error('live pricing: the FRAGMENT_*_PRICE_MICRO_USD settings are missing');
  }
  return { starMicroUsd: star, premiumMicroUsd: { 3: m3, 6: m6, 12: m12 } };
}

function fxSource(config: WorkerConfig, fetchFn: PriceFetch, alerts: PriceAlerts): FxSource {
  if (config.FULFILLMENT_DRY_RUN) return new SimulatedFxSource();
  const spreadBps = config.FX_USDT_UZS_SPREAD_BPS;
  if (spreadBps === undefined) throw new Error('live pricing: FX_USDT_UZS_SPREAD_BPS is missing');
  return new LiveFxSource({
    fetch: fetchFn,
    witness: config.TON_WITNESS,
    spreadBps,
    divergenceBps: config.FX_SOURCE_MAX_DIVERGENCE_BPS,
    alerts,
  });
}

export function costSources(
  config: WorkerConfig,
  reads: LivePriceRepository,
  alerts: PriceAlerts,
  buypin: BuypinClient | null,
  tonLimit: TonJumpLimitReader,
): readonly CostSource[] {
  if (config.FULFILLMENT_DRY_RUN) {
    const simulated = [new SimulatedFragmentPrices(), new SimulatedResellerPrices()];
    // The game simulator prices nothing in production, not even in a dry run (its constructor
    // refuses too).
    if (config.NODE_ENV === 'production') return simulated;
    return [...simulated, new SimulatedGamesPrices(config)];
  }
  return [
    new FragmentCostSource(
      fragmentUsdPrices(config),
      reads,
      alerts,
      config.FX_SOURCE_MAX_DIVERGENCE_BPS,
      tonLimit,
    ),
    new SimulatedResellerPrices(),
    ...buypinCosts(config, reads, alerts, buypin),
  ];
}

/** BUYPIN_MODE=live only (D-108): `readonly` looks at the account and prices nothing. */
function buypinCosts(
  { BUYPIN }: WorkerConfig,
  reads: LivePriceRepository,
  alerts: PriceAlerts,
  client: BuypinClient | null,
): readonly CostSource[] {
  if (client === null || BUYPIN?.mode !== 'live' || BUYPIN.costSurchargeBps === null) return [];
  return [new BuypinCostSource(client, BUYPIN.costSurchargeBps, reads, alerts)];
}

// Dry run: the simulators (SIM_GAMES outside production only).
// Live (K1/K2): LiveFxSource (tonapi + Binance, the Central Bank of Uzbekistan) and
// FragmentCostSource (the configured USD prices × the live TON_USDT), plus BuypinCostSource (the price
// lists under our key, D-108) with BUYPIN_MODE=live; the reseller simulator stays
// bound and the cost sync refuses it, as before (no real reseller, D-56 (13)). Every D-35 guard lives in LiveFxSync / FragmentCostSource, and the sync services
// refuse any non-live source in a live worker. The cost sync prices a product from its first
// HEALTHY route (S7 review M2); the fixed-price watch (D-87 (5)) runs after each cost run.
@Module({
  imports: [AdaptersModule, BuypinModule],
  providers: [
    { provide: PRICE_FETCH, useValue: ((url, init) => fetch(url, init)) satisfies PriceFetch },
    PriceAlertQueue,
    { provide: PRICE_ALERTS, useExisting: PriceAlertQueue },
    LivePriceRepository,
    TonJumpLimit,
    LiveFxSync,
    {
      provide: FX_SOURCE,
      inject: [WORKER_CONFIG, PRICE_FETCH, PRICE_ALERTS],
      useFactory: fxSource,
    },
    {
      provide: COST_SOURCES,
      inject: [WORKER_CONFIG, LivePriceRepository, PRICE_ALERTS, BUYPIN_CLIENT, TonJumpLimit],
      useFactory: costSources,
    },
    { provide: ROUTE_HEALTH, useExisting: AdapterRouter },
    PricingSyncRepository,
    FxSyncService,
    CostSyncService,
    FixedPriceWatchRepository,
    {
      provide: FIXED_PRICE_STATE,
      inject: [RedisService],
      useFactory: (redis: RedisService) => new RedisFixedPriceState(redis.client),
    },
    FixedPriceWatch,
    PriceSyncProcessor,
    PriceSyncScheduler,
  ],
})
export class PricingSyncModule {}
