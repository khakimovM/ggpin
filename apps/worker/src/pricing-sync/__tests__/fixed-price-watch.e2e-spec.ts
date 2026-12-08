import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { createPrismaClient, type PrismaClient } from '@repo/db';
import { QUEUES, fixedPriceAlertRef, notifyJobId } from '@repo/shared';
import { Queue } from 'bullmq';
import { NotifyQueueStub } from '../../adapters/__tests__/notify-queue-stub';
import { WorkerConfigModule } from '../../config/config.module';
import { buildE2eEnv } from '../../config/__tests__/e2e-env';
import { PrismaModule } from '../../infra/prisma/prisma.module';
import { RedisModule } from '../../infra/redis/redis.module';
import { RedisService } from '../../infra/redis/redis.service';
import { fixedPriceBelowKey } from '../fixed-price-state';
import { FixedPriceWatch } from '../fixed-price-watch';
import { PriceSyncProcessor } from '../price-sync.processor';
import { PriceSyncScheduler } from '../price-sync.scheduler';
import { PricingSyncModule } from '../pricing-sync.module';
import { E2E_FX_SOURCE, cleanupSince } from './price-sync-e2e-cleanup';

// D-87 (5) on the real ggpin_test Postgres, Redis DB 15 and a real BullMQ `notify-fulfillment`
// queue: the watch's own reads (only fixed-price packs), the Redis mark and BullMQ's job-id dedupe.
// Fixtures carry a per-run suffix; only this suite's packs, rows, keys and jobs are asserted and
// removed. With TON_UZS 40 000 one TON of cost is 40 000 so'm: 100 so'm is far below it, 100 mln
// so'm far above (a rate left by another suite cannot flip either).
const RUN = randomUUID().slice(0, 8);
const ONE_TON = 1_000_000_000n;

type Kind = 'fixedPriceBelowFloor' | 'fixedPriceRestored';

describe('fixed-price watch on the real database (D-87 (5))', () => {
  const env = buildE2eEnv();
  let prisma: PrismaClient;
  let queue: Queue;
  let moduleRef: TestingModule;
  let since: Date;
  let categoryId: string;
  let productId: string;
  const packs = { below: '', formula: '', covered: '', inactive: '' };

  const jobId = (alert: Kind, skuId: string, now: Date) =>
    notifyJobId({ kind: 'OWNER_ALERT', alert, refId: fixedPriceAlertRef(skuId, now.getTime()) });
  const ourJobIds = async (): Promise<string[]> => {
    const jobs = await queue.getJobs(['waiting', 'delayed', 'completed', 'failed', 'active']);
    const ours = Object.values(packs);
    return jobs
      .map((job) => job.id ?? '')
      .filter((id) => ours.some((skuId) => id.includes(skuId)))
      .sort();
  };
  const marked = async (skuId: string): Promise<boolean> =>
    (await moduleRef.get(RedisService).client.exists(fixedPriceBelowKey(skuId))) === 1;

  beforeAll(async () => {
    prisma = createPrismaClient(env.DATABASE_URL);
    since = cleanupSince();
    queue = new Queue(QUEUES.NOTIFY_FULFILLMENT, { connection: { url: env.REDIS_URL } });
    const category = await prisma.category.create({
      data: { slug: `e2e-fpw-${RUN}`, nameUz: 'Test', nameRu: 'Тест' },
    });
    categoryId = category.id;
    const product = await prisma.product.create({
      data: {
        slug: `e2e-fpw-${RUN}`,
        categoryId,
        nameUz: 'Premium',
        nameRu: 'Premium',
        imageUrl: '/e2e.png',
        deliveryType: 'TG_USERNAME',
        inputSchema: [],
        isActive: true,
      },
    });
    productId = product.id;
    const pack = async (quantity: number, fixedPriceTiyin: bigint | null, isActive = true) => {
      const sku = await prisma.sku.create({
        data: {
          productId,
          labelUz: `${quantity}`,
          labelRu: `${quantity}`,
          quantity,
          markupBps: 1_000,
          fixedPriceTiyin,
          isActive,
        },
      });
      await prisma.costSnapshot.create({
        data: {
          productId,
          skuId: sku.id,
          adapter: 'FRAGMENT',
          currency: 'TON',
          basisQuantity: quantity,
          costMinor: ONE_TON,
          source: E2E_FX_SOURCE,
        },
      });
      return sku.id;
    };
    packs.below = await pack(3, 10_000n);
    packs.formula = await pack(6, null);
    packs.covered = await pack(12, 10_000_000_000n);
    packs.inactive = await pack(1, 10_000n, false);
    await prisma.fxRate.create({ data: { pair: 'TON_UZS', rate: '40000', source: E2E_FX_SOURCE } });

    moduleRef = await Test.createTestingModule({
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
  });

  afterAll(async () => {
    const redis = moduleRef.get(RedisService).client;
    for (const skuId of Object.values(packs)) await redis.del(fixedPriceBelowKey(skuId));
    for (const id of await ourJobIds()) await (await queue.getJob(id))?.remove();
    await moduleRef.close();
    await queue.close();
    await prisma.costSnapshot.deleteMany({ where: { productId } });
    await prisma.fxRate.deleteMany({
      where: { source: E2E_FX_SOURCE, createdAt: { gte: since }, quotes: { none: {} } },
    });
    await prisma.sku.deleteMany({ where: { productId } });
    await prisma.product.delete({ where: { id: productId } });
    await prisma.category.delete({ where: { id: categoryId } });
    await prisma.$disconnect();
  });

  it('alerts the active fixed-price pack below its floor, once, and marks only it', async () => {
    const now = new Date();
    const watch = moduleRef.get(FixedPriceWatch);
    const first = await watch.run(now);
    await watch.run(now);

    expect(first.below).toBeGreaterThanOrEqual(1);
    expect(await ourJobIds()).toEqual([jobId('fixedPriceBelowFloor', packs.below, now)]);
    const job = await queue.getJob(jobId('fixedPriceBelowFloor', packs.below, now));
    expect(job?.data).toEqual({
      kind: 'OWNER_ALERT',
      alert: 'fixedPriceBelowFloor',
      refId: fixedPriceAlertRef(packs.below, now.getTime()),
    });
    expect(await marked(packs.below)).toBe(true);
    // No fixed price (formula), a covering fixed price, an inactive pack: no alert, no mark.
    for (const skuId of [packs.formula, packs.covered, packs.inactive]) {
      expect(await marked(skuId)).toBe(false);
    }
  });

  it('the owner raises the price: one `restored`, the mark goes, a later run adds nothing', async () => {
    await prisma.sku.update({
      where: { id: packs.below },
      data: { fixedPriceTiyin: 10_000_000_000n },
    });
    const now = new Date();
    const watch = moduleRef.get(FixedPriceWatch);
    await watch.run(now);
    await watch.run(now);

    expect(await marked(packs.below)).toBe(false);
    expect(await ourJobIds()).toEqual(
      [
        jobId('fixedPriceBelowFloor', packs.below, now),
        jobId('fixedPriceRestored', packs.below, now),
      ].sort(),
    );
  });
});
