// Customer notices a worker role queues (P11-S6 audit L-2, round 3): a top-up credited by the bank
// feed, an order delivered, refunded or put in review by fulfillment. The api renders such a job
// from a worker queue only when the row says it is fresh and of the right kind, so a compromised
// worker cannot replay a customer's old "top-up credited" or "order delivered" message, or tell a
// customer their order is in review while it is not. Jobs on the api's own queue are not checked.
// Pure: the api reads the row, this decides.
import type { NotifyJob } from './notify';
import { WORKER_ROW_CLOCK_SKEW_MS } from './notify-worker-audit';
import type { OrderStatus } from './order-state';

/** How old the event behind a worker-queued customer notice may be when the api renders it. */
export const WORKER_NOTICE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/** The only payment provider the bankfeed role credits. */
export const BANKFEED_PAYMENT_PROVIDER = 'P2P_CARD';

/** An order a worker may say is in review. */
export const WORKER_REVIEW_STATUSES: readonly OrderStatus[] = Object.freeze([
  'NEEDS_REVIEW',
  'HELD',
]);

export interface WorkerPaymentFacts {
  readonly provider: string;
  readonly confirmedAt: Date | null;
}

export interface WorkerOrderFacts {
  readonly status: OrderStatus;
  readonly deliveredAt: Date | null;
  /** The last write of the order (its last status change for a review). */
  readonly updatedAt: Date;
  /**
   * When the automatic REFUND ledger entry (refType ORDER, refId the order) was written, null when
   * there is none (SA L-6, round 4): append-only, so a later write of the order (which a worker role
   * may make) cannot make an old refund look fresh.
   */
  readonly refundedAt: Date | null;
}

type CustomerJob = Exclude<NotifyJob, { kind: 'OWNER_ALERT' }>;

/**
 * What the api does with a worker-queued customer notice (CR #3, round 4): `ok` renders it;
 * `stale` (the event is real but too old by now, or the order already left review: a race, a
 * backlog) is dropped quietly; `refused` (no such event: another provider, nothing delivered or
 * refunded, an event only the api queues, a row dated in the future) is a refusal.
 */
export type WorkerNoticeVerdict = 'ok' | 'stale' | 'refused';

function age(at: Date | null, nowMs: number): WorkerNoticeVerdict {
  if (at === null) return 'refused';
  const ageMs = nowMs - at.getTime();
  // SA L-3 (round 5): a row from the future (beyond the clock skew) is no late event but a forged
  // or broken one: refused, not dropped quietly. Only the past goes stale.
  if (!Number.isFinite(ageMs) || ageMs < -WORKER_ROW_CLOCK_SKEW_MS) return 'refused';
  return ageMs <= WORKER_NOTICE_MAX_AGE_MS ? 'ok' : 'stale';
}

/**
 * The verdict on a worker-queued customer notice (`facts`: the row the refId names, null when
 * there is none):
 * - TOPUP_CREDITED / TOPUP_LATE_CREDITED: a P2P_CARD payment confirmed at most 48 h ago;
 * - ORDER_DELIVERED: delivered at most 48 h ago;
 * - REFERRAL_BONUS (phase 10): the same, about the delivered order whose reward it announces (the
 *   api renders it only from that order's OrderReward row, so no reward means no text);
 * - ORDER_REFUNDED: its REFUND ledger entry written at most 48 h ago (not the order's updatedAt);
 * - ORDER_REVIEW: NEEDS_REVIEW or HELD, last written at most 48 h ago;
 * - ORDER_ACCEPTED, the admin outcomes (CANCELLED, REFUNDED_AFTER_DELIVERY, PARTIAL_REFUND) and
 *   BONUS_REDEEMED: never (only the api queues them).
 */
export function workerNoticeVerdict(
  job: CustomerJob,
  facts: WorkerPaymentFacts | WorkerOrderFacts | null,
  nowMs: number,
): WorkerNoticeVerdict {
  if (facts === null) return 'refused';
  switch (job.kind) {
    case 'TOPUP_CREDITED':
    case 'TOPUP_LATE_CREDITED':
      return 'provider' in facts && facts.provider === BANKFEED_PAYMENT_PROVIDER
        ? age(facts.confirmedAt, nowMs)
        : 'refused';
    case 'ORDER_DELIVERED':
    case 'REFERRAL_BONUS':
      return 'status' in facts ? age(facts.deliveredAt, nowMs) : 'refused';
    case 'ORDER_REFUNDED':
      return 'status' in facts ? age(facts.refundedAt, nowMs) : 'refused';
    case 'ORDER_REVIEW':
      if (!('status' in facts)) return 'refused';
      return WORKER_REVIEW_STATUSES.includes(facts.status) ? age(facts.updatedAt, nowMs) : 'stale';
    // Only the api queues these: the checkout and the admin order outcomes (p9 S10h).
    case 'ORDER_ACCEPTED':
    case 'ORDER_CANCELLED':
    case 'ORDER_REFUNDED_AFTER_DELIVERY':
    case 'ORDER_PARTIAL_REFUND':
    case 'BONUS_REDEEMED':
      return 'refused';
  }
}

/** True when a worker-queued customer notice may be rendered (workerNoticeVerdict is `ok`). */
export function workerNoticeOk(
  job: CustomerJob,
  facts: WorkerPaymentFacts | WorkerOrderFacts | null,
  nowMs: number,
): boolean {
  return workerNoticeVerdict(job, facts, nowMs) === 'ok';
}
