import type { Tx } from '@repo/db';
import { SUPPLIER_NOT_DELIVERED_ERROR, type SupplierStatusProof } from '@repo/shared';

// The most one supplier's own word may refund without a human in 24 hours (D-108, audit M-1). A
// final "failed" / "refunded" gives the customer the money back at once; a supplier whose API says
// so while the top-up went through (a bug, a stolen key) would cost us both. Such orders are outside
// the spend limit on purpose: our balance came back, and customers who type wrong ids must not be
// able to stop the sales of a supplier. So they have a cap of their own, over which an order waits
// for a person in NEEDS_REVIEW.

/** `FulfillmentAttempt.error` of an attempt that was closed on the supplier's word alone. */
export const SUPPLIER_WORD_ERRORS: readonly string[] = [
  // In the run (failSupplierOrderAndRefund), or later out of NEEDS_REVIEW (resolveNeedsReview).
  SUPPLIER_NOT_DELIVERED_ERROR,
  'review resolved: SUPPLIER_STATUS' satisfies `review resolved: ${SupplierStatusProof['kind']}`,
];

/** This refund would go over the cap: the whole transaction is rolled back, nothing happened. */
export class SupplierRefundCapError extends Error {
  constructor(readonly adapter: string) {
    super(`automatic refunds of supplier ${adapter} reached their 24 h cap`);
    this.name = 'SupplierRefundCapError';
  }
}

/**
 * Called LAST in the transaction that refunds on the supplier's word: the sum includes that refund.
 * The supplier's advisory lock is held to the end of the transaction, so refunds settling at the
 * same moment are summed one after the other (READ COMMITTED: the second sum sees the first one).
 * Lock order: wallet, order, attempt, then this lock; its holder waits for no row any more.
 *
 * Counted by the time of the REFUND, not of the attempt: an order refunded days later counts now.
 */
export async function assertSupplierRefundCap(
  tx: Tx,
  adapter: string,
  maxMicroUsdt: bigint,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ggpin:supplier-refund:${adapter}`}, 0))`;
  // The 30 days only bound the index range: no supplier is asked about an order for that long.
  const rows = await tx.$queryRaw<{ total: string }[]>`
    SELECT COALESCE(SUM(a."costMinor"), 0)::text AS "total" FROM "FulfillmentAttempt" a
    WHERE a."adapter" = ${adapter}
      AND a."createdAt" > timezone('UTC', now()) - interval '30 days'
      AND a."status" = 'FAILED' AND a."error" = ANY (${[...SUPPLIER_WORD_ERRORS]}::text[])
      AND EXISTS (SELECT 1 FROM "OrderEvent" e WHERE e."orderId" = a."orderId"
        AND e."to" = 'REFUNDED' AND e."createdAt" > timezone('UTC', now()) - interval '24 hours')`;
  if (BigInt(rows[0]?.total ?? '0') > maxMicroUsdt) throw new SupplierRefundCapError(adapter);
}
