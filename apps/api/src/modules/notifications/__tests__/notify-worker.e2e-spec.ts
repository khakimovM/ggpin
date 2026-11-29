import { randomBytes, randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  QUEUE_JOB_DEFAULTS,
  QUEUES,
  TG_OUTBOX_PRIORITY,
  alertRef,
  notifyJobId,
  ownerAlertOutboxJobId,
  type NotifyJob,
} from '@repo/shared';
import { Queue } from 'bullmq';
import { ClockModule } from '../../../common/clock/clock.module';
import { AppConfigModule } from '../../../config/config.module';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { PrismaModule } from '../../../infra/prisma/prisma.module';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { QueueModule } from '../../../infra/queue/queue.module';
import { RedisModule } from '../../../infra/redis/redis.module';
import { RedisService } from '../../../infra/redis/redis.service';
import { NotificationsModule } from '../notifications.module';
import { notifyCapKey } from '../notify-api-keys.repository';
import { NOTIFY_DEFER_TIMING, type NotifyDeferTiming } from '../notify-defer';
import { NotifyFailedSweeper } from '../notify-failed-sweeper';
import { NotifyWorkerFactsRepository } from '../notify-worker-facts.repository';
import { NOTIFY_QUEUE_NAMES, type NotifyQueueNames } from '../notify.worker';
import { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import { TG_OUTBOX_SENDER } from '../tg-outbox.sender';
import { TG_OUTBOX_QUEUE_NAME } from '../tg-outbox.worker';
import {
  createCard,
  createUser,
  creditedPayment,
  insertMessage,
  retireNotifyCards,
} from './notify-e2e.fixtures';
import { FakeSender, waitFor } from './tg-outbox.e2e-helpers';

// P11-S6 CR #1: the wiring of NotifyWorker itself. The real NotificationsModule boots with the bot
// on, so NotifyWorker starts its three BullMQ Workers on PRIVATE queue names (NOTIFY_QUEUE_NAMES);
// the jobs go in through ordinary producers, exactly as the api and the worker roles add them. The
// outbox is a private queue nobody consumes (read back, then obliterated), the tg-outbox worker
// listens on another private name and the transport is fake: nothing can reach api.telegram.org.
// Real Postgres (*_test) and Redis DB 15; synthetic rows (notify-e2e.fixtures).
const OWNER_CHAT = '7000000003';
type AlertJob = Extract<NotifyJob, { kind: 'OWNER_ALERT' }>;
const ALL_STATES = ['completed', 'failed', 'active', 'wait', 'delayed', 'prioritized'] as const;
// CR #1 (round 4): the wait of a deferred job, shortened (production: 15-30 s); the age bound as in
// production (NOTIFY_DEFER_DEFAULTS).
const DEFER: NotifyDeferTiming = { minMs: 100, spreadMs: 0, maxAgeMs: 48 * 3_600_000 };

describe('NotifyWorker wiring (three notify queues, real BullMQ)', () => {
  const env = {
    ...buildE2eEnv({ OWNER_ALERT_CHAT_ID: OWNER_CHAT, MINI_APP_URL: 'https://app.ggpin.test/tg' }),
    TELEGRAM_BOT_MODE: 'polling' as const,
  };
  const runId = randomUUID();
  const names: NotifyQueueNames = {
    api: `notify-nw-e2e-${runId}`,
    fulfillment: `notify-fulfillment-nw-e2e-${runId}`,
    bankfeed: `notify-bankfeed-nw-e2e-${runId}`,
  };
  const connection = { url: env.REDIS_URL };
  const producerOf = (name: string) =>
    new Queue(name, { connection, defaultJobOptions: QUEUE_JOB_DEFAULTS[QUEUES.NOTIFY] });
  const producers = {
    api: producerOf(names.api),
    fulfillment: producerOf(names.fulfillment),
    bankfeed: producerOf(names.bankfeed),
  };
  const outbox = new Queue(`tg-outbox-nw-e2e-${runId}`, { connection });
  const idleOutbox = new Queue(`tg-outbox-nw-idle-e2e-${runId}`, { connection });
  let moduleRef: TestingModule;
  let prisma: PrismaService;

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
      .overrideProvider(NOTIFY_QUEUE_NAMES)
      .useValue(names)
      .overrideProvider(TgOutboxEnqueuer)
      .useValue(new TgOutboxEnqueuer(outbox))
      .overrideProvider(TG_OUTBOX_QUEUE_NAME)
      .useValue(idleOutbox.name)
      .overrideProvider(TG_OUTBOX_SENDER)
      .useValue(new FakeSender())
      .overrideProvider(NOTIFY_DEFER_TIMING)
      .useValue(DEFER)
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await retireNotifyCards(prisma.client);
    for (const queue of [...Object.values(producers), outbox, idleOutbox]) {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  interface Finished {
    readonly state: string;
    readonly result: unknown;
    readonly failedReason: string | undefined;
  }

  /** Adds `data` the way its producer does (jobId = notifyJobId) and waits until it finished. */
  async function run(on: keyof NotifyQueueNames, data: NotifyJob): Promise<Finished> {
    const queue = producers[on];
    const id = notifyJobId(data);
    await queue.add(data.kind, data, { jobId: id });
    let state = '';
    await waitFor(async () => {
      state = await queue.getJobState(id);
      return state === 'completed' || state === 'failed';
    }, 15_000);
    const job = await queue.getJob(id);
    return { state, result: job?.returnvalue, failedReason: job?.failedReason };
  }

  /** A job that must be rendered (or dropped quietly): completed, its return value. */
  async function deliver(on: keyof NotifyQueueNames, data: NotifyJob): Promise<unknown> {
    const done = await run(on, data);
    expect(done).toMatchObject({ state: 'completed', failedReason: undefined });
    return done.result;
  }

  /** A job that must be refused: failed for good (kept in the failed set, CR #2 round 3). */
  async function refused(on: keyof NotifyQueueNames, data: NotifyJob): Promise<void> {
    expect(await run(on, data)).toMatchObject({
      state: 'failed',
      failedReason: 'notify job refused',
    });
  }

  const outboxCount = async () => (await outbox.getJobs([...ALL_STATES])).length;
  const ownerOutboxJob = (data: AlertJob) => outbox.getJob(ownerAlertOutboxJobId(data, OWNER_CHAT));
  // cuid2-shaped (a worker refId must have its producer's exact shape, notify-worker-refs.ts).
  const cuid = () => `c${randomBytes(12).toString('hex')}`;

  it('(1) TOPUP_CREDITED on notify-bankfeed: one outbox message to the customer', async () => {
    const user = await createUser(prisma.client);
    const card = await createCard(prisma.client);
    const payment = await creditedPayment(prisma.client, user, card, 5_012_300n);
    const data: NotifyJob = { kind: 'TOPUP_CREDITED', refId: payment.id };
    expect(await deliver('bankfeed', data)).toBe('queued');
    const sent = await outbox.getJob(notifyJobId(data));
    expect(sent?.data).toMatchObject({ chatId: user.telegramId.toString() });
  });

  it('(2) workerDown on notify-bankfeed: the job fails, the outbox stays empty', async () => {
    const before = await outboxCount();
    const data: AlertJob = { kind: 'OWNER_ALERT', alert: 'workerDown', refId: '1893488400000' };
    await refused('bankfeed', data);
    expect(await ownerOutboxJob(data)).toBeUndefined();
    expect(await outboxCount()).toBe(before);
  });

  it('(3) the same reviewResolved on notify and notify-fulfillment: exactly one outbox message', async () => {
    const before = await outboxCount();
    const data: AlertJob = {
      kind: 'OWNER_ALERT',
      alert: 'reviewResolved',
      refId: `${cuid()}_${cuid()}`,
    };
    expect(await deliver('api', data)).toBe('queued');
    expect(await deliver('fulfillment', data)).toBe('dropped-api-has-it');
    expect(await outboxCount()).toBe(before + 1);
    expect(await ownerOutboxJob(data)).toBeDefined();
  });

  it('(4) a fulfillment alert on notify-fulfillment: one outbox message, ordinary tier', async () => {
    const refId = `${cuid()}_${String(Date.now())}`;
    const data: AlertJob = { kind: 'OWNER_ALERT', alert: 'fragmentSessionDead', refId };
    expect(await deliver('fulfillment', data)).toBe('queued');
    const sent = await ownerOutboxJob(data);
    expect(sent?.data).toMatchObject({ chatId: OWNER_CHAT });
    expect(sent?.opts.priority).toBe(TG_OUTBOX_PRIORITY.normal);
  });

  // Audit M-1 through the real wiring: the queue a critical alert came from sets its tier.
  it('(5) a critical alert: the api tier from notify, one tier lower from notify-bankfeed', async () => {
    const fromApi: AlertJob = { kind: 'OWNER_ALERT', alert: 'needsReview', refId: cuid() };
    const fromWorker: AlertJob = {
      kind: 'OWNER_ALERT',
      alert: 'foreignChat',
      refId: alertRef.foreignChat('HUMO_BOT', new Date()),
    };
    // The api's hourly count of row-less alerts (round 5, item 7) outlives a run in Redis DB 15;
    // clear this hour's, so repeated runs in one hour never reach the cap.
    const hour = Math.floor(Date.now() / 3_600_000);
    await moduleRef
      .get(RedisService)
      .client.del(
        notifyCapKey('bankfeed', 'foreignChat', hour),
        notifyCapKey('bankfeed', 'foreignChat', hour + 1),
      );
    expect(await deliver('api', fromApi)).toBe('queued');
    expect(await deliver('bankfeed', fromWorker)).toBe('queued');
    expect((await ownerOutboxJob(fromApi))?.opts.priority).toBe(TG_OUTBOX_PRIORITY.critical);
    expect((await ownerOutboxJob(fromWorker))?.opts.priority).toBe(
      TG_OUTBOX_PRIORITY.workerCritical,
    );
  });

  // Round 3 (audit L-1, L-2): rows are read for real.
  it('(6) a worker alert about a row that does not exist fails; a malformed refId fails', async () => {
    const before = await outboxCount();
    await refused('fulfillment', { kind: 'OWNER_ALERT', alert: 'tonBounced', refId: cuid() });
    await refused('fulfillment', { kind: 'OWNER_ALERT', alert: 'tonBounced', refId: 'not_a_row' });
    await refused('bankfeed', { kind: 'TOPUP_CREDITED', refId: cuid() });
    expect(await outboxCount()).toBe(before);
  });

  // CR #1 (round 4): the database fails for a while (here 8 reads in a row: with the production wait
  // of 15-30 s that is 2-4 minutes, beyond the 5 attempts of 2 s backoff that once lost the alert);
  // the last-resort alert still arrives, and no attempt was spent on the outage.
  it('(7) messageStuck while the database is down: deferred, then delivered, attempts untouched', async () => {
    const message = await insertMessage(prisma.client, null, 0n, { parseStatus: 'REJECTED' });
    const facts = moduleRef.get(NotifyWorkerFactsRepository);
    const real = facts.exists.bind(facts);
    let failures = 0;
    const spy = jest.spyOn(facts, 'exists').mockImplementation((table, id) => {
      if (failures >= 8) return real(table, id);
      failures += 1;
      // An infrastructure error as Prisma raises it (P1017, the server closed the connection): only
      // such errors are waited out (CR #1, round 5); a plain Error would fail the ordinary way.
      return Promise.reject(
        Object.assign(new Error('Server has closed the connection.'), {
          name: 'PrismaClientKnownRequestError',
          code: 'P1017',
        }),
      );
    });
    try {
      const data: AlertJob = { kind: 'OWNER_ALERT', alert: 'messageStuck', refId: message.id };
      expect(await deliver('bankfeed', data)).toBe('queued');
      expect(failures).toBe(8);
      const job = await producers.bankfeed.getJob(notifyJobId(data));
      expect(job?.attemptsMade).toBe(1);
      expect(await ownerOutboxJob(data)).toBeDefined();
    } finally {
      spy.mockRestore();
    }
  });

  // CR #4 (round 4): the api bounds the failed sets of the worker queues itself (7 days).
  it('(8) the failed-set sweep removes refused jobs older than 7 days and keeps newer ones', async () => {
    const old: AlertJob = { kind: 'OWNER_ALERT', alert: 'workerDown', refId: '1893488400001' };
    const fresh: AlertJob = { kind: 'OWNER_ALERT', alert: 'workerDown', refId: '1893488400002' };
    await refused('fulfillment', old);
    await refused('fulfillment', fresh);
    const queue = producers.fulfillment;
    const client = moduleRef.get(RedisService).client;
    const eightDaysAgo = Date.now() - 8 * 24 * 3_600_000;
    await client.zadd(queue.toKey('failed'), eightDaysAgo, notifyJobId(old));
    await moduleRef.get(NotifyFailedSweeper).sweep();
    expect(await queue.getJob(notifyJobId(old))).toBeUndefined();
    expect(await queue.getJobState(notifyJobId(fresh))).toBe('failed');
  });
});
