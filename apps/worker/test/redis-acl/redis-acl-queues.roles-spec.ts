// P11-S6-B2 positive suite, queues (plan §8.2): every process runs the queues QUEUES_BY_PROCESS gives
// it under its own Redis ACL user, end to end with real BullMQ, and ACL LOG stays empty after each
// test. The map is the application's own (packages/shared/src/queues.ts): if the map and the ACL
// file drift apart, a test here (a queue the ACL lacks) or in the deny suite (a queue the ACL grants
// beyond the map) fails.
import type { Redis } from 'ioredis';
import {
  QUEUE_NAMES,
  QUEUE_PROCESSES,
  QUEUES_BY_PROCESS,
  queuesOfProcess,
  type QueueName,
  type QueueProcess,
} from '@repo/shared';
import {
  USER_OF_PROCESS,
  aclLog,
  client,
  closeClients,
  describeLog,
  resetAclLog,
} from './acl-client';
import {
  closeBull,
  emitted,
  jobId,
  nextEvent,
  openQueue,
  queueEventsAs,
  workerAs,
} from './bull-roles';

let ops: Redis;
beforeAll(() => {
  ops = client('ops');
});
afterAll(async () => {
  await closeClients();
});
beforeEach(async () => {
  await resetAclLog(ops);
});
// Every BullMQ connection is closed first (closing sends commands too), then nothing may have
// been denied: this also catches a hidden command a role needs (INFO, CLIENT SETINFO, ...).
afterEach(async () => {
  const errors = [...emitted];
  await closeBull();
  expect(errors).toEqual([]);
  expect(describeLog(await aclLog(ops))).toEqual([]);
});

const producersOf = (q: QueueName): QueueProcess[] =>
  QUEUE_PROCESSES.filter((p) => QUEUES_BY_PROCESS[p].produces.includes(q));
const consumersOf = (q: QueueName): QueueProcess[] =>
  QUEUE_PROCESSES.filter((p) => QUEUES_BY_PROCESS[p].consumes.includes(q));

describe.each(QUEUE_PROCESSES)('process %s opens every queue of its role', (process) => {
  it.each([...queuesOfProcess(process)])('opens %s (meta write) without a denial', async (name) => {
    const queue = await openQueue(name, USER_OF_PROCESS[process]);
    // The meta hash the open wrote is there (the library version BullMQ stores in it).
    expect((await queue.getMeta()).version).toMatch(/^bullmq:/);
  });
});

type Plan = { left: number };

/** add → consume → completed; retry by attempts; failed → manual retry; failed + clean; remove. */
async function cycle(
  name: QueueName,
  producer: QueueProcess,
  consumer: QueueProcess,
): Promise<void> {
  const pUser = USER_OF_PROCESS[producer];
  const cUser = USER_OF_PROCESS[consumer];
  const produce = await openQueue(name, pUser);
  const consume = await openQueue(name, cUser);
  const events = queueEventsAs(name, pUser);
  await events.waitUntilReady();
  const plans = new Map<string, Plan>();
  const worker = workerAs<{ n: number }>(name, cUser, (job) => {
    const plan = job.id === undefined ? undefined : plans.get(job.id);
    if (plan && plan.left > 0) {
      plan.left -= 1;
      return Promise.reject(new Error('acl-test planned failure'));
    }
    return Promise.resolve({ done: job.data.n });
  });
  await worker.waitUntilReady();

  // 1. Happy path; the producer reads the result back as the api does (QueueEvents, getJobState).
  const okId = jobId('ok');
  const ok = await produce.add('acl', { n: 1 }, { jobId: okId });
  const okDone = nextEvent(worker, 'completed', okId);
  expect(await ok.waitUntilFinished(events, 10_000)).toEqual({ done: 1 });
  await okDone;
  expect(await produce.getJobState(okId)).toBe('completed');
  expect((await produce.getJobs(['completed'], 0, 100)).map((j) => j.id)).toContain(okId);

  // 2. One failure, then BullMQ's own retry (attempts) completes it.
  const flakyId = jobId('flaky');
  plans.set(flakyId, { left: 1 });
  const flakyDone = nextEvent(worker, 'completed', flakyId);
  await produce.add(
    'acl',
    { n: 2 },
    { jobId: flakyId, attempts: 2, backoff: { type: 'fixed', delay: 50 } },
  );
  await flakyDone;
  expect(plans.get(flakyId)?.left).toBe(0);

  // 3. Failed for good, then retried by hand (admin retry path), then completed.
  const failId = jobId('fail');
  plans.set(failId, { left: 1 });
  const failed = nextEvent(worker, 'failed', failId);
  await produce.add('acl', { n: 3 }, { jobId: failId, attempts: 1 });
  await failed;
  expect(await consume.getJobState(failId)).toBe('failed');
  const retried = nextEvent(worker, 'completed', failId);
  const failedJob = await consume.getJob(failId);
  if (!failedJob) throw new Error('failed job vanished');
  await failedJob.retry('failed');
  await retried;

  // 4. A failed job and the completed ones are swept by the consumer (recipient-job-sweeper).
  const dropId = jobId('drop');
  plans.set(dropId, { left: 1 });
  const dropped = nextEvent(worker, 'failed', dropId);
  await produce.add('acl', { n: 4 }, { jobId: dropId, attempts: 1 });
  await dropped;
  expect(await consume.clean(0, 1_000, 'failed')).toContain(dropId);
  expect(await consume.clean(0, 1_000, 'completed')).toEqual(
    expect.arrayContaining([okId, flakyId, failId]),
  );
  expect(await produce.getJob(okId)).toBeUndefined();

  // 5. A delayed job the producer withdraws again (the api removes an unanswered check).
  const laterId = jobId('later');
  const later = await produce.add('acl', { n: 5 }, { jobId: laterId, delay: 60_000 });
  expect(await produce.getJobState(laterId)).toBe('delayed');
  await later.remove();
  expect(await produce.getJob(laterId)).toBeUndefined();
}

describe.each([...QUEUE_NAMES])('queue %s end to end with the roles of the map', (name) => {
  const pairs = producersOf(name).flatMap((p) => consumersOf(name).map((c) => [p, c] as const));

  it('has a producer and a consumer in QUEUES_BY_PROCESS', () => {
    expect(producersOf(name).length).toBeGreaterThan(0);
    expect(consumersOf(name).length).toBeGreaterThan(0);
  });

  it.each(pairs)('%s produces, %s consumes: complete, retry, fail, clean, remove', async (p, c) => {
    await cycle(name, p, c);
  });
});

// Cron-driven queues: the producing process upserts a job scheduler (price-sync.scheduler.ts and
// the bankfeed schedulers), its own Worker runs the produced job, then the scheduler is removed.
describe.each(QUEUE_PROCESSES)('process %s job schedulers on its own queues', (process) => {
  const own = QUEUES_BY_PROCESS[process].produces.filter((q) =>
    QUEUES_BY_PROCESS[process].consumes.includes(q),
  );
  it.each(own)('upsert → run → remove on %s', async (name) => {
    const user = USER_OF_PROCESS[process];
    const queue = await openQueue(name, user);
    const ran = new Promise<string>((resolve) => {
      const worker = workerAs(name, user, (job) => Promise.resolve(job.name));
      worker.on('completed', (job) => {
        if (job.name === 'acl-scheduled') resolve(job.name);
      });
    });
    const schedulerId = jobId('sched');
    await queue.upsertJobScheduler(
      schedulerId,
      { every: 300 },
      { name: 'acl-scheduled', data: {} },
    );
    expect(await ran).toBe('acl-scheduled');
    expect(await queue.removeJobScheduler(schedulerId)).toBe(true);
    expect(await queue.getJobScheduler(schedulerId)).toBeUndefined();
    await queue.obliterate({ force: true });
  });
});
