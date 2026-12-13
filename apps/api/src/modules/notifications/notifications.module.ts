import { Module } from '@nestjs/common';
import { NOTIFY_QUEUE_OF, QUEUES } from '@repo/shared';
import { BankFeedHealth } from '../payments/bank-feed-health';
import { PricingModule } from '../pricing/pricing.module';
import { UsersModule } from '../users/users.module';
import { BankfeedDownWatchdog } from './bankfeed-down.watchdog';
import { BroadcastDelivery } from './broadcast/broadcast-delivery';
import { BroadcastPager } from './broadcast/broadcast-pager';
import { BroadcastScheduler } from './broadcast/broadcast-scheduler';
import { BroadcastRepository } from './broadcast/broadcast.repository';
import { GrammyTgOutboxSender } from './grammy-tg-outbox.sender';
import { FulfillmentAlertRenderer } from './fulfillment-alert.renderer';
import { NotifySourcesRepository } from './notify-sources.repository';
import { NotifyConsumer } from './notify.consumer';
import { NOTIFY_DEFER_DEFAULTS, NOTIFY_DEFER_TIMING } from './notify-defer';
import { NotifyFailedSweeper } from './notify-failed-sweeper';
import { NotifyRouter } from './notify-router';
import { NotifyApiKeysRepository } from './notify-api-keys.repository';
import { NotifyWorkerFactsRepository } from './notify-worker-facts.repository';
import { WorkerNotifyGuard } from './notify-worker-guard';
import { NOTIFY_QUEUE_NAMES, NotifyWorker } from './notify.worker';
import { OrderNotifyProducer } from './order-notify.producer';
import { OrderNotifyRenderer } from './order-notify.renderer';
import { OwnerAlertRenderer } from './owner-alert.renderer';
import { ReferralBonusRenderer } from './referral-bonus.renderer';
import { TgOutboxConsumer } from './tg-outbox.consumer';
import { TgOutboxEnqueuer } from './tg-outbox.enqueuer';
import { TG_OUTBOX_SENDER } from './tg-outbox.sender';
import { TG_OUTBOX_QUEUE_NAME, TgOutboxWorker } from './tg-outbox.worker';
import { WatchdogRepository } from './watchdog.repository';
import { WorkerDownWatchdog } from './worker-down.watchdog';

// Prisma, Redis, Clock, config and the queues come from global modules (PrismaModule,
// RedisModule, ClockModule, AppConfigModule, QueueModule). `notify`, `notify-fulfillment` and
// `notify-bankfeed` (api and worker roles -> API) are rendered here and handed to `tg-outbox`.
// PricingModule: the fixed-price alerts print the pack's floor priced now (D-87 (5)); it imports
// nothing, so there is no module cycle.
@Module({
  imports: [UsersModule, PricingModule],
  providers: [
    { provide: TG_OUTBOX_SENDER, useClass: GrammyTgOutboxSender },
    { provide: TG_OUTBOX_QUEUE_NAME, useValue: QUEUES.TG_OUTBOX },
    // The api's own notify queue and one per worker role (P11-S6, Q2 = B); all three consumed here.
    { provide: NOTIFY_QUEUE_NAMES, useValue: NOTIFY_QUEUE_OF },
    TgOutboxConsumer,
    TgOutboxWorker,
    TgOutboxEnqueuer,
    NotifySourcesRepository,
    OwnerAlertRenderer,
    FulfillmentAlertRenderer,
    OrderNotifyRenderer,
    // Phase 10 S3: the inviter's REFERRAL_BONUS message.
    ReferralBonusRenderer,
    NotifyConsumer,
    NotifyWorkerFactsRepository,
    NotifyApiKeysRepository,
    WorkerNotifyGuard,
    NotifyRouter,
    NotifyWorker,
    // CR #1 / CR #4 (P11-S6 round 4): how a worker-queue job waits out a database outage, and
    // the bound on the worker queues' failed sets.
    { provide: NOTIFY_DEFER_TIMING, useValue: NOTIFY_DEFER_DEFAULTS },
    NotifyFailedSweeper,
    // D-34 (12): one workerDown alert per worker outage, one queueStuck per stuck fulfill-order job.
    WatchdogRepository,
    WorkerDownWatchdog,
    // D-76 (4): one bankfeedDown alert per bankfeed container outage (its own state and key),
    // sent only once the top-up gate is closed. BankFeedHealth (the gate's own check) is our own
    // stateless instance: it needs only global Redis, config and clock, and payments exports
    // nothing, so notifications does not import PaymentsModule (no module cycle). It is the
    // SECOND instance (PaymentsModule has its own), so it must stay stateless: a cache or counter
    // added there would split between the two, and the gate and this watchdog could disagree.
    BankFeedHealth,
    BankfeedDownWatchdog,
    // Producer of the order notices (ORDER_ACCEPTED from the purchase).
    OrderNotifyProducer,
    // Broadcasts (docs/07 «Rassilka», D-106): sent through the outbox; the admin panel starts them.
    BroadcastRepository,
    BroadcastDelivery,
    BroadcastPager,
    BroadcastScheduler,
  ],
  exports: [TgOutboxEnqueuer, OrderNotifyProducer, BroadcastRepository, BroadcastScheduler],
})
export class NotificationsModule {}
