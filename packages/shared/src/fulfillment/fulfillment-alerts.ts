// Owner alerts raised by order fulfillment (docs/06 "Limitlar va ogohlantirishlar"). They travel
// the same `notify` job as the bank-feed alerts (`OWNER_ALERT`); `OwnerAlertKind` in notify.ts is
// the union of both lists. The API renders the text from the row the `refId` names (the order,
// the transfer...) in Uzbek and sends it to every partner (D-53); the worker only says WHAT
// happened. The text never contains a cookie, a mnemonic or a full wallet address.
import { z } from 'zod';
import { EPISODE_HOUR_MS, EPISODE_PERIOD_MS } from '../episode-periods';
import { SUPPLIER_ALERT_KINDS } from './supplier-alerts';

export const FULFILLMENT_ALERT_KINDS = [
  // An order left PROCESSING with an unknown outcome: money may or may not have gone out.
  'needsReview',
  // An order is HELD (price above the ceiling, a limit, no adapter...): the reason is in the row.
  'held',
  // A HELD order outlived HELD_MAX_AGE_MS and was refunded (Q5).
  'heldExpiredRefunded',
  // An operator or the reconciler resolved a NEEDS_REVIEW order.
  'reviewResolved',
  // Fragment session: first failure of an outage (once per death) and the recovery.
  'fragmentSessionDead',
  'fragmentSessionRestored',
  // Fragment answered with a shape we do not know: the adapter is DOWN until fixed.
  'fragmentAdapterDown',
  // Hot wallet: balance under TON_MIN_BALANCE_ALERT_NANO, a TON limit refused a payment, a seqno
  // moved without a transaction of ours (someone else used the wallet: critical).
  'tonLowBalance',
  'tonDailyLimit',
  'tonSeqnoUnmatched',
  // A transfer is CONSUMED_UNMATCHED and its order is stuck in NEEDS_REVIEW: there is no refund
  // path until a human has found out whether the money left (docs/06 runbook). CRITICAL; the alert
  // is emitted by the reconciler (S9), only the key exists here.
  'tonConsumedUnmatched',
  // A transfer is BOUNCED: the destination aborted our message and the value came back (owner
  // decision A1, D-59). The order is held for review. Emitted by the TON module (S5) when the
  // bounce is found while the payout is watched, and by the reconciler (S9), CRITICAL, when it is
  // found late (the transfer was already CONFIRMED). The bounce facts the owner's proof needs are
  // in `FulfillmentAttempt.response.ton.bounce` (refId = the transfer).
  'tonBounced',
  // CRITICAL: the hot wallet's one unresolved transfer (refId) stays unresolved past
  // TON_CONFIRM_TIMEOUT_MS, so every later TON payout waits (WALLET_BUSY) until the reconciler or
  // the owner decides it (review M4, audit L3). Once per blocking transfer.
  'tonWalletBlocked',
  // CRITICAL: a second chain source (TON_EXPIRY_WITNESSES) saw our message, or the seqno used,
  // while the primary source said the message never went out (review m3). The order went to
  // review instead of EXPIRED; one of the two sources lies or lags (refId = the transfer).
  'tonWitnessConflict',
  // CRITICAL (K4 review finding 2): an expiry witness lists the transactions of a recorded bounce at
  // the very (lt, hash) the primary source gave, but with another content (the S12 bounce check,
  // WITNESS_DISAGREES). One of the sources lies; the order stays in review and the bounce is NOT
  // verified (no TON_BOUNCED refund). refId = the transfer (one alert per transfer).
  'tonBounceWitnessDisagrees',
  // A recorded bounce stayed unverified (a source does not list it, the chain does not hold, a read
  // fails) for longer than BOUNCE_UNVERIFIED_ALERT_AFTER_MS: the customer's refund waits. GROUPED:
  // refId = the hour (since the epoch) of the reconciler's look, one alert per hour while any
  // bounce is stuck (K4 review finding 2; the manual exit path is in docs/06).
  'tonBounceUnverified',
  // An owner resolved a CONSUMED_UNMATCHED transfer as SENT_ELSEWHERE: value left the wallet to an
  // address that is not ours, so the wallet is compromised (owner decision A3). CRITICAL security
  // incident; emitted by the owner CLI (S10) right after the resolution commits.
  'tonWalletCompromised',
  // One waiting fulfill-order job has not been taken for 5 minutes since the API watchdog first saw
  // it: the worker is down or not taking jobs (emitted even while the heartbeat is alive, e.g. a
  // crash loop; one alert per stuck episode, docs/07).
  'queueStuck',
  'workerDown',
  // The bankfeed container's process heartbeat (`bankfeed:process-heartbeat`, D-76 (4)) is gone:
  // incoming P2P money is no longer matched. The same watch as workerDown with its own sighting
  // and refId (the last sighting, epoch ms): one alert per outage, in every BANK_FEED_MODE.
  'bankfeedDown',
  // CRITICAL money anomaly (D-64 (6)): a PAID order's PURCHASE entry is missing or its amount does
  // not match. Nothing was sent; the order is HELD and stays with the owner (no automatic release,
  // no refund). refId = the order (one per order).
  'orderNoPurchase',
  // CRITICAL (D-64 (6)): a database guard (GG001) refused a write of the order reconciler. Never
  // retried automatically, never swallowed. refId = `<orderId>_<step or transferId>`.
  'reconcileGuardRefused',
  // CRITICAL (D-64 (7)): a transfer counted as "not sent" (EXPIRED or CONSUMED_UNMATCHED) was later
  // found on the chain: money may have left twice. The order and the ledger are not touched.
  // refId = the transfer.
  'tonLateConfirmed',
  // Phase 5 S8 stage 2 (owner 2026-12-02, Q-3 B): Fragment's confirmReq failed every try AFTER the
  // order was DELIVERED on chain. Nothing is resent or refunded; the owner checks Fragment by hand.
  // refId = the order.
  'fragmentConfirmFailed',
  // D-87 (5): a pack's fixed price fell below its loss floor (cost + TON fee + minimum margin +
  // the worst-case reward reserve, `fixedPriceFloorTiyin`; the pack is not sold until
  // the cost falls back or the owner changes the price), and the recovery. Raised by the worker's
  // fixed-price watch after each cost sync; refId = `<skuId>_<UTC day>` (one per pack and day).
  'fixedPriceBelowFloor',
  'fixedPriceRestored',
  // D-108: a game supplier's balance, plans and API key (supplier-alerts.ts).
  ...SUPPLIER_ALERT_KINDS,
  // D-108 (audit M-1): the customer was refunded without a human because the supplier says, finally,
  // that it did not deliver. refId = the order.
  'supplierOrderRefunded',
  // CRITICAL: such refunds reached their 24 h cap (SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT): this
  // order is not refunded and stays in NEEDS_REVIEW. refId = the order (one per order).
  'supplierRefundLimit',
] as const;

export const FulfillmentAlertKindSchema = z.enum(FULFILLMENT_ALERT_KINDS);
export type FulfillmentAlertKind = z.infer<typeof FulfillmentAlertKindSchema>;

/** How long a recorded bounce may stay unverified before `tonBounceUnverified` (K4 review, 2). */
export const BOUNCE_UNVERIFIED_ALERT_AFTER_MS = 6 * EPISODE_HOUR_MS;

/** The grouped `tonBounceUnverified` refId: the hour since the epoch of the look at `nowMs`. */
export function bounceUnverifiedAlertRef(nowMs: number): string {
  return String(Math.floor(nowMs / EPISODE_HOUR_MS));
}

/** The hour of a `tonBounceUnverified` refId, or null when it is not that shape. */
export function parseBounceUnverifiedRef(refId: string): number | null {
  return /^\d{1,10}$/.test(refId) ? Number(refId) : null;
}

/**
 * The refId of a fixed-price alert (D-87 (5)): `<skuId>_<UTC day>` (the day of
 * EPISODE_PERIOD_MS.abandoned, the `_<day>` period the api checks in notify-worker-refs.ts). The
 * notify job id is built from it, so BullMQ lets at most one alert of each kind through per pack
 * and UTC day.
 */
export function fixedPriceAlertRef(skuId: string, nowMs: number): string {
  return `${skuId}_${String(Math.floor(nowMs / EPISODE_PERIOD_MS.abandoned))}`;
}
