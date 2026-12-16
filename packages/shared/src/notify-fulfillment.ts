// What the API's fulfillment alert renderer may print for each alert (phase 5 S6). Like
// BANK_FEED_ALERT_PARAMS for the bank feed: every `alerts.fulfillment.<kind>` text in uz.json and
// ru.json takes EXACTLY these placeholders (a test holds the catalogs to this list), so a text can
// never ask for something the renderer does not read. Ids, the order #, codes, amounts and a
// SHORTENED wallet address only: never a cookie, a mnemonic, a key, a hash or a full address.
import { EPISODE_HOUR_MS } from './episode-periods';
import type { FulfillmentAlertKind } from './fulfillment/fulfillment-alerts';
import type { OwnerAlertKind } from './notify';
import type { NotifySource } from './notify-producers';
import { orderStatusReasonSchema, type OrderStatusReason } from './orders/order-status-reason';
import { TASHKENT_UTC_OFFSET_MINUTES, tashkentDayKey } from './tashkent-time';

export const FULFILLMENT_ALERT_PARAMS = {
  needsReview: ['number', 'product', 'reason', 'ref'],
  // K6: grouped, no order: the reason, the hour (Tashkent) and how many orders are HELD for it now.
  held: ['reason', 'hour', 'count'],
  heldExpiredRefunded: ['number', 'product', 'amount', 'ref'],
  reviewResolved: ['number', 'status', 'ref'],
  fragmentSessionDead: [],
  fragmentSessionRestored: [],
  fragmentAdapterDown: [],
  tonLowBalance: ['balance', 'address'],
  // K6: grouped per Tashkent day: the day and how many orders are HELD by LIMIT_DAILY now.
  tonDailyLimit: ['day', 'count'],
  // D-64 (6), CR m9: the order # and the amount of the transfer whose seqno was used.
  tonSeqnoUnmatched: ['number', 'seqno', 'amount', 'ref'],
  tonConsumedUnmatched: ['number', 'seqno', 'amount', 'to', 'ref'],
  tonBounced: ['number', 'amount', 'to', 'ref'],
  tonWalletBlocked: ['number', 'seqno', 'amount', 'ref'],
  tonWalletCompromised: ['ref'],
  tonWitnessConflict: ['number', 'seqno', 'ref'],
  // K4 review finding 2: the transfer's order # (refId = the transfer).
  tonBounceWitnessDisagrees: ['number', 'ref'],
  // K4 review finding 2: grouped, no row: the hour (Tashkent) of the look, and the threshold in
  // hours (BOUNCE_UNVERIFIED_ALERT_AFTER_MS), so the text and the check cannot drift apart.
  tonBounceUnverified: ['hour', 'hours'],
  queueStuck: ['number', 'minutes', 'ref'],
  workerDown: ['minutes'],
  bankfeedDown: ['minutes'],
  orderNoPurchase: ['number', 'product', 'ref'],
  reconcileGuardRefused: ['number', 'status', 'ref'],
  tonLateConfirmed: ['number', 'seqno', 'amount', 'to', 'status', 'ref'],
  // Owner text 2026-12-02: `{order}` is the order's `#<number>`.
  fragmentConfirmFailed: ['order'],
  // D-87 (5): the pack's names, its fixed price and its loss floor (cost + TON fee + minimum
  // margin + the worst-case reward reserve, `fixedPriceFloorTiyin`), read at render time.
  fixedPriceBelowFloor: ['product', 'sku', 'price', 'floor'],
  fixedPriceRestored: ['product', 'sku'],
  // D-108: from the refId alone (supplier-alerts.ts); never the balance.
  supplierAdapterDown: ['supplier', 'cause'],
  supplierLowBalance: ['supplier'],
  supplierTariffExpiring: ['supplier', 'tariff'],
  // D-108 (audit M-1): the order, and what the customer got back.
  supplierOrderRefunded: ['number', 'product', 'amount', 'ref'],
  supplierRefundLimit: ['number', 'product', 'ref'],
} as const satisfies Readonly<Record<FulfillmentAlertKind, readonly string[]>>;

/**
 * How long the oldest waiting fulfill-order job may wait before the API watchdog raises
 * `queueStuck` (D-34 (12), S6 review M2). The alert text prints this number (`{minutes}`), so the
 * promise in the text and the check cannot drift apart.
 */
export const QUEUE_STUCK_AFTER_MS = 5 * 60_000;

/**
 * The owner alerts that jump the tg-outbox queue (S6 audit M-1 (b)): money may have left the
 * wallet, the wallet may be in someone else's hands, fulfillment has stopped, or incoming money
 * is no longer seen (bank feed: a foreign chat, someone else in the working account, the listener
 * stopped or down). A flood of ordinary alerts (`held`, one per reason and hour since K6, each
 * sent to every partner) must never keep these waiting behind the 1 msg/s per-chat gate. All of
 * them are rare and deduplicated by their refId. The one list; the API's notify consumer reads
 * it. The owner's one-time code is critical too (TgOutboxEnqueuer.enqueueEphemeral).
 */
export const CRITICAL_OWNER_ALERTS: readonly OwnerAlertKind[] = Object.freeze([
  // Bank feed (docs/05): security and incoming-money signals.
  'foreignChat',
  'bankChatAnomaly',
  'listenerStopped',
  'listenerDown',
  // Fulfillment (docs/06).
  'needsReview',
  'tonSeqnoUnmatched',
  'tonConsumedUnmatched',
  'tonBounced',
  'tonWalletBlocked',
  'tonWitnessConflict',
  // K4 review finding 2: a witness contradicts a recorded bounce.
  'tonBounceWitnessDisagrees',
  'tonWalletCompromised',
  'queueStuck',
  'workerDown',
  // D-76 (4): the bankfeed container is down, incoming P2P money is not matched.
  'bankfeedDown',
  // Phase 5 S9 (D-64 (6), (7)): a money anomaly, a refused reconcile write, a late-found payout.
  'orderNoPurchase',
  'reconcileGuardRefused',
  'tonLateConfirmed',
  // D-108 (audit M-1): a supplier reports unusually many orders as not delivered.
  'supplierRefundLimit',
]);

/**
 * BullMQ priorities of tg-outbox jobs (1 is the highest; equal priorities are FIFO). EVERY
 * outbox job carries one: BullMQ runs a job WITHOUT a priority before every prioritized job
 * (BullMQ docs, "Prioritized"), so a critical alert can only go first if nothing is unprioritized.
 */
// `bulk`: broadcast messages (docs/07 «Rassilka»), after every order and payment message.
export const TG_OUTBOX_PRIORITY = { critical: 1, workerCritical: 2, normal: 10, bulk: 20 } as const;
export type TgOutboxPriority = keyof typeof TG_OUTBOX_PRIORITY;

/**
 * The outbox priority of an owner alert, by kind AND by the notify queue it came from (P11-S6
 * audit M-1): a critical alert of the api itself (workerDown, bankfeedDown, queueStuck...) and the
 * owner's one-time code are `critical`; the same kinds from a worker role's queue are
 * `workerCritical`, one step lower, so a flood of worker alerts can never hold an api alert or the
 * owner code back. Ordinary alerts are `normal` whatever their source.
 */
export function ownerAlertPriority(alert: OwnerAlertKind, source: NotifySource): TgOutboxPriority {
  if (!CRITICAL_OWNER_ALERTS.includes(alert)) return 'normal';
  return source === 'api' ? 'critical' : 'workerCritical';
}

/** The HELD reasons that have an owner-readable label (`alerts.fulfillment.heldReason.<key>`). */
export const HELD_REASON_LABEL_KEYS = {
  PRICE_ABOVE_MAX: 'priceAboveMax',
  LIMIT_PER_ORDER: 'limitPerOrder',
  LIMIT_DAILY: 'limitDaily',
  LOW_BALANCE: 'lowBalance',
  NO_ADAPTER: 'noAdapter',
  ADAPTER_ERROR: 'adapterError',
} as const;

const WORKER_DOWN_REF = /^\d{1,15}$/;

/**
 * The outage start of a `workerDown` or `bankfeedDown` refId (epoch ms, alertRef.workerDown /
 * alertRef.bankfeedDown), or null.
 */
export function parseWorkerDownRef(refId: string): Date | null {
  return WORKER_DOWN_REF.test(refId) ? new Date(Number(refId)) : null;
}

const RAW_ADDRESS = /^(-?\d{1,3}):([0-9a-fA-F]{12,})$/;
const KEEP_HEAD = 4;
const KEEP_TAIL = 4;

/**
 * A wallet address as an alert may print it: the workchain, the first and last four hex digits
 * (`0:abcd…7890`), enough to tell our wallets apart, never the whole address (S6 rule). Anything
 * that is not a raw address is shortened the same way by characters; short input becomes `?`.
 */
export function shortTonAddress(address: string): string {
  const raw = RAW_ADDRESS.exec(address);
  if (raw !== null) {
    const [, workchain = '', hex = ''] = raw;
    return `${workchain}:${hex.slice(0, KEEP_HEAD)}…${hex.slice(-KEEP_TAIL)}`;
  }
  if (address.length < KEEP_HEAD + KEEP_TAIL + 4) return '?';
  return `${address.slice(0, KEEP_HEAD)}…${address.slice(-KEEP_TAIL)}`;
}

// K6 (S6 audit M-1 (a), SA L-5): the `held` and `tonDailyLimit` owner alerts are GROUPED, not one
// per order. `held` = `<reason>_<hour>`: one alert per hold reason and hour (an hour since the
// epoch, the same hour in Tashkent, UTC+5); `tonDailyLimit` = the Tashkent day `yyyymmdd`: one per
// day. The time is the hold's own (its HELD OrderEvent, the database clock), so the reconciler's
// resend of the same hold repeats the same id and nobody hears it twice. Every held order still
// gets its own customer notice and sits in the admin review queue (status HELD); the alert only
// says "orders are being held for this reason", with the live count read by the api.

/**
 * The hold reasons a `held` ref may name: only the six HELD ones (HELD_REASON_LABEL_KEYS, SA
 * K6-L1), never another OrderStatusReason (those never hold an order).
 */
export const HELD_ALERT_REASON_SOURCE = Object.keys(HELD_REASON_LABEL_KEYS).join('|');

const HELD_ALERT_REF = new RegExp(`^(${HELD_ALERT_REASON_SOURCE})_([0-9]{1,10})$`);
const TASHKENT_OFFSET_MS = TASHKENT_UTC_OFFSET_MINUTES * 60_000;

/** The `held` alert's refId of a hold made at `heldAtMs` (epoch ms, the HELD event's time). */
export function heldAlertRef(reason: OrderStatusReason, heldAtMs: number): string {
  return `${reason}_${Math.floor(heldAtMs / EPISODE_HOUR_MS)}`;
}

/** The `tonDailyLimit` alert's refId of a LIMIT_DAILY hold made at `heldAtMs`: the Tashkent day. */
export function tonDailyLimitAlertRef(heldAtMs: number): string {
  return tashkentDayKey(new Date(heldAtMs));
}

/** The reason and hour of a `held` refId, or null when it is not that shape. */
export function parseHeldAlertRef(
  refId: string,
): { readonly reason: OrderStatusReason; readonly hour: number } | null {
  const match = HELD_ALERT_REF.exec(refId);
  const reason = orderStatusReasonSchema.safeParse(match?.[1]);
  if (match === null || !reason.success) return null;
  return { reason: reason.data, hour: Number(match[2]) };
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** The start of a `held` ref's hour as the owner reads it: `dd.mm.yyyy HH:00` in Tashkent. */
export function heldAlertHourText(hour: number): string {
  const local = new Date(hour * EPISODE_HOUR_MS + TASHKENT_OFFSET_MS);
  const day = `${pad2(local.getUTCDate())}.${pad2(local.getUTCMonth() + 1)}`;
  return `${day}.${local.getUTCFullYear()} ${pad2(local.getUTCHours())}:00`;
}

/** A Tashkent day ref `yyyymmdd` as `dd.mm.yyyy`, or null when it is not 8 digits. */
export function tashkentDayRefText(refId: string): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(refId);
  return match === null ? null : `${match[3] ?? ''}.${match[2] ?? ''}.${match[1] ?? ''}`;
}
