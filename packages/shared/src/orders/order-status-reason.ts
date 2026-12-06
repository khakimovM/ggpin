// Why an order sits in HELD / NEEDS_REVIEW / FAILED. Stored in `Order.statusReason` and read by
// the owner CLI, the reconciler and the alert renderers. INTERNAL: OrderSchema has no such field,
// the customer only sees the status group (docs/04 "Buyurtma holatlari klientda"). A closed list
// on purpose: a free-text reason cannot be counted, alerted on or translated.
import { z } from 'zod';

export const ORDER_STATUS_REASONS = [
  // HELD: the real cost is above the ceiling stored on the order (`Order.maxCostMinor`).
  'PRICE_ABOVE_MAX',
  // HELD: the TON_MAX_PER_ORDER_NANO / rolling 24 h TON_MAX_DAILY_NANO limit would be crossed.
  'LIMIT_PER_ORDER',
  'LIMIT_DAILY',
  // HELD: the hot wallet cannot cover the payment plus the fee reserve.
  'LOW_BALANCE',
  // HELD: no healthy adapter for the product's route (production has no real fallback, Q20).
  'NO_ADAPTER',
  // FAILED + refund, proven "not sent": the recipient changed (providerRef differs) or is gone.
  'RECIPIENT_CHANGED',
  'RECIPIENT_GONE',
  // HELD after the last pre-send retry (Q22) or NEEDS_REVIEW after an unexpected provider answer.
  'ADAPTER_ERROR',
  // NEEDS_REVIEW: the chain confirmation did not arrive within TON_CONFIRM_TIMEOUT_MS.
  'CONFIRM_TIMEOUT',
  // FAILED + refund: HELD longer than HELD_MAX_AGE_MS (Q5).
  'HELD_EXPIRED',
  // NEEDS_REVIEW: parked by the owner's restore quarantine after a database restore (it was PAID,
  // QUEUED, HELD or PROCESSING). Only `restore_quarantine` sets it; a later FAILED keeps it.
  'RESTORE_QUARANTINE',
] as const;

export const orderStatusReasonSchema = z.enum(ORDER_STATUS_REASONS);
export type OrderStatusReason = z.infer<typeof orderStatusReasonSchema>;

/**
 * Parked by the restore quarantine and not decided yet (owner decision 2026-12-04, review M3): no
 * ORDER_REVIEW notice to the customer and no `needsReview` alert to the owner while this holds.
 * The order's later outcome (DELIVERED, refund) is told as usual.
 */
export function isRestoreQuarantined(order: {
  readonly status: string;
  readonly statusReason: string | null;
}): boolean {
  return order.status === 'NEEDS_REVIEW' && order.statusReason === 'RESTORE_QUARANTINE';
}
