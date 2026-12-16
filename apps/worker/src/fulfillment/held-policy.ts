import { CORE_HOLD_NOTE_PREFIX, type OrderStatusReason } from '@repo/shared';
import { heldNotices, type TonNotice } from '../ton/ton-notices';
import type { TonNotSentReason } from '../ton/ton-payout';

export { heldAtOrNow } from '../ton/held-at';

// Who held an order and what is said about it (rules/45: a hold is never silent; plan 6.3).
//
// Two kinds of holds exist, told apart by the HELD OrderEvent's note:
// - ATTEMPT holds: an attempt was failed and the order held in one transaction, by the TON module
//   before signing (limits, balance, payee allowlist: S5 writes the note `ton: ...`) or by the core
//   when the wallet stayed unusable through the last retry (TON_NOT_SENT_*).
// - CORE holds: the core held the order before any attempt existed (price above the ceiling, no
//   adapter, a refused or failing prepare, the attempt cap).
//
// Both kinds send the same notices (heldNotices, K6 / S6 audit M-1 (a)): the customer's "being
// checked" per order, and the owner's `held` alert GROUPED per reason and hour of the hold
// (`<reason>_<hour>`; LIMIT_DAILY also `tonDailyLimit` per Tashkent day). The hour is the HELD
// event's (latestHeldAtMs), so a replay repeats the ids; every held order stays in the review queue.
//
// Hold reasons (closed list, OrderStatusReason):
//   PRICE_ABOVE_MAX  core: the provider asks more than the order's stored maxCostMinor
//   NO_ADAPTER       core: no enabled, healthy route in the order's cost currency (the router
//                    filters by currency first, S7 M1), or prepared in another currency; the
//                    customer's unresolved orders at the supplier (supplier-customer-reviews.ts)
//   LIMIT_PER_ORDER  core: SUPPLIER_MAX_PER_ORDER_MICRO_USDT; TON module: TON_MAX_PER_ORDER_NANO
//   LIMIT_DAILY      TON module: TON_MAX_DAILY_NANO (rolling 24 h); core: the supplier's rolling 24 h
//                    sum over SUPPLIER_MAX_DAILY_MICRO_USDT, at the SENDING commit (D-108 (7))
//   LOW_BALANCE      TON module: balance below amount + fee reserve
//   ADAPTER_ERROR    core: prepare failed on the last retry, prepare REFUSED, a bad instruction
//                    (payee outside FRAGMENT_PAY_ADDRESSES included), no PURCHASE, the attempt
//                    cap, the wallet unusable on the last retry, a refused SENDING row, a job
//                    failed for good before any attempt, a re-check by another adapter refused
//                    because the recipient confirmation is older than RECHECK_MAX_AGE_MS (S7 m3,
//                    an operator decides), the pack's supplier code is no longer the one the quote
//                    was priced for (SUPPLIER_SKU_CHANGED, D-108); TON module (second layer): payee
//                    not in FRAGMENT_PAY_ADDRESSES

// The attempt cap's rule, the core hold's note and the not-sent error prefix are the shared ones
// (packages/shared orders/attempt-limit.ts, phase 5 S9b): the owner CLI counts with the same code.

/** The note of the core's attempt hold after the wallet stayed unusable through the last retry. */
export const NOT_SENT_HOLD_NOTE = 'ton: not sent through the last retry';

/**
 * K8 SA L1: the same hold when the K8 incident lock (ton-wallet-compromise.ts) stayed busy through
 * the last retry (55P03 on every try). Its own note, so the review queue and the order's history
 * name the cause (the attempt's error is `TON_NOT_SENT_K8_LOCK_BUSY`): someone holds the wallet
 * incident lock EXCLUSIVE (an owner incident resolve or rotation), not an ordinary busy wallet.
 */
export const K8_LOCK_BUSY_HOLD_NOTE =
  'ton: not sent through the last retry (K8_LOCK_BUSY: wallet incident lock held elsewhere)';

/** The note of a not-sent hold for the TON module's reason (TonNotSentReason). */
export function notSentHoldNote(reason: TonNotSentReason): string {
  return reason === 'K8_LOCK_BUSY' ? K8_LOCK_BUSY_HOLD_NOTE : NOT_SENT_HOLD_NOTE;
}

export function isCoreHold(note: string | null): boolean {
  return note !== null && note.startsWith(CORE_HOLD_NOTE_PREFIX);
}

/** What the customer and the owner hear about one hold made at `heldAtMs` (stable job ids). */
export function holdNotices(
  orderId: string,
  reason: OrderStatusReason,
  heldAtMs: number,
): TonNotice[] {
  return heldNotices(orderId, reason, heldAtMs);
}

/**
 * The same for a hold the CORE made, before any attempt. Its LIMIT_DAILY is a supplier's USDT limit
 * (SUPPLIER_MAX_DAILY_MICRO_USDT), so the hot wallet's `tonDailyLimit` alert would be false: the
 * grouped `held` alert names the reason.
 */
export function coreHoldNotices(
  orderId: string,
  reason: OrderStatusReason,
  heldAtMs: number,
): TonNotice[] {
  return holdNotices(orderId, reason, heldAtMs).filter(
    (notice) => notice.kind !== 'ALERT' || notice.alert !== 'tonDailyLimit',
  );
}

/** An order left PROCESSING with an unknown outcome (the TON module's shape for the same event). */
export function reviewNotices(orderId: string): TonNotice[] {
  return [
    { kind: 'ORDER_REVIEW', orderId },
    { kind: 'ALERT', alert: 'needsReview', refId: orderId },
  ];
}

/**
 * CRITICAL money anomaly (plan 28, D-64 (6)): the order has no PURCHASE debit of what it cost, so
 * nothing is paid out and the order is held. refId = the order: stable, a repeat is one alert.
 */
export function noPurchaseNotice(orderId: string): TonNotice {
  return { kind: 'ALERT', alert: 'orderNoPurchase', refId: orderId };
}

/** The customer was refunded on the supplier's word alone: the owner may check it (audit M-1). */
export function supplierRefundedNotice(orderId: string): TonNotice {
  return { kind: 'ALERT', alert: 'supplierOrderRefunded', refId: orderId };
}

/** Over the daily cap of such refunds: this one waits for a person (supplier-refund-cap.ts). */
export function supplierRefundCapNotice(orderId: string): TonNotice {
  return { kind: 'ALERT', alert: 'supplierRefundLimit', refId: orderId };
}

export function deliveredNotice(orderId: string): TonNotice {
  return { kind: 'ORDER_DELIVERED', orderId };
}
