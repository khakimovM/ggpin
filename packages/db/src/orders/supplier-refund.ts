import {
  NeedsReviewProofSchema,
  SUPPLIER_NOT_DELIVERED_ERROR,
  SUPPLIER_STATUS_RESPONSE_KEY,
  proofJustifies,
  type SupplierStatusProof,
} from '@repo/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { assertInTransaction, lockWallet, type Tx } from '../ledger/ledger.js';
import { OrderNotFoundError, ReviewProofError, StaleOrderStateError } from './errors.js';
import { failAndRefundOrder, type RefundOutcome } from './order-refund.js';
import {
  UNRESOLVED_ATTEMPT_STATUSES,
  lockOrderRow,
  readDatabaseNow,
  readPayoutState,
} from './payout-state.js';
import { bindSupplierStatus } from './supplier-proof-binding.js';

export interface RefundSupplierOrderInput {
  readonly orderId: string;
  /** The supplier's final FAILED / REFUNDED about the order id stored on the attempt. */
  readonly proof: SupplierStatusProof;
  /** What the attempt keeps of the supplier's answers (no secrets); the proof is added to it. */
  readonly response: Prisma.InputJsonObject;
}

/**
 * The supplier said, finally, that it did not deliver a PROCESSING order and gave our money back
 * (D-108 (4)): the attempt becomes FAILED with that answer, the order PROCESSING -> FAILED ->
 * REFUNDED and the customer gets the REFUND entry, all in the caller's ONE transaction. An order
 * that is already NEEDS_REVIEW leaves it through `resolveNeedsReview` with the same proof.
 *
 * Lock order wallet -> order -> attempt, as every money helper. Under the locks the proof is bound
 * to the order's own rows (`bindSupplierStatus`); the SQL guard `ggpin_attempt_supplier_guard`
 * demands the same match of the stored answer, so neither layer alone is trusted. A second call (or
 * a concurrent one) finds the order no longer PROCESSING: `StaleOrderStateError`, nothing written.
 * After commit the caller deletes `wallet:{userId}` and tells the customer.
 */
export async function failSupplierOrderAndRefund(
  tx: Tx,
  input: RefundSupplierOrderInput,
): Promise<RefundOutcome> {
  assertInTransaction(tx, 'failSupplierOrderAndRefund');
  const { orderId } = input;
  // Checked again at run time: a proof is data, whatever its static type says.
  const parsed = NeedsReviewProofSchema.safeParse(input.proof);
  if (!parsed.success) throw new ReviewProofError('INVALID', orderId);
  const proof = parsed.data;
  if (proof.kind !== 'SUPPLIER_STATUS' || !proofJustifies(proof, 'FAILED')) {
    throw new ReviewProofError('WRONG_KIND', orderId);
  }
  const owner = await tx.order.findUnique({ where: { id: orderId }, select: { userId: true } });
  if (owner === null) throw new OrderNotFoundError(orderId);
  await lockWallet(tx, owner.userId);
  await lockOrderRow(tx, orderId);
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { status: true } });
  if (order?.status !== 'PROCESSING') throw new StaleOrderStateError(orderId, 'PROCESSING');

  const state = await readPayoutState(tx, orderId);
  const attempt = bindSupplierStatus(orderId, proof, state, await readDatabaseNow(tx));
  const closed = await tx.fulfillmentAttempt.updateMany({
    where: { id: attempt.id, status: { in: [...UNRESOLVED_ATTEMPT_STATUSES] } },
    data: {
      status: 'FAILED',
      error: SUPPLIER_NOT_DELIVERED_ERROR,
      response: { ...input.response, [SUPPLIER_STATUS_RESPONSE_KEY]: { ...proof } },
    },
  });
  if (closed.count !== 1) throw new ReviewProofError('MISMATCH', orderId);
  return failAndRefundOrder(tx, {
    orderId,
    from: 'PROCESSING',
    reason: 'ADAPTER_ERROR',
    note: `the supplier did not deliver: ${proof.status}`,
    actor: 'system',
  });
}
