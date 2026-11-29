import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { jobLookup } from '../notify.worker';

// P11-S6 variant E against real Redis: the "api queue wins" check reads the api's notify queue
// through its BullMQ Worker (Job.fromId), in any state, finished jobs included. Private queue.

const env = buildE2eEnv();
const name = `notify-lookup-e2e-${randomUUID()}`;
const connection = { url: env.REDIS_URL, maxRetriesPerRequest: null };
const queue = new Queue(name, { connection });
const events = new QueueEvents(name, { connection });
// Not started: only its normal connection is used for the lookup, as NotifyWorker's api Worker.
const reader = new Worker(name, null, { connection, autorun: false });

afterAll(async () => {
  await queue.obliterate({ force: true });
  await Promise.all([queue.close(), events.close(), reader.close()]);
});

describe('jobLookup (api notify queue, real Redis)', () => {
  it('finds a waiting job and a completed one by id, never an unknown id', async () => {
    const lookup = jobLookup(reader);
    await events.waitUntilReady();
    const id = `order-${randomUUID().replaceAll('-', '')}-delivered`;
    const job = await queue.add(
      'notify',
      { kind: 'ORDER_DELIVERED', refId: 'o1' },
      { jobId: id, removeOnComplete: { age: 3600, count: 10 } },
    );
    expect(await lookup(id)).toBe(true);
    expect(await lookup(`${id}x`)).toBe(false);

    const runner = new Worker(name, () => Promise.resolve('done'), { connection });
    try {
      await job.waitUntilFinished(events, 10_000);
    } finally {
      await runner.close();
    }
    expect(await (await queue.getJob(id))?.isCompleted()).toBe(true);
    // A finished job is kept (removeOnComplete): still found, so a worker copy is dropped.
    expect(await lookup(id)).toBe(true);

    await queue.remove(id);
    expect(await lookup(id)).toBe(false);
  });
});
