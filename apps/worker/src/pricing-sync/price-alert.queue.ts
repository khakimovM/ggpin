import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  NOTIFY_JOB_NAME,
  QUEUES,
  describeErrorForLog,
  notifyJobId,
  notifyJobSchema,
  priceAlertRef,
  type PriceAlertCause,
  type PriceAlertScope,
} from '@repo/shared';
import type { NoticeQueue } from '../ton/ton-notifier';

/** What the live price sync calls when it refuses to write (unit tests pass a plain fake). */
export interface PriceAlerts {
  refused(scope: PriceAlertScope, cause: PriceAlertCause, now: Date): Promise<void>;
}

export const PRICE_ALERTS = Symbol('PRICE_ALERTS');

/**
 * Queues `priceSourceRefused` (K1/K2) on the fulfillment notify queue. The refId is
 * `<scope>_<cause>_<hour>` and the job id is built from it, so BullMQ keeps one job per scope,
 * cause and hour: a source that stays broken is named again once an hour, never once per run.
 * Never throws: the refusal itself (nothing written) is what protects the prices; a lost alert is
 * logged here and the next run (PRICE_SYNC_EVERY_MS) queues it again.
 */
@Injectable()
export class PriceAlertQueue implements PriceAlerts {
  private readonly logger = new Logger(PriceAlertQueue.name);

  constructor(@InjectQueue(QUEUES.NOTIFY_FULFILLMENT) private readonly queue: NoticeQueue) {}

  async refused(scope: PriceAlertScope, cause: PriceAlertCause, now: Date): Promise<void> {
    const parsed = notifyJobSchema.safeParse({
      kind: 'OWNER_ALERT',
      alert: 'priceSourceRefused',
      refId: priceAlertRef(scope, cause, now.getTime()),
    });
    if (!parsed.success) {
      this.logger.error(`priceSourceRefused ${scope}/${cause} has an invalid id: not queued`);
      return;
    }
    try {
      await this.queue.add(NOTIFY_JOB_NAME, parsed.data, { jobId: notifyJobId(parsed.data) });
    } catch (error) {
      this.logger.error(
        `priceSourceRefused ${scope}/${cause} not queued: ${describeErrorForLog(error)}`,
      );
    }
  }
}
