import { Module } from '@nestjs/common';
import { AdaptersModule } from '../adapters/adapters.module';
import { SimulatedFragmentPrices } from '../adapters/simulator/simulated-fragment-prices';
import { SimulatedResellerPrices } from '../adapters/simulator/simulated-reseller-prices';
import { AdapterRouter } from '../fulfillment/adapter-router';
import { RedisService } from '../infra/redis/redis.service';
import { COST_SOURCES, type CostSource } from './cost-sources/cost-source';
import { CostSyncService, ROUTE_HEALTH } from './cost-sync.service';
import { FIXED_PRICE_STATE, RedisFixedPriceState } from './fixed-price-state';
import { FixedPriceWatch } from './fixed-price-watch';
import { FixedPriceWatchRepository } from './fixed-price-watch.repository';
import { FX_SOURCE, type FxSource } from './fx-sources/fx-source';
import { SimulatedFxSource } from './fx-sources/simulated-fx.source';
import { FxSyncService } from './fx-sync.service';
import { PriceSyncProcessor } from './price-sync.processor';
import { PriceSyncScheduler } from './price-sync.scheduler';
import { PricingSyncRepository } from './pricing-sync.repository';

// Phase 3 has no real FX or Fragment price source (owner answer Q6). The simulators are bound
// in every mode, and the sync services refuse a simulated source unless FULFILLMENT_DRY_RUN is
// true: that one check, inside the services, is the gate (tested), so wiring cannot bypass it.
// A real source replaces the binding here when it exists. The cost sync prices a product from its
// first HEALTHY route (S7 review M2): the health is the worker's one AdapterRouter (AdaptersModule).
// The fixed-price watch (D-87 (5)) runs after each cost run; its state is in the global Redis and
// its alerts go to `notify-fulfillment` (the global QueueModule of the fulfillment role).
@Module({
  imports: [AdaptersModule],
  providers: [
    { provide: FX_SOURCE, useFactory: (): FxSource => new SimulatedFxSource() },
    {
      provide: COST_SOURCES,
      useFactory: (): readonly CostSource[] => [
        new SimulatedFragmentPrices(),
        new SimulatedResellerPrices(),
      ],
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
