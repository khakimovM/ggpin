// Who may say what on the notify queues (P11-S6, Q2 = B, variant E). The api consumes three
// queues: its own `notify` and one per worker role. A job on a worker role's queue is rendered
// only when its kind is one that role really produces (lists below, from the worker code; the
// evidence is in docs/02 "Navbatlar"), so a compromised worker cannot speak with the api's voice
// (workerDown, bankfeedDown, queueStuck, walletFrozen, cardDraining, a purchase notice...).
// The api's own queue is trusted and never filtered. Ids only, like every notify job.
import type { BankFeedAlertKind } from './payments/bank-feed';
import type { FulfillmentAlertKind } from './fulfillment/fulfillment-alerts';
import { SUPPLIER_ALERT_KINDS } from './fulfillment/supplier-alerts';
import { notifyJobId, type NotifyJob, type NotifyKind, type OwnerAlertKind } from './notify';
import { QUEUES, type QueueName, type QueueProcess } from './queues';

export type WorkerNotifyProducer = Exclude<QueueProcess, 'api'>;

/** Which notify queue a job came from: the api's own, or a worker role's. */
export type NotifySource = QueueProcess;

/** The notify queue each producer adds to (the api consumes all three). */
export const NOTIFY_QUEUE_OF: Readonly<Record<QueueProcess, QueueName>> = {
  api: QUEUES.NOTIFY,
  fulfillment: QUEUES.NOTIFY_FULFILLMENT,
  bankfeed: QUEUES.NOTIFY_BANKFEED,
};

/**
 * Owner alerts the fulfillment role queues: its own (TON, Fragment session, held/review, the
 * order reconciler) plus the three the reconciler's audit-effects sweep re-adds from an operator's
 * audit row (`effectsOf`: reviewResolved, tonWalletCompromised, adminAction; the api's copy wins,
 * see notifyAdmission), and the delivery rewards' settings alert (phase 10 S3, DeliveryRewardEffects).
 */
export const FULFILLMENT_NOTIFY_ALERTS = [
  'needsReview',
  'held',
  'heldExpiredRefunded',
  'reviewResolved',
  'fragmentSessionDead',
  'fragmentSessionRestored',
  // The real Fragment adapter's latch (phase 5 S8 round 2, fragment-alerts.ts).
  'fragmentAdapterDown',
  'tonLowBalance',
  'tonDailyLimit',
  'tonSeqnoUnmatched',
  'tonConsumedUnmatched',
  'tonBounced',
  'tonWalletBlocked',
  'tonWitnessConflict',
  // The S12 bounce check (K4 review finding 2): late-facts witness and step.
  'tonBounceWitnessDisagrees',
  'tonBounceUnverified',
  'tonWalletCompromised',
  'orderNoPurchase',
  'reconcileGuardRefused',
  'tonLateConfirmed',
  // Fragment's confirmReq after DELIVERED failed (phase 5 S8 stage 2, fragment-alerts.ts).
  'fragmentConfirmFailed',
  'adminAction',
  'rewardsSettingsInvalid',
  // D-108: refunds on a supplier's word (supplier-order-settler.ts, review-sweep.step.ts).
  'supplierOrderRefunded',
  'supplierRefundLimit',
  // D-87 (5): the fixed-price watch after each cost sync (pricing-sync/fixed-price-watch.ts).
  'fixedPriceBelowFloor',
  'fixedPriceRestored',
  // K1/K2: a live FX rate or Fragment cost was refused (pricing-sync/price-alert.queue.ts).
  'priceSourceRefused',
  // D-108: the game suppliers' health watch (adapters/buypin/buypin-health.ts).
  ...SUPPLIER_ALERT_KINDS,
] as const satisfies readonly OwnerAlertKind[];
export type FulfillmentNotifyAlert = (typeof FULFILLMENT_NOTIFY_ALERTS)[number];

/** Owner alerts the bankfeed role queues: matcher reviews, cards, the listener, reconciliation. */
export const BANKFEED_NOTIFY_ALERTS = [
  // A review's alert (REVIEW_ALERT and its card notes, bank-feed.ts reviewAlertOf).
  'unrecognized',
  'rejected',
  'cardUnknown',
  'cardRetired',
  'chainBreak',
  'autoCreditPaused',
  'noMatch',
  'ambiguous',
  'duplicate',
  'timeSkew',
  'cancelledLate',
  'dailyLimit',
  'cardLimit',
  'possibleReversal',
  'userBlocked',
  'titleUnknown',
  'integrityAnomaly',
  'processingFailed',
  'amountReallocated',
  'lateStored',
  'manualCreditSeen',
  // Messages, cards and the listener.
  'foreignChat',
  'edited',
  'debit',
  'cardSilent',
  'cardDrained',
  'cardVerified',
  'cardNearLimit',
  'cardFull',
  'lateOverLimit',
  'listenerDown',
  'newAuthorization',
  'authorizationsBaseline',
  'listenerStopped',
  'bankChatAnomaly',
  'accountBound',
  'reconcileOk',
  'reconcileMismatch',
  'reconcileFailed',
  'limitCheckFailed',
  'messageStuck',
  'effectsFailed',
] as const satisfies readonly BankFeedAlertKind[];
export type BankfeedNotifyAlert = (typeof BANKFEED_NOTIFY_ALERTS)[number];

/**
 * Alerts no worker role queues: the api raises them (or nobody does yet). One on a worker queue
 * is refused. Every OwnerAlertKind is in exactly one of the three lists (tested), so a new kind
 * forces a decision here instead of being silently dropped or silently allowed.
 */
export const API_ONLY_NOTIFY_ALERTS = [
  'queueStuck',
  'workerDown',
  'bankfeedDown',
  'walletFrozen',
  'cardDraining',
  'cardReservedHigh',
  // Declared, raised by nobody today; a role that starts raising one moves it to its list.
  'sessionRevoked',
] as const satisfies readonly (BankFeedAlertKind | FulfillmentAlertKind)[];

/**
 * The customer notices (non-alert kinds) each worker role queues; the fulfillment role also tells the
 * inviter about a delivery's referral bonus (phase 10 S3, `referral-<orderId>`).
 */
export const WORKER_NOTIFY_KINDS: Readonly<
  Record<WorkerNotifyProducer, readonly Exclude<NotifyKind, 'OWNER_ALERT'>[]>
> = {
  fulfillment: ['ORDER_DELIVERED', 'ORDER_REVIEW', 'ORDER_REFUNDED', 'REFERRAL_BONUS'],
  bankfeed: ['TOPUP_CREDITED', 'TOPUP_LATE_CREDITED'],
};

const WORKER_NOTIFY_ALERTS: Readonly<Record<WorkerNotifyProducer, readonly OwnerAlertKind[]>> = {
  fulfillment: FULFILLMENT_NOTIFY_ALERTS,
  bankfeed: BANKFEED_NOTIFY_ALERTS,
};

/** True when `producer` really queues jobs of this kind (and this alert). */
export function workerMayNotify(producer: WorkerNotifyProducer, job: NotifyJob): boolean {
  if (job.kind === 'OWNER_ALERT') return WORKER_NOTIFY_ALERTS[producer].includes(job.alert);
  return WORKER_NOTIFY_KINDS[producer].some((kind) => kind === job.kind);
}

/** What the api does with a job read from a worker role's notify queue. */
export type NotifyAdmission = 'render' | 'not-allowed' | 'id-mismatch' | 'api-has-it';

/**
 * The decision for a parsed job from a worker role's queue (variant E):
 * - not-allowed: a kind that role never queues (logged as an error, dropped);
 * - id-mismatch: the job id is not `notifyJobId(data)`, so it could dodge the check below;
 * - api-has-it: the api's own `notify` holds a job with this id in any state (the audit-effects
 *   sweep re-adds the api's effects by design): the api's job does it, or did it. The api's own
 *   queue is never checked against a worker queue, so a worker cannot claim an id first and
 *   silence an api alert;
 * - render: none of the above.
 * `apiHasJob` is asked last and only for an allowed job with an honest id.
 */
export async function notifyAdmission(
  producer: WorkerNotifyProducer,
  jobId: string | undefined,
  data: NotifyJob,
  apiHasJob: (jobId: string) => Promise<boolean>,
): Promise<NotifyAdmission> {
  if (!workerMayNotify(producer, data)) return 'not-allowed';
  const expected = notifyJobId(data);
  if (jobId !== expected) return 'id-mismatch';
  return (await apiHasJob(expected)) ? 'api-has-it' : 'render';
}
