import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { QUEUE_JOB_DEFAULTS, QUEUES } from '@repo/shared';
import { Queue } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../config/config.module';
import { NOTIFY_QUEUE_NAMES, type NotifyQueueNames } from './notify.worker';

/** How long a failed job of a worker role's notify queue is kept (the producers' own policy). */
export const NOTIFY_FAILED_KEEP_MS = QUEUE_JOB_DEFAULTS[QUEUES.NOTIFY].removeOnFail.age * 1000;
/** Jobs removed per `clean` call; a full batch is followed by another, at most MAX_BATCHES. */
export const NOTIFY_FAILED_SWEEP_BATCH = 5_000;
const MAX_BATCHES = 10;
const SWEEP_EVERY_MS = 60 * 60_000;

/**
 * P11-S6 CR #4 (round 4): the failed sets of the two worker roles' notify queues are bounded by the
 * api, not only by the options a producer put on its jobs (a worker role chooses its own
 * `removeOnFail`, and a refused job of a flood stays failed). Once at boot and every hour,
 * `clean(7 days, 5000, 'failed')` per queue, again while a batch comes back full (at most ten).
 * The api's Worker of each queue also carries the producers' `removeOnFail` as its own fallback
 * (NotifyWorker). A plain unref'd timer like RecipientJobSweeper: a repeatable job would be the
 * queue's own to run. Off with the bot off, like NotifyWorker. A failure is a warning with the
 * error's class name only; the next hour tries again; several replicas at once are harmless.
 */
@Injectable()
export class NotifyFailedSweeper implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Notify');
  private queues: Queue[] = [];
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(NOTIFY_QUEUE_NAMES) private readonly names: NotifyQueueNames,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.TELEGRAM_BOT_MODE === 'off') return;
    this.queues = [this.names.fulfillment, this.names.bankfeed].map(
      (name) => new Queue(name, { connection: { url: this.config.REDIS_URL } }),
    );
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    await this.inFlight;
    await Promise.all(this.queues.map((queue) => queue.close()));
  }

  /** One sweep of both queues (tests call it directly); concurrent calls share one run. */
  sweep(): Promise<void> {
    this.inFlight ??= this.sweepAll().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async sweepAll(): Promise<void> {
    for (const queue of this.queues) {
      try {
        for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
          const removed = await queue.clean(
            NOTIFY_FAILED_KEEP_MS,
            NOTIFY_FAILED_SWEEP_BATCH,
            'failed',
          );
          if (removed.length < NOTIFY_FAILED_SWEEP_BATCH) break;
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : 'unknown';
        this.logger.warn(`failed-set sweep of ${queue.name} failed: ${name}`);
      }
    }
  }
}
