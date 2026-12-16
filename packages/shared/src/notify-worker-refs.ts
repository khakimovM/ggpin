// The exact refId shape of every job a worker role may queue (P11-S6 audit L-1, round 3): the api
// renders a worker job only when its refId has its producer's shape (producers named per line) and
// a row the text is about exists, so a fake id never reaches an owner text. The group `(ID)` of a
// pattern is the subject row, read by the api; rows are cuid2 ids (`@default(cuid(2))`).
import { EPISODE_HOUR_MS, EPISODE_PERIOD_MS } from './episode-periods';
import { SUPPLIER_ALERT_REF_SOURCES } from './fulfillment/supplier-alerts';
import type { NotifyJob } from './notify';
import { HELD_ALERT_REASON_SOURCE } from './notify-fulfillment';
import { TASHKENT_UTC_OFFSET_MINUTES, calendarDayNumber } from './tashkent-time';
import { PRICE_ALERT_REF_SOURCE } from './pricing/price-alerts';
import type { BankfeedNotifyAlert, FulfillmentNotifyAlert } from './notify-producers';

// The clock rules of a matched ref live in notify-worker-ref-freshness.ts (split at 300 lines, K6).
export {
  WORKER_REF_INSTANT_MAX_AGE_MS,
  workerRefCurrent,
  workerRefFreshness,
} from './notify-worker-ref-freshness';

/** The tables a worker job's subject row may live in. */
export type WorkerRefTable =
  | 'order'
  | 'tonTransfer'
  | 'walletSnapshot'
  | 'auditLog'
  | 'paymentReview'
  | 'bankMessage'
  | 'topupCard'
  | 'payment'
  | 'sku'
  // K6: not a table but "an order HELD now for this reason" (group 1 is the reason).
  | 'heldOrders';

export interface WorkerRefRule {
  readonly pattern: RegExp;
  /** The table of group 1; null: the alert is about no row (the shape is all that is checked). */
  readonly subject: WorkerRefTable | null;
}

const ID = '([a-z0-9]{20,32})';
const ID_ONLY = '[a-z0-9]{20,32}';
const PERIOD = '\\d{1,12}';
const HOUR = '\\d{1,10}';
const BASE36 = '[0-9a-z]{1,13}';
// The period of a time-stamped ref (SA M-1r (b), round 4): group `ph` is an hour since the epoch,
// group `pd` a day (episode-periods.ts). A ref with one is rendered only while it is current (± 1).
const PH = `(?<ph>${PERIOD})`;
const PD = `(?<pd>${PERIOD})`;
const HOUR_PH = `(?<ph>${HOUR})`;
// K6 (SA K6-L2/L3): group `hd` is the hour of a grouped `held` alert, current from 25 hours back
// to 1 hour ahead (HELD_HOUR_WINDOW): the reconciler re-sends a hold's notices for 24 h, and the
// window bounds the ids one worker role can mint to 6 reasons x 27 hours = 162.
const HOUR_HD = `(?<hd>${HOUR})`;
/** The hours before and after the api's hour in which a `held` ref's hour is current. */
export const HELD_HOUR_WINDOW = Object.freeze({ before: 25, after: 1 });
// Round 5 (item 7): group `pt` is a Tashkent calendar day (yyyymmdd, the payment reconciliation),
// group `ms` an epoch-ms instant in the past (listenerDown's outage start).
const TASHKENT_DAY = '(?<pt>\\d{8})';
const PAST_MS = '(?<ms>\\d{1,15})';
const DAY_MS = 24 * 60 * 60 * 1000;
const TASHKENT_OFFSET_MS = TASHKENT_UTC_OFFSET_MINUTES * 60_000;

const row = (table: WorkerRefTable): WorkerRefRule => ({
  pattern: new RegExp(`^${ID}$`),
  subject: table,
});
const of = (source: string, table: WorkerRefTable | null): WorkerRefRule => ({
  pattern: new RegExp(`^${source}$`),
  subject: table,
});

/** Owner alerts of the fulfillment role. */
const FULFILLMENT_REFS: Readonly<Record<FulfillmentNotifyAlert, WorkerRefRule>> = {
  // ton-notices (orderId), fulfill-settle / stale-orders (`_abandoned[_<day>]`), order-lock-stuck
  // (`_lock_<hour>`), ton-late.service (`<orderId>_<transferId>`).
  needsReview: of(`${ID}(?:_lock_${PH}|_abandoned(?:_${PD})?|_${ID_ONLY})?`, 'order'),
  // ton-notices heldNotices (K6): `<reason>_<hour of the hold>` and the Tashkent day of the hold.
  // The subject is the reason: rendered only while some order is HELD for it (WorkerNotifyGuard).
  held: of(`(${HELD_ALERT_REASON_SOURCE})_${HOUR_HD}`, 'heldOrders'),
  tonDailyLimit: of(TASHKENT_DAY, null),
  heldExpiredRefunded: row('order'),
  orderNoPurchase: row('order'),
  supplierOrderRefunded: row('order'),
  supplierRefundLimit: row('order'),
  // fragment-alerts confirmFailed: the order id (one per order).
  fragmentConfirmFailed: row('order'),
  // effectsOf: `<orderId>_<auditId>` (the audit row is checked too, notify-worker-audit.ts).
  reviewResolved: of(`${ID}_${ID_ONLY}`, 'order'),
  // episode-ref: `<orderId>_<review|ton|held>_<hour>`, `<orderId>_<heldlate|heldlive>_<day>`.
  reconcileGuardRefused: of(
    `${ID}_(?:(?:review|ton|held)_${PH}|(?:heldlate|heldlive)_${PD})`,
    'order',
  ),
  // fragment-notifier deathRef: `<sessionId>_<deadAt ms>`; the text prints nothing of it.
  fragmentSessionDead: of(`${ID_ONLY}_\\d{1,15}`, null),
  fragmentSessionRestored: of(`${ID_ONLY}_\\d{1,15}`, null),
  // fragment-alerts adapterDownRef: `<SHAPE|PAYEE|CONFIG>_<UTC day>` (one per cause and day, no
  // row). CONFIG (p5 S8 stage 2): the live adapter is DOWN from boot (TON_SEND_VALID_SEC too long
  // for Fragment's links, or no TON_WALLET_ADDRESS).
  fragmentAdapterDown: of(`(?:SHAPE|PAYEE|CONFIG)_${PD}`, null),
  // ton-balance.monitor: the WalletSnapshot id.
  tonLowBalance: row('walletSnapshot'),
  // ton-notices (transferId), ton-late-hint foreignRef (`_foreign`).
  tonSeqnoUnmatched: of(`${ID}(?:_foreign)?`, 'tonTransfer'),
  // review-sweep episode `_cu_<hour>`.
  tonConsumedUnmatched: of(`${ID}(?:_cu_${PH})?`, 'tonTransfer'),
  tonBounced: row('tonTransfer'),
  // ton-notices (transferId), walletBlockedRef (`_wb_<n>`).
  tonWalletBlocked: of(`${ID}(?:_wb_${PERIOD})?`, 'tonTransfer'),
  tonWitnessConflict: row('tonTransfer'),
  // ton-bounce-witness (transferId); late-facts.step bounceUnverifiedAlertRef: the hour of the look.
  tonBounceWitnessDisagrees: row('tonTransfer'),
  tonBounceUnverified: of(HOUR_PH, null),
  // ton-wallet-compromise (K8): `<transferId>_<attemptId>`, one per attempt the incident held.
  tonWalletCompromised: of(`${ID}(?:_${ID_ONLY})?`, 'tonTransfer'),
  // ton-late.service (transferId), ton-notices (`<transferId>_<attemptId|auditId>`).
  tonLateConfirmed: of(`${ID}(?:_${ID_ONLY})?`, 'tonTransfer'),
  adminAction: row('auditLog'),
  // delivery-reward-effects (phase 10 S3): the Tashkent day (yyyymmdd) of the delivery, one alert
  // per day; the text prints only that day.
  rewardsSettingsInvalid: of(TASHKENT_DAY, null),
  // fixed-price-watch fixedPriceAlertRef (D-87 (5)): `<skuId>_<UTC day>`, one per pack and day.
  fixedPriceBelowFloor: of(`${ID}_${PD}`, 'sku'),
  fixedPriceRestored: of(`${ID}_${PD}`, 'sku'),
  priceSourceRefused: of(PRICE_ALERT_REF_SOURCE, null),
  // supplier-alerts.ts (D-108): supplier, cause or plan, and the hour or UTC day; no row.
  supplierAdapterDown: of(SUPPLIER_ALERT_REF_SOURCES.supplierAdapterDown, null),
  supplierLowBalance: of(SUPPLIER_ALERT_REF_SOURCES.supplierLowBalance, null),
  supplierTariffExpiring: of(SUPPLIER_ALERT_REF_SOURCES.supplierTariffExpiring, null),
};

const review = row('paymentReview');

/** Owner alerts of the bankfeed role. */
const BANKFEED_REFS: Readonly<Record<BankfeedNotifyAlert, WorkerRefRule>> = {
  // A review's alert (bank-feed.ts reviewAlertOf): refId = the PaymentReview.
  unrecognized: review,
  rejected: review,
  cardUnknown: review,
  cardRetired: review,
  chainBreak: review,
  autoCreditPaused: review,
  noMatch: review,
  ambiguous: review,
  duplicate: review,
  timeSkew: review,
  cancelledLate: review,
  dailyLimit: review,
  cardLimit: review,
  possibleReversal: review,
  userBlocked: review,
  titleUnknown: review,
  integrityAnomaly: review,
  processingFailed: review,
  amountReallocated: review,
  lateStored: review,
  manualCreditSeen: review,
  // bank-feed-effects, bank-message.processor, fail-closed, card-limit-check: the BankMessage.
  edited: row('bankMessage'),
  debit: row('bankMessage'),
  messageStuck: row('bankMessage'),
  effectsFailed: row('bankMessage'),
  limitCheckFailed: row('bankMessage'),
  // card-silence alertRef.cardSilent: `<cardId>_<last credit, epoch s>`.
  cardSilent: of(`${ID}_${PERIOD}`, 'topupCard'),
  cardDrained: row('topupCard'),
  cardVerified: row('topupCard'),
  // card-limit-ref cardLimitAlertRef: `<cardId>[_80]_<receive base36>[_<monthly base36>]`.
  cardNearLimit: of(`${ID}_80_${BASE36}(?:_${BASE36})?`, 'topupCard'),
  cardFull: of(`${ID}_${BASE36}(?:_${BASE36})?`, 'topupCard'),
  // card-limits.service: the Payment that went over.
  lateOverLimit: row('payment'),
  // alertRef (notify.ts): no row behind these.
  foreignChat: of(`(?:HUMO_BOT|UZCARD_BOT)_${HOUR_PH}`, null),
  listenerDown: of(`${PAST_MS}_${HOUR_PH}`, null),
  listenerStopped: of(
    `(?:REVOKED|BANNED|DUPLICATED|BOT_MISMATCH|ACCOUNT_MISMATCH|ACCOUNT_UNBOUND)_${HOUR_PH}`,
    null,
  ),
  bankChatAnomaly: of(
    `(?:HUMO_BOT|UZCARD_BOT)_(?:OUTGOING|FOREIGN_SENDER|NOT_BOT)_${HOUR_PH}`,
    null,
  ),
  accountBound: of(HOUR_PH, null),
  // authorizations-watch: the hour (baseline), Telegram's authorization hash as unsigned decimal.
  authorizationsBaseline: of(HOUR_PH, null),
  newAuthorization: of('\\d{1,20}', null),
  // payment-reconcile: the Tashkent day (yyyymmdd).
  reconcileOk: of(TASHKENT_DAY, null),
  reconcileMismatch: of(TASHKENT_DAY, null),
  reconcileFailed: of(TASHKENT_DAY, null),
};

/** The rule of every owner alert a worker role queues (the two lists are disjoint). */
export const WORKER_ALERT_REF_RULES: Readonly<
  Record<FulfillmentNotifyAlert | BankfeedNotifyAlert, WorkerRefRule>
> = { ...FULFILLMENT_REFS, ...BANKFEED_REFS };

/** Customer notices: the Payment (top-up) or the Order. */
const CUSTOMER_REFS = {
  TOPUP_CREDITED: row('payment'),
  TOPUP_LATE_CREDITED: row('payment'),
  ORDER_ACCEPTED: row('order'),
  ORDER_DELIVERED: row('order'),
  ORDER_REVIEW: row('order'),
  ORDER_REFUNDED: row('order'),
  // The admin order outcomes (p9 S10h): only the api queues them (workerMayNotify refuses them
  // from a worker queue first); the shapes are the api's (notify-order-kinds.ts).
  ORDER_CANCELLED: row('order'),
  ORDER_REFUNDED_AFTER_DELIVERY: row('order'),
  ORDER_PARTIAL_REFUND: of(`${ID}_${ID_ONLY}`, 'order'),
  // Phase 10 (D-72): the delivered order, queued by fulfillment's reward effects (the api checks
  // the order like an ORDER_DELIVERED notice, notify-worker-notices.ts).
  REFERRAL_BONUS: row('order'),
  // The BonusRedemption: only the api queues it (workerMayNotify refuses it from a worker queue
  // first, and workerNoticeVerdict refuses it again); the shape alone, no row of a worker table.
  BONUS_REDEEMED: of(ID, null),
} as const satisfies Record<Exclude<NotifyJob['kind'], 'OWNER_ALERT'>, WorkerRefRule>;

/** The subject row a worker job names, if any. */
export interface WorkerRefMatch {
  readonly subject: { readonly table: WorkerRefTable; readonly id: string } | null;
  /**
   * The clock period the ref names (an episode, the hour of a bank-feed alert, a Tashkent day), if
   * any; `offsetMs` is added to the api clock before they are compared (Tashkent days: UTC+5).
   */
  readonly period: {
    readonly index: number;
    readonly periodMs: number;
    readonly offsetMs: number;
    /** Periods before / after now still current; absent: one each way (± 1). */
    readonly window?: { readonly before: number; readonly after: number };
  } | null;
  /** An instant the ref carries that must lie in the recent past (listenerDown's outage start). */
  readonly pastMs: number | null;
}

/** The period of a matched ref; undefined when the ref names a day that does not exist. */
function periodOf(
  groups: Partial<Record<string, string>> | undefined,
): WorkerRefMatch['period'] | undefined {
  const hour = groups?.ph;
  if (hour !== undefined) return { index: Number(hour), periodMs: EPISODE_HOUR_MS, offsetMs: 0 };
  const heldHour = groups?.hd;
  if (heldHour !== undefined) {
    const window = HELD_HOUR_WINDOW;
    return { index: Number(heldHour), periodMs: EPISODE_HOUR_MS, offsetMs: 0, window };
  }
  const day = groups?.pd;
  if (day !== undefined) {
    return { index: Number(day), periodMs: EPISODE_PERIOD_MS.abandoned, offsetMs: 0 };
  }
  const tashkent = groups?.pt;
  if (tashkent === undefined) return null;
  const index = calendarDayNumber(tashkent);
  return index === null ? undefined : { index, periodMs: DAY_MS, offsetMs: TASHKENT_OFFSET_MS };
}

function ruleOf(job: NotifyJob): WorkerRefRule | null {
  if (job.kind !== 'OWNER_ALERT') return CUSTOMER_REFS[job.kind];
  const rules: Readonly<Record<string, WorkerRefRule | undefined>> = WORKER_ALERT_REF_RULES;
  return rules[job.alert] ?? null;
}

/**
 * The refId of a worker job checked against its producer's shape: the subject row to look up, or
 * null when the shape is wrong (or the kind is one no worker role queues).
 */
export function workerRefMatch(job: NotifyJob): WorkerRefMatch | null {
  const rule = ruleOf(job);
  if (rule === null) return null;
  const match = rule.pattern.exec(job.refId);
  if (match === null) return null;
  const period = periodOf(match.groups);
  if (period === undefined) return null;
  const past = match.groups?.ms;
  const pastMs = past === undefined ? null : Number(past);
  if (rule.subject === null) return { subject: null, period, pastMs };
  const id = match[1];
  return id === undefined ? null : { subject: { table: rule.subject, id }, period, pastMs };
}

/** The worker alerts whose text is about no row: only their shape is checked (residual risk). */
export const ROWLESS_WORKER_ALERTS: readonly string[] = Object.freeze(
  Object.entries(WORKER_ALERT_REF_RULES)
    .filter(([, rule]) => rule.subject === null)
    .map(([alert]) => alert),
);
