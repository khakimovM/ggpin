import { isUniqueViolation } from '../bank-feed/prisma-errors';
import { isGuardRefusal, isLockNotAvailable, isOrderPayloadDuplicate } from './ton-db-errors';
import type { TonStopReason } from './ton-payout';

// The signing transaction's errors that are a known "nothing signed" answer
// (TonTransferRepository.signAndStore). Postgres rolled the whole transaction back, so the signed
// message (if any) was never stored and never broadcast; anything not listed here is thrown.
// Kept apart from the repository so that file stays one readable file (K8 SA L1).

/** What a known signing-transaction error means; every kind signed and stored nothing. */
export type SignErrorResult =
  /** Another order's live transfer carries this payload: the unique index refused it (SA M-2). */
  | { readonly kind: 'DUPLICATE_PAYLOAD' }
  /** Another message of the wallet is unresolved, or the seqno is taken: the DB fence held. */
  | { readonly kind: 'BUSY' }
  /**
   * K8 L-a / SA L1: the K8 incident lock (ton-wallet-compromise.ts) was held EXCLUSIVE elsewhere
   * past COMPROMISE_LOCK_WAIT_MS (55P03). Told apart from BUSY so that a hold after the last
   * retry names this cause (fulfill-ton.runner.ts: `TON_NOT_SENT_K8_LOCK_BUSY`).
   */
  | { readonly kind: 'K8_LOCK_BUSY' }
  | { readonly kind: 'STOPPED'; readonly reason: Extract<TonStopReason, 'GUARD_REFUSED'> };

/** The known answer for an error of the signing transaction, or null (the caller rethrows). */
export function signErrorResult(error: unknown): SignErrorResult | null {
  // Checked before the generic unique violation: it is one too, on its own index.
  if (isOrderPayloadDuplicate(error)) return { kind: 'DUPLICATE_PAYLOAD' };
  if (isUniqueViolation(error)) return { kind: 'BUSY' };
  // The order or the attempt moved between our checks and the insert (the guard re-checks).
  if (isGuardRefusal(error)) return { kind: 'STOPPED', reason: 'GUARD_REFUSED' };
  if (isLockNotAvailable(error)) return { kind: 'K8_LOCK_BUSY' };
  return null;
}
