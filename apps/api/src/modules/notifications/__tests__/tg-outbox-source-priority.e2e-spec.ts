import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  QUEUE_JOB_DEFAULTS,
  QUEUES,
  notifyJobId,
  ownerAlertPriority,
  tgOutboxJobId,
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
import { FakeSender, waitFor } from './tg-outbox.e2e-helpers';

// P11-S6 audit M-1: a flood of CRITICAL alerts from a worker role's notify queue (a compromised or
// a looping worker) must never hold back the api's own critical alerts or the owner's one-time
// code. Real Redis (DB 15) and BullMQ, the real tg-outbox consumer and per-chat gate; only the
// Telegram transport is fake. The app boots with the bot off; this file runs its own worker on a
// private queue (obliterated after each case). Synthetic chat ids, unique per run.
const FLOOD = 1_000;
// Round 3 (M-1): a flood on the owner chat must not keep a customer's message waiting longer.
const STARVE_FLOOD = 200;
const CUSTOMER_WITHIN_MS = 20_000;

describe('tg-outbox priority by source (real Redis + BullMQ, fake transport)', () => {
  const env = buildE2eEnv();
  const queueName = `tg-outbox-src-e2e-${randomUUID()}`;
  const queue = new Queue(queueName, {
    connection: { url: env.REDIS_URL },
    defaultJobOptions: QUEUE_JOB_DEFAULTS[QUEUES.TG_OUTBOX],
  });
  const enqueuer = new TgOutboxEnqueuer(queue);
  const sender = new FakeSender();
  let moduleRef: TestingModule;
  let worker: Worker | undefined;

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

  /** `size` worker-sourced critical alerts (needsReview from notify-fulfillment) to one chat. */
  async function flood(owner: string, size = FLOOD): Promise<void> {
    const priority = ownerAlertPriority('needsReview', 'fulfillment');
    expect(priority).toBe('workerCritical');
    for (let start = 0; start < size; start += 100) {
      await Promise.all(
        Array.from({ length: 100 }, (_, i) => {
          const n = start + i;
          const id = tgOutboxJobId('alert', 'needsReview', `w${String(n)}`, owner);
          const text = `worker ${String(n)}`;
          return enqueuer.enqueue(id, { chatId: owner, text }, priority, 'fulfillment');
        }),
      );
    }
  }

  async function apiCritical(owner: string, via: 'bankfeedDown' | 'otp'): Promise<void> {
    const message = { chatId: owner, text: via };
    if (via === 'otp') {
      await enqueuer.enqueueEphemeral(`owner_otp-${owner}`, message);
      return;
    }
    const id = tgOutboxJobId('alert', 'bankfeedDown', '1893488400000', owner);
    await enqueuer.enqueue(id, message, ownerAlertPriority('bankfeedDown', 'api'));
  }

  const startWorker = (live: boolean): Worker => {
    const consumer = moduleRef.get(TgOutboxConsumer);
    return new Worker(queueName, (job, token) => consumer.handle(job, token), {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
      ...(live
        ? { concurrency: TG_OUTBOX_CONCURRENCY, limiter: TG_OUTBOX_LIMITER }
        : { concurrency: 1 }),
    });
  };

  it.each(['bankfeedDown', 'otp'] as const)(
    `${String(FLOOD)} queued worker criticals, then %s from the api: the api one is sent first`,
    async (via) => {
      const owner = String(Date.now() * 1_000 + (via === 'otp' ? 2 : 1));
      await flood(owner);
      await apiCritical(owner, via);
      // Round 4: every worker job is added delayed to its slot; only the api one is ready at once.
      expect(await queue.getJobCountByTypes('prioritized', 'delayed')).toBe(FLOOD + 1);

      worker = startWorker(false);
      await waitFor(() => sender.deliveriesTo(owner).length >= 2, 20_000);
      await worker.close();
      const sent = sender.deliveriesTo(owner);
      expect(sent[0]?.job.text).toBe(via);
      expect(sent.slice(1).every((s) => s.job.text.startsWith('worker '))).toBe(true);
    },
    60_000,
  );

  it.each(['bankfeedDown', 'otp'] as const)(
    `a live flood of ${String(FLOOD)} worker criticals: %s overtakes it (at most one worker message after it was queued)`,
    async (via) => {
      const owner = String(Date.now() * 1_000 + (via === 'otp' ? 4 : 3));
      await flood(owner);
      worker = startWorker(true);
      await waitFor(() => sender.deliveriesTo(owner).length >= 2, 30_000);
      const queuedAt = Date.now();
      await apiCritical(owner, via);
      await waitFor(() => sender.deliveriesTo(owner).some((s) => s.job.text === via), 30_000);
      const sent = sender.deliveriesTo(owner);
      const at = sent.findIndex((s) => s.job.text === via);
      expect(sent.slice(0, at).filter((s) => s.at >= queuedAt).length).toBeLessThanOrEqual(1);
    },
    90_000,
  );

  // Audit M-1 round 3: before the per-chat slots, every job waiting on the owner's gate went active
  // again about once a second and spent a token of the global limiter (25/s); a couple of hundred
  // of them took every token and a customer in another chat waited for good. Now each reserves the
  // next free second of the owner chat and goes active about once more.
  it(`a live flood of ${String(STARVE_FLOOD)} worker criticals on the owner chat does not hold back a customer top-up notice`, async () => {
    const owner = String(Date.now() * 1_000 + 5);
    const customer = String(Date.now() * 1_000 + 6);
    await flood(owner, STARVE_FLOOD);
    worker = startWorker(true);
    await waitFor(() => sender.deliveriesTo(owner).length >= 2, 30_000);
    // Let the flood cycle through the gate for a while before the customer's message arrives.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const queuedAt = Date.now();
    const topup = notifyJobId({ kind: 'TOPUP_CREDITED', refId: 'cmtopupstarve1' });
    await enqueuer.enqueue(topup, { chatId: customer, text: 'topup' });
    await waitFor(() => sender.deliveriesTo(customer).length === 1, CUSTOMER_WITHIN_MS);
    expect(sender.deliveriesTo(customer)[0]?.at ?? Infinity).toBeLessThan(
      queuedAt + CUSTOMER_WITHIN_MS,
    );
  }, 90_000);
});
