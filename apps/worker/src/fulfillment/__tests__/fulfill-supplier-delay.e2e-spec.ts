import { randomBytes } from 'node:crypto';
import { Queue, QueueEvents, Worker, type Job } from 'bullmq';
import { buildE2eEnv } from '../../config/__tests__/e2e-env';
import type { FulfillEnqueuer } from '../fulfill-enqueuer';
import { FulfillOrderProcessor } from '../fulfill-order.processor';
import type { FulfillOrderService, RunOutcome } from '../fulfill-order.service';

// D-108 on real BullMQ (a throw-away queue, one consumer as in production): an order still with a
// slow supplier gives the consumer back, the next order runs at once, and the SAME job comes back by
// itself. No retry is used up and neither `failed` nor `completed` fires for the wait.

const SLOW = 'cm9orderid000000000000001';
const FAST = 'cm9orderid000000000000002';
const connection = { url: buildE2eEnv().REDIS_URL };
const name = `fulfill-delay-e2e-${randomBytes(6).toString('hex')}`;

it('the waiting order does not block the queue and is looked at again by the same job', async () => {
  const runs: string[] = [];
  const run = (orderId: string): Promise<RunOutcome> => {
    runs.push(orderId);
    const again = runs.filter((id) => id === orderId).length > 1;
    return Promise.resolve(orderId === SLOW && !again ? { waitMs: 1_000 } : 'DONE');
  };
  const processor = new FulfillOrderProcessor(
    { run } as unknown as FulfillOrderService,
    {} as FulfillEnqueuer,
  );
  processor['logger'].log = jest.fn();
  const queue = new Queue(name, { connection });
  const events = new QueueEvents(name, { connection });
  await events.waitUntilReady();
  const failed = jest.fn();
  const options = { attempts: 5 };
  const slow = await queue.add('run', { orderId: SLOW }, { ...options, jobId: SLOW });
  const fast = await queue.add('run', { orderId: FAST }, { ...options, jobId: FAST });
  const worker = new Worker(name, (job: Job, token?: string) => processor.process(job, token), {
    connection,
    concurrency: 1,
  });
  worker.on('failed', failed);
  try {
    await expect(fast.waitUntilFinished(events, 10_000)).resolves.toBe('DONE');
    expect(runs).toEqual([SLOW, FAST]);
    expect(await slow.getState()).toBe('delayed');
    await expect(slow.waitUntilFinished(events, 10_000)).resolves.toBe('DONE');
    expect(runs).toEqual([SLOW, FAST, SLOW]);
    expect(failed).not.toHaveBeenCalled();
    const ended = await queue.getJob(SLOW);
    // The one finished run; the wait before it was not counted.
    expect(ended?.attemptsMade).toBe(1);
  } finally {
    await worker.close();
    await events.close();
    await queue.obliterate({ force: true });
    await queue.close();
  }
});
