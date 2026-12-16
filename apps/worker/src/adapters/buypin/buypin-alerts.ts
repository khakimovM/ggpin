import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  NOTIFY_JOB_NAME,
  QUEUES,
  describeErrorForLog,
  notifyJobId,
  notifyJobSchema,
  type SupplierAlertKind,
} from '@repo/shared';
import { LISTENER_TIMEOUTS, withTimeout } from '../../bank-feed/client/listener-timeouts';
import type { NoticeQueue } from '../../ton/ton-notifier';

/**
 * Queues the supplier alerts (shared supplier-alerts.ts) on the fulfillment notify queue. The refId
 * carries the cause and its hour or day, so BullMQ drops a repeat of a second replica or a restart.
 * Bounded: without Redis BullMQ waits forever, and the health look and the shutdown wait for us.
 * Never throws: the supplier is DOWN either way; a lost alert is logged and sent again later.
 */
@Injectable()
export class BuypinAlerts {
  private readonly logger = new Logger(BuypinAlerts.name);

  constructor(@InjectQueue(QUEUES.NOTIFY_FULFILLMENT) private readonly queue: NoticeQueue) {}

  /** True when the alert is on the queue. */
  async raise(alert: SupplierAlertKind, refId: string): Promise<boolean> {
    const parsed = notifyJobSchema.safeParse({ kind: 'OWNER_ALERT', alert, refId });
    if (!parsed.success) {
      this.logger.error(`${alert} has an invalid id: not queued`);
      return false;
    }
    try {
      const added = this.queue.add(NOTIFY_JOB_NAME, parsed.data, {
        jobId: notifyJobId(parsed.data),
      });
      await withTimeout(added, LISTENER_TIMEOUTS.alertMs, 'queueing the alert');
      return true;
    } catch (error) {
      this.logger.error(`${alert} not queued: ${describeErrorForLog(error)}`);
      return false;
    }
  }
}
