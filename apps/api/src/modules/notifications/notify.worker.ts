import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import {
  QUEUE_JOB_DEFAULTS,
  QUEUES,
  scrubSecretsInText,
  type WorkerNotifyProducer,
} from '@repo/shared';
import { Job, Worker, type Processor } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../config/config.module';
import {
  NOTIFY_DEFER_TIMING,
  runDeferringInfraErrors,
  type NotifyDeferTiming,
} from './notify-defer';
import { NotifyApiKeysRepository } from './notify-api-keys.repository';
import { NotifyRouter, type ApiNotifyLookup } from './notify-router';

/** The three notify queues the api consumes (P11-S6, Q2 = B). */
export interface NotifyQueueNames {
  /** The api's own producers (watchdogs, admin effects, purchases...). */
  readonly api: string;
  readonly fulfillment: string;
  readonly bankfeed: string;
}

/** Bound to NOTIFY_QUEUE_OF (shared); e2e binds private queue names. */
export const NOTIFY_QUEUE_NAMES = Symbol('NOTIFY_QUEUE_NAMES');

/** The api's own queue runs up to this many jobs at once. */
export const NOTIFY_CONCURRENCY = 5;
/**
 * Each worker role's queue runs up to this many (P11-S6 CR #6): a flood there cannot take more of
 * the database and the outbox than the api's own alerts.
 */
export const NOTIFY_WORKER_CONCURRENCY = 2;

const WORKER_PRODUCERS: readonly WorkerNotifyProducer[] = ['fulfillment', 'bankfeed'];

/**
 * True when the queue behind `queue` (the api's Worker; BullMQ's Job.fromId reads through the
 * Worker's normal connection, not the blocking one) holds a job with this id in any state:
 * waiting, active, delayed, completed or failed (finished ones are kept NOTIFY_DEDUPE_SEC / 7 days).
 */
export function jobLookup(queue: Worker): ApiNotifyLookup {
  return async (jobId) => (await Job.fromId(queue, jobId)) !== undefined;
}

/**
 * Owns the BullMQ Workers of the three notify queues, for the same reasons as TgOutboxWorker (their
 * own blocking connections with the offline queue on, private queue names in e2e, drained in
 * beforeApplicationShutdown while Prisma is still up). Each job goes through NotifyRouter: the
 * api's own queue straight to the consumer, a worker role's queue after its admission check.
 * A worker-queue job whose database or Redis connection fails waits the outage out without spending
 * an attempt (notify-defer.ts: infrastructure errors only, 48 h from the api's own first-seen
 * mark). Every Worker carries the notify queues' `removeOnFail` as its own
 * fallback (CR #4); NotifyFailedSweeper bounds the worker queues' failed sets as well.
 * Off when TELEGRAM_BOT_MODE=off: without a bot nothing could be sent, and the jobs wait in Redis
 * for a process that has one.
 */
@Injectable()
export class NotifyWorker implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Notify');
  private instances: Worker[] = [];
  private readonly lastError = new Map<string, string>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(NOTIFY_QUEUE_NAMES) private readonly names: NotifyQueueNames,
    private readonly router: NotifyRouter,
    @Inject(NOTIFY_DEFER_TIMING) private readonly deferTiming: NotifyDeferTiming,
    private readonly apiKeys: NotifyApiKeysRepository,
  ) {}

  get workers(): readonly Worker[] {
    return this.instances;
  }

  onApplicationBootstrap(): void {
    if (this.config.TELEGRAM_BOT_MODE === 'off') return;
    const noLookup: ApiNotifyLookup = () => Promise.resolve(false);
    const api = this.start(
      this.names.api,
      (job) => this.router.handle(job, 'api', noLookup),
      NOTIFY_CONCURRENCY,
    );
    const apiHasJob = jobLookup(api);
    for (const producer of WORKER_PRODUCERS) {
      const queue = this.names[producer];
      this.start(
        queue,
        (job, token) =>
          runDeferringInfraErrors(job, token, () => this.router.handle(job, producer, apiHasJob), {
            timing: this.deferTiming,
            firstDeferredAt: (jobId, nowMs) => this.apiKeys.firstDeferredAt(queue, jobId, nowMs),
            onDefer: (waitMs) => {
              this.logger.warn(
                `job=${JSON.stringify(job.id ?? '?')} outcome=deferred queue=${queue} waitMs=${String(waitMs)}`,
              );
            },
          }),
        NOTIFY_WORKER_CONCURRENCY,
      );
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    await Promise.all(this.instances.map((worker) => worker.close()));
  }

  private start(queueName: string, processor: Processor, concurrency: number): Worker {
    const worker = new Worker(queueName, processor, {
      connection: { url: this.config.REDIS_URL, maxRetriesPerRequest: null },
      concurrency,
      // Applies when a job carries no removeOnFail of its own (a producer's options win).
      removeOnFail: QUEUE_JOB_DEFAULTS[QUEUES.NOTIFY].removeOnFail,
    });
    worker.on('error', (error: Error) => {
      // ioredis messages can quote the connection URL (password), so scrub before logging.
      const message = scrubSecretsInText(error.message);
      if (message === this.lastError.get(queueName)) return;
      this.lastError.set(queueName, message);
      this.logger.warn(`worker error (${queueName}): ${message}`);
    });
    worker.on('ready', () => {
      this.lastError.delete(queueName);
    });
    this.instances.push(worker);
    return worker;
  }
}
