import type { SupplierStatusProof } from '@repo/shared';
import { ReviewProofError } from './errors.js';
import {
  UNRESOLVED_ATTEMPT_STATUSES,
  type PayoutAttempt,
  type PayoutState,
} from './payout-state.js';

/**
 * Binds a supplier's final status to the one attempt of the order it is about (D-108 (4)). The state
 * must be read under the order lock. Either exit uses it: COMPLETED delivers, FAILED / REFUNDED
 * refund; which status may justify which exit is `proofJustifies`, checked by the caller.
 *
 * - the attempt is this order's, made through this adapter, and the id the proof names is the id
 *   stored on it (`supplierOrderId`, written once): an attempt without an id proves nothing, so
 *   "we did not find it in their list" can never refund;
 * - it is in flight, no other attempt of the order is in flight or CONFIRMED, and no TON transfer of
 *   the order may have paid (EXPIRED without a late chain fact is the only harmless one);
 * - the supplier was asked after the attempt was committed and not "in the future", by the
 *   database's clock: an answer older than the attempt is about something else.
 * Anything else is `ReviewProofError` and nothing is written.
 */
export function bindSupplierStatus(
  orderId: string,
  proof: SupplierStatusProof,
  state: PayoutState,
  now: Date,
): PayoutAttempt {
  const own = state.attempts.find(
    (a) => a.adapter === proof.adapter && a.supplierOrderId === proof.supplierOrderId,
  );
  const observedAt = Date.parse(proof.observedAt);
  if (
    own === undefined ||
    !UNRESOLVED_ATTEMPT_STATUSES.includes(own.status) ||
    !(observedAt >= own.createdAt.getTime() && observedAt <= now.getTime())
  ) {
    throw new ReviewProofError('MISMATCH', orderId);
  }
  const otherPayout =
    state.attempts.some((a) => a.id !== own.id && a.status !== 'FAILED') ||
    state.transfers.some((t) => t.status !== 'EXPIRED' || t.late);
  if (otherPayout) throw new ReviewProofError('LIVE_PAYOUT', orderId);
  return own;
}
