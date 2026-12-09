// The exact refId shape of every job a worker role may queue (P11-S6 audit L-1, round 3). The api
// renders a job from a worker queue only when its refId has the shape its producer builds (the
// producers are named per line) and, when the text is about a row, that row exists: a refId that
// is not a real id never reaches an owner text, raw or as `?`. The group `(ID)` of each pattern is
// the subject row, read by the api. Rows are cuid2 ids (`@default(cuid(2))` in schema.prisma).
import { EPISODE_HOUR_MS, EPISODE_PERIOD_MS, periodFreshness } from './episode-periods';
import type { NotifyJob } from './notify';
import { WORKER_ROW_CLOCK_SKEW_MS } from './notify-worker-audit';
import { TASHKENT_UTC_OFFSET_MINUTES } from './tashkent-time';
import type { BankfeedNotifyAlert, FulfillmentNotifyAlert } from './notify-producers';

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
  | 'sku';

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
// Round 5 (item 7): group `pt` is a Tashkent calendar day (yyyymmdd, the payment reconciliation),
// group `ms` an epoch-ms instant in the past (listenerDown's outage start).
const TASHKENT_DAY = '(?<pt>\\d{8})';
const PAST_MS = '(?<ms>\\d{1,15})';
const DAY_MS = 24 * 60 * 60 * 1000;
const TASHKENT_OFFSET_MS = TASHKENT_UTC_OFFSET_MINUTES * 60_000;
/** listenerDown: an outage start older than this is stale (still sent once an hour, late-critical). */
export const WORKER_REF_INSTANT_MAX_AGE_MS = 7 * DAY_MS;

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
  // held-policy: `<orderId>_<attemptId>` or `<orderId>_<eventId>`.
  held: of(`${ID}_${ID_ONLY}`, 'order'),
  tonDailyLimit: of(`${ID}_${ID_ONLY}`, 'order'),
  heldExpiredRefunded: row('order'),
  orderNoPurchase: row('order'),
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
  } | null;
  /** An instant the ref carries that must lie in the recent past (listenerDown's outage start). */
  readonly pastMs: number | null;
}

/** The UTC-day number of a real calendar date `yyyymmdd`, or null (20301345 is no date). */
function calendarDay(key: string): number | null {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(4, 6));
  const d = Number(key.slice(6, 8));
  const at = new Date(Date.UTC(y, m - 1, d));
  const real = at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
  return real ? at.getTime() / DAY_MS : null;
}

/** The period of a matched ref; undefined when the ref names a day that does not exist. */
function periodOf(
  groups: Partial<Record<string, string>> | undefined,
): WorkerRefMatch['period'] | undefined {
  const hour = groups?.ph;
  if (hour !== undefined) return { index: Number(hour), periodMs: EPISODE_HOUR_MS, offsetMs: 0 };
  const day = groups?.pd;
  if (day !== undefined) {
    return { index: Number(day), periodMs: EPISODE_PERIOD_MS.abandoned, offsetMs: 0 };
  }
  const tashkent = groups?.pt;
  if (tashkent === undefined) return null;
  const index = calendarDay(tashkent);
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

/**
 * How the clock parts of a matched ref stand at `nowMs` (the api's clock when the job runs, so the
 * producer cannot pick it):
 * - its period (SA M-1r (b), round 4; SA L-3 and item 7, round 5): the current one, the one before or
 *   the one after is `current`; an older one `stale`; two or more ahead `bad`. A Tashkent day
 *   (reconcile*) is compared with today in Tashkent, so the same ± 1 day applies;
 * - its past instant (listenerDown's outage start): ahead of now beyond the clock skew is `bad`; older
 *   than 7 days is `stale` (SA R5-3, round 6: an honest outage that long is still reported, through
 *   the late-critical path, once an hour), otherwise as its period says.
 * This bounds WHICH periods a ref may name, not how many ids one period holds: listenerDown's outage
 * start and newAuthorization's hash are free numbers, so a worker role can still mint many ids in the
 * current period. That stream is bounded by the api's hourly cap on row-less alerts (NotifyRouter,
 * `notify:cap:*`), not here.
 */
export function workerRefFreshness(
  match: WorkerRefMatch,
  nowMs: number,
): 'current' | 'stale' | 'bad' {
  if (match.pastMs !== null) {
    const ageMs = nowMs - match.pastMs;
    if (ageMs < -WORKER_ROW_CLOCK_SKEW_MS) return 'bad';
    if (ageMs > WORKER_REF_INSTANT_MAX_AGE_MS) return 'stale';
  }
  if (match.period === null) return 'current';
  const { index, periodMs, offsetMs } = match.period;
  const freshness = periodFreshness(index, periodMs, nowMs + offsetMs);
  return freshness === 'future' ? 'bad' : freshness;
}

/** True when `workerRefFreshness` says `current` (the episode producers' tests use it). */
export function workerRefCurrent(match: WorkerRefMatch, nowMs: number): boolean {
  return workerRefFreshness(match, nowMs) === 'current';
}

/** The worker alerts whose text is about no row: only their shape is checked (residual risk). */
export const ROWLESS_WORKER_ALERTS: readonly string[] = Object.freeze(
  Object.entries(WORKER_ALERT_REF_RULES)
    .filter(([, rule]) => rule.subject === null)
    .map(([alert]) => alert),
);
