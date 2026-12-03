import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  EPISODE_PERIOD_MS,
  NOTIFY_JOB_NAME,
  QUEUES,
  describeErrorForLog,
  notifyJobId,
  notifyJobSchema,
  type NotifyJob,
} from '@repo/shared';
import type { NoticeQueue } from '../../ton/ton-notifier';
import type { LatchCause } from './fragment-latch';

// `fragmentAdapterDown` (phase 5 S8 round 2): the real Fragment adapter's latch closed (an answer
// of a shape we do not know, or a payee outside FRAGMENT_PAY_ADDRESSES), so it is DOWN until a
// restart. Queued on `notify-fulfillment` (packages/shared notify-producers.ts lists it for the
// fulfillment role). The refId is `<cause>_<UTC day>` (notify-worker-refs.ts): one alert per cause
// and day — a second replica or a restart that closes the latch again the same day is dropped by
// BullMQ's job id, and the api renders it only while that day is current (± 1). The text prints
// nothing of the ref. A failure to queue is logged, never thrown (the adapter is DOWN either way).

/**
 * CR #6 (stage 2 fix): at most this many `fragmentConfirmFailed` alerts per UTC day and process.
 * Past it the owner already knows confirmReq is failing for everyone (no new key for a summary):
 * further orders are only counted in the log.
 */
export const CONFIRM_FAILED_ALERTS_PER_DAY = 5;

/** The refId of one cause on one UTC day (the day index of EPISODE_PERIOD_MS.abandoned). */
export function adapterDownRef(cause: LatchCause, nowMs: number): string {
  return `${cause}_${String(Math.floor(nowMs / EPISODE_PERIOD_MS.abandoned))}`;
}

@Injectable()
export class FragmentAlerts {
  private readonly logger = new Logger(FragmentAlerts.name);
  /** confirmFailed alerts queued on the current UTC day (CR #6). */
  private confirmDay = -1;
  private confirmCount = 0;

  constructor(@InjectQueue(QUEUES.NOTIFY_FULFILLMENT) private readonly queue: NoticeQueue) {}

  async adapterDown(cause: LatchCause, nowMs: number = Date.now()): Promise<void> {
    await this.queueAlert({
      kind: 'OWNER_ALERT',
      alert: 'fragmentAdapterDown',
      refId: adapterDownRef(cause, nowMs),
    });
  }

  /**
   * `fragmentConfirmFailed` (owner 2026-12-02, Q-3 B): confirmReq failed every try after the order
   * was DELIVERED. refId = the order: one alert per order (BullMQ job id).
   */
  async confirmFailed(orderId: string, nowMs: number = Date.now()): Promise<void> {
    const day = Math.floor(nowMs / EPISODE_PERIOD_MS.abandoned);
    if (day !== this.confirmDay) {
      this.confirmDay = day;
      this.confirmCount = 0;
    }
    this.confirmCount += 1;
    if (this.confirmCount > CONFIRM_FAILED_ALERTS_PER_DAY) {
      this.logger.error(
        `order ${orderId}: confirmReq failed; ${String(this.confirmCount)} today, the owner was told ` +
          `${String(CONFIRM_FAILED_ALERTS_PER_DAY)} times already`,
      );
      return;
    }
    await this.queueAlert({ kind: 'OWNER_ALERT', alert: 'fragmentConfirmFailed', refId: orderId });
  }

  /** Validated and queued under its stable job id; a failure is logged, never thrown. */
  private async queueAlert(job: NotifyJob): Promise<void> {
    const alert = job.kind === 'OWNER_ALERT' ? job.alert : job.kind;
    const parsed = notifyJobSchema.safeParse(job);
    if (!parsed.success) {
      this.logger.error(`${alert} has an invalid id: not queued`);
      return;
    }
    try {
      await this.queue.add(NOTIFY_JOB_NAME, parsed.data, { jobId: notifyJobId(parsed.data) });
    } catch (error) {
      this.logger.error(`${alert} not queued: ${describeErrorForLog(error)}`);
    }
  }
}
