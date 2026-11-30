import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  QUEUE_JOB_DEFAULTS,
  QUEUES,
  ownerAlertPriority,
  tgOutboxJobId,
  type NotifySource,
  type TgOutboxPriority,
} from '@repo/shared';
import { Queue, Worker } from 'bullmq';
import { ClockModule } from '../../../common/clock/clock.module';
import { AppConfigModule } from '../../../config/config.module';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { PrismaModule } from '../../../infra/prisma/prisma.module';
import { QueueModule } from '../../../infra/queue/queue.module';
import { RedisModule } from '../../../infra/redis/redis.module';
import { NotificationsModule } from '../notifications.module';
import { TgOutboxConsumer } from '../tg-outbox.consumer';
import { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import { TG_OUTBOX_SENDER } from '../tg-outbox.sender';
import { TG_OUTBOX_CONCURRENCY, TG_OUTBOX_LIMITER } from '../tg-outbox.worker';
import { FakeSender, wait, waitFor, type Sent } from './tg-outbox.e2e-helpers';

// P11-S6 round 4: the chat slots of the tg-outbox (tg-outbox.slots.ts) under load. Real Redis
// (DB 15) and BullMQ, the real consumer and slot script at production concurrency and limiter; only
// the Telegram transport is fake. Elapsed times are measured with performance.now(), never the wall
// clock (the WSL clock steps back ~3 s now and then); bounds leave room for one such step.
// Synthetic chat ids, unique per run; the private queue is obliterated after each case.

const FLOOD_JOBS = 1_000;

describe('tg-outbox chat slots under load (real Redis + BullMQ, fake transport)', () => {
  const env = buildE2eEnv();
  const queueName = `tg-outbox-lanes-e2e-${randomUUID()}`;
  const queue = new Queue(queueName, {
    connection: { url: env.REDIS_URL },
    defaultJobOptions: QUEUE_JOB_DEFAULTS[QUEUES.TG_OUTBOX],
  });
  const enqueuer = new TgOutboxEnqueuer(queue);
  const sender = new FakeSender();
  let moduleRef: TestingModule;
  let worker: Worker | undefined;
  let chatSeq = 0;
  const chat = () => String(Date.now() * 1_000 + (chatSeq += 1));

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        AppConfigModule.forRoot(env),
        ClockModule,
        PrismaModule,
        RedisModule,
        QueueModule.forRole('api'),
        NotificationsModule,
      ],
    })
      .overrideProvider(TG_OUTBOX_SENDER)
      .useValue(sender)
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
  });

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue.close();
    await moduleRef.close();
  });

  const startWorker = (): Worker => {
    const consumer = moduleRef.get(TgOutboxConsumer);
    return new Worker(queueName, (job, token) => consumer.handle(job, token), {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
      concurrency: TG_OUTBOX_CONCURRENCY,
      limiter: TG_OUTBOX_LIMITER,
    });
  };

  let jobSeq = 0;
  const send = (
    chatId: string,
    text: string,
    priority: TgOutboxPriority,
    source: NotifySource,
  ): Promise<void> => {
    const id = tgOutboxJobId('alert', 'lanes', String((jobSeq += 1)), chatId);
    return enqueuer.enqueue(id, { chatId, text }, priority, source);
  };

  /**
   * The gate (SET NX PX 1000) keeps sends to a chat a full second apart on the REDIS clock; a step of
   * the WSL VM clock can expire it early once, so one shorter gap per run is tolerated, never two.
   */
  function expectGateGaps(sent: readonly Sent[]): void {
    const gaps = sent.slice(1).map((s, i) => s.mono - (sent[i]?.mono ?? 0));
    expect(gaps.filter((gap) => gap < 850).length).toBeLessThanOrEqual(1);
  }

  /** Monotonic ms from `start` until `text` reached `chatId`. */
  async function deliveredWithin(chatId: string, text: string, timeoutMs: number) {
    const start = performance.now();
    await waitFor(() => sender.deliveriesTo(chatId).some((s) => s.job.text === text), timeoutMs);
    const sent = sender.deliveriesTo(chatId).find((s) => s.job.text === text);
    return (sent?.mono ?? Infinity) - start;
  }

  // CR #2: a gated job keeps its place; one chat's messages leave in the order they were queued.
  it('five messages to one chat: sent in order, a full gap apart, about one a second', async () => {
    const customer = chat();
    for (let n = 0; n < 5; n += 1) await send(customer, `m${String(n)}`, 'normal', 'api');
    worker = startWorker();
    await waitFor(() => sender.deliveriesTo(customer).length === 5, 20_000);
    const sent = sender.deliveriesTo(customer);
    expect(sent.map((s) => s.job.text)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    expectGateGaps(sent);
    // Five slots of 1.1 s, plus room for one step of the Redis clock.
    expect((sent[4]?.mono ?? Infinity) - (sent[0]?.mono ?? 0)).toBeLessThan(4 * 1_100 + 4_000);
  }, 40_000);

  // CR #2: an api critical alert takes the gate in between; the slotted messages it holds back wait
  // for the gate and keep their places (round 3 sent them to the end of the line instead).
  it('api critical alerts in between: the ordinary messages keep their order', async () => {
    const owner = chat();
    for (let n = 0; n < 5; n += 1) await send(owner, `m${String(n)}`, 'normal', 'api');
    worker = startWorker();
    await waitFor(() => sender.deliveriesTo(owner).length >= 1, 20_000);
    await send(owner, 'c1', 'critical', 'api');
    await waitFor(() => sender.deliveriesTo(owner).some((s) => s.job.text === 'm2'), 20_000);
    await send(owner, 'c2', 'critical', 'api');
    await waitFor(() => sender.deliveriesTo(owner).length === 7, 30_000);
    const sent = sender.deliveriesTo(owner);
    const ordinary = sent.map((s) => s.job.text).filter((t) => t.startsWith('m'));
    expect(ordinary).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    expectGateGaps(sent);
  }, 60_000);

  // SA M-1r (c): a steady flood (50 worker critical alerts a second for 20 s) to the owner chat. Each
  // job waits delayed for its slot, so it never takes a token of the global limiter (25/s) before
  // its turn, and a customer in another chat is served at once.
  it('50 worker criticals/s for 20 s to one chat: a customer elsewhere is served within 3 s', async () => {
    const owner = chat();
    const customer = chat();
    const priority = ownerAlertPriority('needsReview', 'fulfillment');
    worker = startWorker();
    const started = performance.now();
    let n = 0;
    // CR #7 (round 5): the measurement is a settled result from the start, so a timeout in it is a
    // failure of this test, never an unhandled rejection after it.
    let customerMs: Promise<number | Error> | undefined;
    // Paced by count (1000 jobs at 50/s), so a slow machine stretches the flood instead of thinning it.
    while (n < FLOOD_JOBS) {
      const due = Math.min(FLOOD_JOBS, Math.floor((performance.now() - started) / 20));
      const batch: Promise<void>[] = [];
      for (; n < due; n += 1) batch.push(send(owner, `w${String(n)}`, priority, 'fulfillment'));
      await Promise.all(batch);
      if (customerMs === undefined && n >= FLOOD_JOBS / 2) {
        await send(customer, 'topup', 'normal', 'api');
        customerMs = deliveredWithin(customer, 'topup', 15_000).catch((error: unknown) =>
          error instanceof Error ? error : new Error(String(error)),
        );
      }
      await wait(10);
    }
    const measured = await customerMs;
    if (measured === undefined || measured instanceof Error)
      throw measured ?? new Error('not sent');
    expect(measured).toBeLessThanOrEqual(3_000);
  }, 90_000);

  // SA L-5 (round 4), SA M-2 (round 5): a flood of one source holds the next few slots of a chat and
  // then only every fifth; another lane's alert to the same chat waits a few slots, not the flood's
  // length. Ordinary bankfeed alerts have their own lane, so they cannot hold back fulfillment's.
  it.each<[string, TgOutboxPriority, TgOutboxPriority, NotifySource]>([
    ['critical: a fulfillment critical alert', 'workerCritical', 'workerCritical', 'fulfillment'],
    ['critical: an ordinary api message', 'workerCritical', 'normal', 'api'],
    ['ordinary: an ordinary fulfillment alert', 'normal', 'normal', 'fulfillment'],
  ])(
    'a bankfeed flood of 300 (%s) to the owner chat does not hold it back',
    async (_n, flood, tier, source) => {
      const owner = chat();
      for (let start = 0; start < 300; start += 50) {
        await Promise.all(
          Array.from({ length: 50 }, (_, i) =>
            send(owner, `b${String(start + i)}`, flood, 'bankfeed'),
          ),
        );
      }
      worker = startWorker();
      await waitFor(() => sender.deliveriesTo(owner).length >= 2, 20_000);
      await send(owner, 'other-lane', tier, source);
      // At most SLOT_HORIZON + 4 slots of 1.1 s, plus room for a clock step; a shared lane: 300+ s.
      expect(await deliveredWithin(owner, 'other-lane', 30_000)).toBeLessThan(15_000);
    },
    60_000,
  );
});
