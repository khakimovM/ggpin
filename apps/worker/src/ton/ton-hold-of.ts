import { ATTEMPT_HOLD_ERRORS } from '@repo/shared';
import type { PrismaService } from '../infra/prisma/prisma.service';
import type { TonHoldReason } from './ton-payout';
import { holdReasonOf, type HoldError } from './ton-sign-guards';

// TonTransferRepository.tonHoldOf's query, kept apart so the repository stays one readable file
// (split at 300 lines after the K6 + K8 merge). No behaviour of its own.

type Client = Pick<PrismaService['client'], 'order' | 'fulfillmentAttempt'>;

/** A TON hold of an order: its reason, the attempt that was failed by it and that attempt's error. */
export interface TonHold {
  readonly reason: TonHoldReason;
  readonly attemptId: string;
  /** Which hold it was (K8: WALLET_COMPROMISED also re-sends the critical alert on a replay). */
  readonly error: HoldError;
}

/**
 * The TON hold of a HELD order and the attempt it failed, or null: a replay re-sends that
 * hold's notices under the same ids, a later hold (another attempt) gets new ones (review m7).
 * The order's LATEST attempt must be that hold (S4 CR m4): an older TON hold followed by a hold
 * of another kind (the core's TON_NOT_SENT_*) is not this order's hold any more.
 */
export async function tonHoldOf(db: Client, orderId: string): Promise<TonHold | null> {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { status: true, statusReason: true },
  });
  if (order?.status !== 'HELD') return null;
  const attempt = await db.fulfillmentAttempt.findFirst({
    where: { orderId },
    orderBy: { attemptNo: 'desc' },
    select: { id: true, status: true, error: true },
  });
  // The shared list (packages/shared attempt-limit.ts) is exactly the errors hold() writes; the
  // core's own TON_NOT_SENT_* holds are not the TON module's (isAttemptHoldError counts both).
  const error: HoldError | undefined = ATTEMPT_HOLD_ERRORS.find(
    (known) => known === attempt?.error,
  );
  if (attempt?.status !== 'FAILED' || error === undefined) return null;
  const reason = holdReasonOf(error);
  return order.statusReason === reason ? { reason, attemptId: attempt.id, error } : null;
}
