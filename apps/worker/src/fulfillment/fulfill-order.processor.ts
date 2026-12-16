import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import {
  FULFILL_ORDER_LOCK_DURATION_MS,
  QUEUES,
  ResourceIdSchema,
  describeErrorForLog,
} from '@repo/shared';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { z } from 'zod';
import { FulfillEnqueuer } from './fulfill-enqueuer';
import {
  FULFILL_ORDER_CONCURRENCY,
  FulfillLanes,
  LANE_BUSY_WAIT_MS,
  type FulfillLane,
} from './fulfill-lanes';
import { FulfillOrderService, type RunOutcome } from './fulfill-order.service';
import { isFinalAttempt } from './fulfill-steps';

/** `fulfill-order` payload: the order id only (also the jobId); the order row is the truth. */
export const fulfillOrderJobSchema = z.strictObject({ orderId: ResourceIdSchema });

// `finishedOn` is typed number | undefined, but Job.retry() sets it to null (bullmq job.js).
// `returnvalue` is what process() returned (a completed job): a RunOutcome.
type JobLike = Pick<Job, 'id' | 'data' | 'attemptsMade' | 'opts'> & {
  readonly finishedOn?: number | null;
  readonly returnvalue?: unknown;
  readonly moveToDelayed?: Job['moveToDelayed'];
};

/**
 * BullMQ will not run this job again: `finishedOn` is set by moveToFailed exactly when no retry
 * follows (the last attempt, an UnrecoverableError, or a job stalled more than maxStalledCount,
 * which BullMQ fails without calling process()); the attempt count is the fallback.
 */
export function isFailedForGood(job: JobLike): boolean {
  return typeof job.finishedOn === 'number' || job.attemptsMade >= (job.opts.attempts ?? 1);
}

/**
 * Consumer of `fulfill-order` (jobId = orderId; 5 attempts, exponential 5 s: queues.ts). Thin: the
 * run is FulfillOrderService's. Two slots (fulfill-lanes.ts): payouts of the one hot wallet stay
 * strictly one at a time, and a game order beside them never keeps them waiting; a game order that
 * finds its lane taken, and any run not begun when the process stops, is delayed like one that waits
 * for its supplier (no job attempt is used). `lockDuration` is the
 * shared FULFILL_ORDER_LOCK_DURATION_MS (its comment explains why it need not cover the TON wait).
 *
 * End of run (docs/06 "Phase 5 majburiy talablari", safeguard 1): once BullMQ has marked the job
 * finished (completed or failed), the order's status is read again; still QUEUED (released from
 * HELD while this job ran, its enqueue dropped as `keep`) -> enqueued again through the worker's
 * enqueuer. Only now can a new job take the id: during `process` the job is still active.
 * Not after a run that ended BUSY (S9d fix F1): its last retry never took the order, so whoever
 * holds the lease decides it. A live run carries the QUEUED order on itself, and its own end-of-run
 * re-check follows when its job completes; a stalled duplicate's holder may never fire that
 * `completed` event, and then the order is the stale step's (job-less and unchanged for
 * ORDER_STALE_AFTER_MS: 10 to 20 minutes with the 10-minute tick). A poisoned lease would only make
 * the new job meet BUSY again, for ever, and keep a job alive that hides the lease. Left job-less, the order is the reconciler's: queued
 * again once the lease is gone (stale step), or the owner's alert while it stays (lock step).
 * An order a slow supplier is still working on (D-108): the run ends with a wait and the SAME job is
 * moved to `delayed`, so the one consumer goes on with the other orders. BullMQ counts no attempt
 * for it and fires neither `completed` nor `failed`; the job keeps its id, so the reconciler and
 * every enqueue still see it, and one that Redis lost is queued again by the stale step.
 * A job that failed FOR GOOD (CR M1) is settled instead: its order never stays silent
 * (FulfillOrderService.settleAbandoned, fulfill-settle.ts).
 * Logs carry the order id and an error description only (describeErrorForLog), never secrets.
 */
@Processor(QUEUES.FULFILL_ORDER, {
  concurrency: FULFILL_ORDER_CONCURRENCY,
  lockDuration: FULFILL_ORDER_LOCK_DURATION_MS,
})
export class FulfillOrderProcessor extends WorkerHost {
  private readonly logger = new Logger(FulfillOrderProcessor.name);

  constructor(
    private readonly service: FulfillOrderService,
    private readonly enqueuer: FulfillEnqueuer,
    private readonly lanes: FulfillLanes = new FulfillLanes(),
  ) {
    super();
  }

  async process(job: JobLike, token?: string): Promise<RunOutcome> {
    const parsed = fulfillOrderJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('invalid fulfill-order payload');
    const { orderId } = parsed.data;
    const finalAttempt = isFinalAttempt(job.attemptsMade, job.opts.attempts);
    let outcome: RunOutcome | null;
    try {
      const run = () => this.service.run(orderId, { finalAttempt });
      const lane = await this.laneOf(orderId);
      outcome = await (lane === 'PAYOUT' ? this.lanes.payout(run) : this.lanes.supplier(run));
    } catch (error) {
      const attempt = String(job.attemptsMade + 1);
      this.logger.warn(
        `fulfill-order ${orderId}: attempt ${attempt} failed: ${describeErrorForLog(error)}`,
      );
      throw error;
    }
    if (outcome === null) return this.delay(job, token, LANE_BUSY_WAIT_MS);
    if (typeof outcome === 'object') {
      const waitMs = String(outcome.waitMs);
      this.logger.log(`fulfill-order ${orderId}: with the supplier, next look in ${waitMs} ms`);
      return this.delay(job, token, outcome.waitMs);
    }
    this.logger.log(`fulfill-order ${orderId}: ${outcome}`);
    return outcome;
  }

  /** An order whose lane cannot be read runs as before the lanes: its run meets the same database. */
  private async laneOf(orderId: string): Promise<FulfillLane> {
    try {
      return await this.service.laneOf(orderId);
    } catch (error) {
      this.logger.warn(`fulfill-order ${orderId}: lane not read: ${describeErrorForLog(error)}`);
      return 'PAYOUT';
    }
  }

  /** Always throws: DelayedError tells BullMQ that the job was moved and is not finished. */
  private async delay(job: JobLike, token: string | undefined, waitMs: number): Promise<never> {
    if (job.moveToDelayed === undefined) throw new Error('the job cannot be delayed');
    await job.moveToDelayed(Date.now() + waitMs, token);
    throw new DelayedError();
  }

  @OnWorkerEvent('completed')
  onCompleted(job: JobLike): Promise<void> {
    return this.requeueIfQueued(job);
  }

  @OnWorkerEvent('failed')
  async onFailed(job: JobLike | undefined): Promise<void> {
    if (job === undefined) return;
    if (!isFailedForGood(job)) return this.requeueIfQueued(job);
    const parsed = fulfillOrderJobSchema.safeParse(job.data);
    if (!parsed.success) return;
    const outcome = await this.service.settleAbandoned(parsed.data.orderId);
    this.logger.warn(`fulfill-order ${parsed.data.orderId}: failed for good, settled: ${outcome}`);
  }

  /** Safeguard 1; never throws (an event handler error would be unhandled). */
  async requeueIfQueued(job: JobLike): Promise<void> {
    const parsed = fulfillOrderJobSchema.safeParse(job.data);
    if (!parsed.success) return;
    if (job.returnvalue === 'BUSY') return; // F1: the lease's holder decides (see the class doc)
    const { orderId } = parsed.data;
    try {
      if ((await this.service.statusOf(orderId)) !== 'QUEUED') return;
      const action = await this.enqueuer.enqueue(orderId);
      this.logger.log(`fulfill-order ${orderId}: still QUEUED after the run, enqueue ${action}`);
    } catch (error) {
      // The reconcile sweep (safeguard 2, S9) re-queues a QUEUED order without a job.
      this.logger.error(
        `fulfill-order ${orderId}: end-of-run re-check failed: ${describeErrorForLog(error)}`,
      );
    }
  }
}
