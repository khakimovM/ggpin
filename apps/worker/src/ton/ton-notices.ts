import {
  heldAlertRef,
  tonDailyLimitAlertRef,
  type FulfillmentNotifyAlert,
  type NotifyJob,
  type OrderStatus,
  type OrderStatusReason,
} from '@repo/shared';
import { isUnresolved, type PayoutState } from './ton-payout';

// What the TON module tells the customer and the owner (plan §5, S6 renders it). The notices are
// derived from the FINAL rows, not from the step that produced them, so a replay (a retried job,
// a second check of a settled transfer) produces the same notices again; their notify job ids are
// stable per event (notifyJobId), so a repeat is dropped by BullMQ and nobody hears twice.

export type TonNotice =
  | { readonly kind: 'ORDER_DELIVERED' | 'ORDER_REVIEW'; readonly orderId: string }
  | { readonly kind: 'ALERT'; readonly alert: FulfillmentNotifyAlert; readonly refId: string };

function alert(kind: FulfillmentNotifyAlert, refId: string): TonNotice {
  return { kind: 'ALERT', alert: kind, refId };
}

/** The notices one transfer's state calls for. */
export function tonNoticesFor(state: PayoutState): TonNotice[] {
  const notices: TonNotice[] = [];
  const orderId = state.orderId;
  if (
    orderId !== null &&
    state.orderStatus === 'DELIVERED' &&
    state.transferStatus === 'CONFIRMED'
  ) {
    notices.push({ kind: 'ORDER_DELIVERED', orderId });
  }
  if (orderId !== null && state.orderStatus === 'NEEDS_REVIEW') {
    notices.push({ kind: 'ORDER_REVIEW', orderId }, alert('needsReview', orderId));
  }
  // CRITICAL: the seqno was used by a message that is not ours (someone else may hold the key).
  if (state.transferStatus === 'CONSUMED_UNMATCHED') {
    notices.push(alert('tonSeqnoUnmatched', state.transferId));
  }
  // CRITICAL: the destination refused the payment and the value came back (docs/06 A1).
  if (state.transferStatus === 'BOUNCED') notices.push(alert('tonBounced', state.transferId));
  // CRITICAL: an expiry witness contradicted "not sent" (review m3). From the kept fact, not from
  // the look that saw it, so a lost enqueue is sent again by the next look (review RR2-4).
  if (state.witnessConflict) notices.push(witnessConflictNotice(state.transferId));
  // CRITICAL: the order went to review (SUSPECT, TIMEOUT) while its transfer stays unresolved, so
  // every later TON payout waits for a decision (review M4). Once per blocking transfer.
  if (
    orderId !== null &&
    state.orderStatus === 'NEEDS_REVIEW' &&
    isUnresolved(state.transferStatus)
  ) {
    notices.push(walletBlockedNotice(state.transferId));
  }
  return notices;
}

/**
 * CRITICAL (review m3): an expiry witness saw our message or a moved seqno while the primary
 * source said "not sent". One of the two sources lies or lags; the order went to review, never
 * EXPIRED. refId = the transfer, so every look that repeats it is the same job.
 */
export function witnessConflictNotice(transferId: string): TonNotice {
  return alert('tonWitnessConflict', transferId);
}

/**
 * CRITICAL (K4 review finding 2): an expiry witness lists a recorded bounce's transactions at the
 * same (lt, hash) as the primary source, with another content (WITNESS_DISAGREES). The bounce stays
 * unverified (no TON_BOUNCED refund). refId = the transfer: every look that repeats it is one job.
 */
export function bounceWitnessDisagreesNotice(transferId: string): TonNotice {
  return alert('tonBounceWitnessDisagrees', transferId);
}

/** The hot wallet is blocked by this unresolved transfer (review M4, audit L3). */
export function walletBlockedNotice(transferId: string): TonNotice {
  return alert('tonWalletBlocked', transferId);
}

/**
 * The wallet's unresolved transfer has outlived TON_CONFIRM_TIMEOUT_MS by the database clock: no
 * sender will settle it any more, only the reconciler or the owner (a WALLET_BUSY that lasts).
 */
export function blocksWallet(createdAt: Date, databaseNowMs: number, confirmTimeoutMs: number) {
  return databaseNowMs - createdAt.getTime() > confirmTimeoutMs;
}

/**
 * An order held (before anything was signed): the customer hears "being checked" (once per order),
 * the owner why. The owner's alerts are GROUPED (K6, S6 audit M-1 (a)): `held` once per hold
 * reason and hour, `tonDailyLimit` once per Tashkent day, both of the hold's own time `heldAtMs`
 * (latestHeldAtMs: the HELD event), so a replay or the reconciler's resend repeats the same ids.
 * Every held order still has its customer notice and its place in the admin review queue; the
 * alert says that orders are held for this reason, and the api prints how many are held now.
 */
export function heldNotices(
  orderId: string,
  reason: OrderStatusReason,
  heldAtMs: number,
): TonNotice[] {
  const notices: TonNotice[] = [
    { kind: 'ORDER_REVIEW', orderId },
    alert('held', heldAlertRef(reason, heldAtMs)),
  ];
  if (reason === 'LIMIT_DAILY') {
    notices.push(alert('tonDailyLimit', tonDailyLimitAlertRef(heldAtMs)));
  }
  return notices;
}

/**
 * CRITICAL (phase 5 S9f, audit M-1): attempt `attemptId` was not signed because the earlier
 * transfer `transferId` of its order may have gone out (found late on the chain). refId
 * `<transferId>_<attemptId>` (read back as the transfer): the late alert of the transfer itself
 * keeps its own id, and each refused attempt is heard once.
 */
export function earlierPayoutNotice(transferId: string, attemptId: string): TonNotice {
  return alert('tonLateConfirmed', `${transferId}_${attemptId}`);
}

/**
 * The order states in which no guard watches a payout any more (S9i, S9f SA N-1): delivered,
 * failed, refunded or cancelled. An OTHER_TRANSFER mark on such an order can stop nothing.
 */
export const OTHER_TRANSFER_ALERT_STATUSES: readonly OrderStatus[] = [
  'DELIVERED',
  'FAILED',
  'REFUNDED',
  'CANCELLED',
];

/**
 * CRITICAL (phase 5 S9i, S9f SA N-1): the owner's hint `auditId` showed that the message of the
 * transfer `transferId` reached the chain (OTHER_TRANSFER) while its order is settled
 * (OTHER_TRANSFER_ALERT_STATUSES), so no guard of the order can stop on it: the owner must look.
 * refId `<transferId>_<auditId>` (read back as the transfer): the transfer's own late alert keeps its
 * plain id. Sent when the mark is written and queued again from the kept facts by the reconciler
 * (one stable job id: the owner hears it once). The state is read when the alert is queued, not
 * when the mark was written (re-review M3, on purpose): none while the order is still open; sent
 * once it settles within the repeat window (an order settled beside a transfer that reached the
 * chain is the owner's to look at all the same).
 */
export function otherTransferLateNotices(
  orderStatus: OrderStatus | null,
  transferId: string,
  auditId: string,
): TonNotice[] {
  if (orderStatus === null || !OTHER_TRANSFER_ALERT_STATUSES.includes(orderStatus)) return [];
  return [alert('tonLateConfirmed', `${transferId}_${auditId}`)];
}

export function noticeJob(notice: TonNotice): NotifyJob {
  return notice.kind === 'ALERT'
    ? { kind: 'OWNER_ALERT', alert: notice.alert, refId: notice.refId }
    : { kind: notice.kind, refId: notice.orderId };
}
