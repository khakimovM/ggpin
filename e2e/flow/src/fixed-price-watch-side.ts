import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { QUEUES, fixedPriceAlertRef, notifyJobId } from '@repo/shared';
import { Queue } from 'bullmq';
import { NotifyQueueStub } from '../../../apps/worker/src/adapters/__tests__/notify-queue-stub';
import { buildE2eEnv } from '../../../apps/worker/src/config/__tests__/e2e-env';
import { WorkerConfigModule } from '../../../apps/worker/src/config/config.module';
import { PrismaModule } from '../../../apps/worker/src/infra/prisma/prisma.module';
import { RedisModule } from '../../../apps/worker/src/infra/redis/redis.module';
import { RedisService } from '../../../apps/worker/src/infra/redis/redis.service';
import {
  FIXED_PRICE_STATE,
  fixedPriceBelowKey,
  type FixedPriceState,
} from '../../../apps/worker/src/pricing-sync/fixed-price-state';
import {
  FixedPriceWatch,
  type FixedPriceWatchResult,
} from '../../../apps/worker/src/pricing-sync/fixed-price-watch';
import {
  FixedPriceWatchRepository,
  type FixedPriceSku,
} from '../../../apps/worker/src/pricing-sync/fixed-price-watch.repository';
import { PrismaService } from '../../../apps/worker/src/infra/prisma/prisma.service';
import { PriceSyncProcessor } from '../../../apps/worker/src/pricing-sync/price-sync.processor';
import { PriceSyncScheduler } from '../../../apps/worker/src/pricing-sync/price-sync.scheduler';
import { PricingSyncModule } from '../../../apps/worker/src/pricing-sync/pricing-sync.module';

// D-87 (5) in the flow: the worker's fixed-price watch (what runs after each cost sync) on the
// shared `_test` Postgres, Redis DB 15 and the REAL `notify-fulfillment` queue, from the worker's
// own env. Its reads are the real repository's, narrowed to THIS suite's packs: the shared test
// database may hold other suites' fixed-price packs, whose alerts and Redis marks are theirs. The
// verdict, the Redis mark and the job ids (dedupe) are the watch's own. The cost sync and its
// scheduler are not run (the suite writes the cost rows it needs).

/** The real repository; only its list of fixed-price packs is narrowed to this suite's. */
class OurPacksOnly extends FixedPriceWatchRepository {
  constructor(
    prisma: PrismaService,
    private readonly ours: ReadonlySet<string>,
  ) {
    super(prisma);
  }

  override async fixedPriceSkus(): Promise<FixedPriceSku[]> {
    return (await super.fixedPriceSkus()).filter((sku) => this.ours.has(sku.id));
  }
}

export class FixedPriceWatchSide {
  private constructor(
    private readonly moduleRef: TestingModule,
    private readonly queue: Queue,
    private readonly watch: FixedPriceWatch,
    private readonly skuIds: ReadonlySet<string>,
  ) {}

  static async boot(skuIds: readonly string[]): Promise<FixedPriceWatchSide> {
    const env = buildE2eEnv();
    const queue = new Queue(QUEUES.NOTIFY_FULFILLMENT, { connection: { url: env.REDIS_URL } });
    const moduleRef = await Test.createTestingModule({
      imports: [
        WorkerConfigModule.forRoot(env),
        PrismaModule,
        RedisModule,
        NotifyQueueStub,
        PricingSyncModule,
      ],
    })
      .overrideProvider(getQueueToken(QUEUES.NOTIFY_FULFILLMENT))
      .useValue(queue)
      .overrideProvider(PriceSyncProcessor)
      .useValue({})
      .overrideProvider(PriceSyncScheduler)
      .useValue({})
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    const ours = new Set(skuIds);
    const watch = new FixedPriceWatch(
      new OurPacksOnly(moduleRef.get(PrismaService), ours),
      moduleRef.get<FixedPriceState>(FIXED_PRICE_STATE),
      queue,
    );
    return new FixedPriceWatchSide(moduleRef, queue, watch, ours);
  }

  run(now: Date): Promise<FixedPriceWatchResult> {
    return this.watch.run(now);
  }

  /** The notify job id of one alert of a pack on `now`'s UTC day (the watch's dedupe key). */
  jobIdOf(alert: 'fixedPriceBelowFloor' | 'fixedPriceRestored', skuId: string, now: Date): string {
    return notifyJobId({
      kind: 'OWNER_ALERT',
      alert,
      refId: fixedPriceAlertRef(skuId, now.getTime()),
    });
  }

  /** Whether the watch holds the "below" mark of a pack. */
  async marked(skuId: string): Promise<boolean> {
    const redis = this.moduleRef.get(RedisService).client;
    return (await redis.exists(fixedPriceBelowKey(skuId))) === 1;
  }

  /** The ids of the queued jobs that name one of this suite's packs, sorted. */
  async jobIds(): Promise<string[]> {
    const states = ['waiting', 'delayed', 'prioritized', 'completed', 'failed', 'active'] as const;
    const jobs = await this.queue.getJobs([...states]);
    return jobs
      .map((job) => job.id ?? '')
      .filter((id) => [...this.skuIds].some((skuId) => id.includes(skuId)))
      .sort();
  }

  /** Removes the marks and the jobs of this suite's packs, then closes. */
  async close(): Promise<void> {
    const redis = this.moduleRef.get(RedisService).client;
    for (const skuId of this.skuIds) await redis.del(fixedPriceBelowKey(skuId));
    for (const id of await this.jobIds()) await (await this.queue.getJob(id))?.remove();
    await this.moduleRef.close();
    await this.queue.close();
  }
}
