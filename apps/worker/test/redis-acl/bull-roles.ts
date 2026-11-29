// BullMQ as each role opens it in the apps (P11-S6-B2): the same connection options as
// apiBullOptions / workerBullOptions and the same per-queue defaults and stream options as the
// QueueModules, so a denial here is a denial in production.
import { Queue, QueueEvents, Worker, type Job, type Processor } from 'bullmq';
import { QUEUE_JOB_DEFAULTS, queueStreamOptions, type QueueName } from '@repo/shared';
import { connectionOf, type RoleUser } from './acl-client';

type Closable = { close(): Promise<void> };
const opened: Closable[] = [];

/** Errors a Queue or Worker emitted (BullMQ swallows a failed meta write into 'error'). */
export const emitted: string[] = [];

function track<T extends Closable & { on(event: 'error', fn: (e: Error) => void): unknown }>(
  item: T,
  label: string,
): T {
  item.on('error', (e: Error) => emitted.push(`${label}: ${e.message}`));
  opened.push(item);
  return item;
}

/** A Queue as the role's QueueModule registers it (api: producer-only, offline queue off). */
export function queueAs(name: QueueName, user: RoleUser): Queue {
  const connection =
    user === 'api'
      ? connectionOf(user, { enableOfflineQueue: false })
      : connectionOf(user, { maxRetriesPerRequest: null });
  return track(
    new Queue(name, {
      connection,
      defaultJobOptions: QUEUE_JOB_DEFAULTS[name],
      ...queueStreamOptions(name),
    }),
    `queue ${name} as ${user}`,
  );
}

export function queueEventsAs(name: QueueName, user: RoleUser): QueueEvents {
  return track(
    new QueueEvents(name, { connection: connectionOf(user, { maxRetriesPerRequest: null }) }),
    `events ${name} as ${user}`,
  );
}

export function workerAs<T>(name: QueueName, user: RoleUser, processor: Processor<T>): Worker<T> {
  return track(
    new Worker<T>(name, processor, {
      connection: connectionOf(user, { maxRetriesPerRequest: null }),
      concurrency: 1,
    }),
    `worker ${name} as ${user}`,
  );
}

/** Resolves with the job once `worker` emits `event` for `jobId` (rejects after 10 s). */
export function nextEvent<T>(
  worker: Worker<T>,
  event: 'completed' | 'failed',
  jobId: string,
): Promise<Job<T>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} for ${jobId} in 10 s`)), 10_000);
    const listener = (job: Job<T> | undefined): void => {
      if (job?.id !== jobId) return;
      clearTimeout(timer);
      worker.off(event, listener);
      resolve(job);
    };
    worker.on(event, listener);
  });
}

/** Opens the queue and waits until its meta write (sent on open, queue.js) has been answered. */
export async function openQueue(name: QueueName, user: RoleUser): Promise<Queue> {
  const queue = queueAs(name, user);
  await queue.waitUntilReady();
  // Same connection, so this reply comes after the meta HSET's.
  await queue.getJobCounts();
  return queue;
}

export async function closeBull(): Promise<void> {
  const all = opened.splice(0).reverse();
  for (const item of all) await item.close().catch(() => undefined);
  emitted.splice(0);
}

let seq = 0;
/** Unique job ids per run (job ids are kept after completion by the queue defaults). */
export function jobId(label: string): string {
  seq += 1;
  return `acl-${label}-${process.pid}-${Date.now()}-${seq}`;
}
