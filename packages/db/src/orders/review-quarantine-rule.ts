import {
  RESTORE_QUARANTINE_ACTION,
  type NeedsReviewOutcome,
  type NeedsReviewProof,
} from '@repo/shared';
import type { Tx } from '../ledger/ledger.js';
import { ReviewProofError } from './errors.js';
import type { VerifiedResolver } from './review-resolver.js';

/**
 * The owner's statement for refunding an order the restore quarantine parked (security audit M-1,
 * owner 2026-12-04): "the hot wallet's outgoing transactions after the restore point and the
 * Fragment history were checked". Kept in the audit row as an acknowledgement; the SQL check
 * Order_quarantine_exit_check demands it at COMMIT.
 */
export const RESTORE_CHECKED_ACKNOWLEDGEMENT = 'RESTORE_CHECKED';

/** The restore quarantine parked this order: its reason, or its ORDER_RESTORE_QUARANTINE row. */
export async function isQuarantinedOrder(
  tx: Tx,
  orderId: string,
  statusReason: string | null,
): Promise<boolean> {
  if (statusReason === 'RESTORE_QUARANTINE') return true;
  const row = await tx.auditLog.findFirst({
    where: { action: RESTORE_QUARANTINE_ACTION, targetType: 'Order', targetId: orderId },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Who may decide a restore-quarantined order, and how (owner 2026-12-04; the SQL check holds the
 * same at COMMIT):
 * - never the reconciler: it reads the RESTORED chain rows (review M1);
 * - FAILED (a refund) only with MANUAL evidence of an OWNER whose code was verified, together with
 *   the RESTORE_CHECKED statement (security audit M-1): the restore may have erased a later attempt
 *   that DID pay, so TON_NOT_SENT and the other automatic proofs, which look only at the rows that
 *   survived, prove nothing here.
 */
export function assertQuarantineExit(input: {
  readonly orderId: string;
  readonly to: NeedsReviewOutcome;
  readonly proof: NeedsReviewProof;
  readonly resolver: VerifiedResolver;
  readonly acknowledgements: readonly string[];
}): void {
  const { orderId, to, proof, resolver } = input;
  if (resolver === null) throw new ReviewProofError('ACTOR_MISMATCH', orderId);
  if (to !== 'FAILED') return;
  if (proof.kind !== 'MANUAL') throw new ReviewProofError('QUARANTINE_NEEDS_MANUAL', orderId);
  if (resolver.otpVerified !== true) throw new ReviewProofError('OWNER_REQUIRED', orderId);
  if (!input.acknowledgements.includes(RESTORE_CHECKED_ACKNOWLEDGEMENT)) {
    throw new ReviewProofError('RESTORE_CHECK_REQUIRED', orderId);
  }
}
