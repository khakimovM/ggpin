import { Module } from '@nestjs/common';
import { AdaptersModule } from '../adapters/adapters.module';
import { RedisLockStore } from '../bank-feed/client/leader-lock';
import { WalletCacheInvalidator } from '../bank-feed/wallet-cache-invalidator';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.module';
import { RedisService } from '../infra/redis/redis.service';
import { TonSenderService } from '../ton/ton-sender.service';
import { RewardEffectsModule } from '../rewards/reward-effects.module';
import { TonModule } from '../ton/ton.module';
import {
  ABANDON_COUNTER,
  ABANDON_PEEK,
  RedisAbandonCounter,
  abandonPeekOf,
  type AbandonCounter,
} from './abandon-counter';
import { AttemptsRepository } from './attempts.repository';
import { FulfillEnqueuer } from './fulfill-enqueuer';
import { FreshAttempt } from './fulfill-fresh';
import { FulfillLanes } from './fulfill-lanes';
import { FulfillOrderProcessor } from './fulfill-order.processor';
import { FulfillOrderService } from './fulfill-order.service';
import { RefundEffects } from './fulfill-refund-effects';
import { FulfillReplay } from './fulfill-replay';
import { FulfillReviewer } from './fulfill-review';
import { FulfillSettler } from './fulfill-settle';
import { FulfillSupplierOrderRunner } from './fulfill-supplier-order.runner';
import { FulfillSupplierRunner } from './fulfill-supplier.runner';
import { FulfillTonRunner } from './fulfill-ton.runner';
import {
  FULFILL_HOOKS,
  FULFILL_TIMING,
  NO_FULFILL_HOOKS,
  ORDER_LOCK_STORE,
  TON_PAYER,
  fulfillTimingOf,
  type TonPayer,
} from './fulfill-tokens';
import { FulfillmentNotifier } from './fulfillment-notifier';
import { OperatorReleaseRepository } from './operator-release.repository';
import { OrderStateRepository } from './order-state.repository';
import { SupplierLateStatus } from './supplier-late-status';
import { SupplierOrderSettler } from './supplier-order-settler';
import { SupplierOrdersRepository } from './supplier-orders.repository';
import { SupplierPause } from './supplier-pause';

// The fulfillment core (phase 5 S4): the `fulfill-order` consumer and its steps. The TON payout is
// the TON module's (S5), reached through TON_PAYER only; Prisma, Redis and the queues come from the
// worker's global modules.
@Module({
  // The adapters, their scenario script and the router: one shared set (AdaptersModule, S3b).
  imports: [TonModule, AdaptersModule, RewardEffectsModule],
  providers: [
    {
      provide: FULFILL_TIMING,
      inject: [WORKER_CONFIG],
      useFactory: (config: WorkerConfig) => fulfillTimingOf(config),
    },
    { provide: FULFILL_HOOKS, useValue: NO_FULFILL_HOOKS },
    {
      provide: TON_PAYER,
      inject: [TonSenderService],
      useFactory: (sender: TonSenderService): TonPayer => ({
        pay: (request) => sender.pay(request),
      }),
    },
    {
      provide: ORDER_LOCK_STORE,
      inject: [RedisService],
      useFactory: (redis: RedisService) => new RedisLockStore(redis.client),
    },
    {
      provide: ABANDON_COUNTER,
      inject: [RedisService],
      useFactory: (redis: RedisService) => new RedisAbandonCounter(redis.client),
    },
    {
      provide: ABANDON_PEEK,
      inject: [ABANDON_COUNTER],
      useFactory: (counter: AbandonCounter) => abandonPeekOf(counter),
    },
    WalletCacheInvalidator,
    OrderStateRepository,
    AttemptsRepository,
    OperatorReleaseRepository,
    FulfillmentNotifier,
    FulfillReviewer,
    FulfillTonRunner,
    RefundEffects,
    SupplierPause,
    SupplierOrdersRepository,
    SupplierOrderSettler,
    FulfillSupplierOrderRunner,
    SupplierLateStatus,
    FulfillSupplierRunner,
    FreshAttempt,
    FulfillReplay,
    FulfillSettler,
    FulfillOrderService,
    FulfillEnqueuer,
    FulfillLanes,
    FulfillOrderProcessor,
  ],
  // The order reconciler (phase 5 S9d) uses the enqueuer, the replay's resend and the abandon
  // count read only (ABANDON_PEEK, no bump). It never injects the run, the settle or the counter
  // itself (order-reconcile-static.spec.ts), and the payer is never exported: it never fulfills.
  // SupplierLateStatus only asks a supplier about an order it has named (D-108 (4)).
  // SupplierPause: a held order is not released while its supplier gets no new order (audit Y-4).
  exports: [
    FulfillOrderService,
    FulfillEnqueuer,
    FulfillReplay,
    ABANDON_PEEK,
    SupplierLateStatus,
    SupplierPause,
  ],
})
export class FulfillmentModule {}
