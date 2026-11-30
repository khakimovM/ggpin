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

/** The refId of one cause on one UTC day (the day index of EPISODE_PERIOD_MS.abandoned). */
export function adapterDownRef(cause: LatchCause, nowMs: number): string {
  return `${cause}_${String(Math.floor(nowMs / EPISODE_PERIOD_MS.abandoned))}`;
}

@Injectable()
export class FragmentAlerts {
  private readonly logger = new Logger(FragmentAlerts.name);

  constructor(@InjectQueue(QUEUES.NOTIFY_FULFILLMENT) private readonly queue: NoticeQueue) {}

  async adapterDown(cause: LatchCause, nowMs: number = Date.now()): Promise<void> {
    const job: NotifyJob = {
      kind: 'OWNER_ALERT',
      alert: 'fragmentAdapterDown',
      refId: adapterDownRef(cause, nowMs),
    };
    const parsed = notifyJobSchema.safeParse(job);
    if (!parsed.success) {
      this.logger.error('fragmentAdapterDown has an invalid id: not queued');
      return;
    }
    try {
      await this.queue.add(NOTIFY_JOB_NAME, parsed.data, { jobId: notifyJobId(parsed.data) });
    } catch (error) {
      this.logger.error(`fragmentAdapterDown not queued: ${describeErrorForLog(error)}`);
    }
  }
}
