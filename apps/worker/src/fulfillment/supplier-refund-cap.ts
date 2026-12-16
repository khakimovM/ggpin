import type { Tx } from '@repo/db';
import { SUPPLIER_NOT_DELIVERED_ERROR, percentOf, type SupplierStatusProof } from '@repo/shared';

// The most one supplier's own word may refund without a human in 24 hours (D-108, audit M-1). A
// final "failed" / "refunded" gives the customer the money back at once; a supplier whose API says
// so while the top-up went through (a bug, a stolen key) would cost us both. Such orders are outside
// the spend limit on purpose: our balance came back, and customers who type wrong ids must not be
// able to stop the sales of a supplier. So they have a cap of their own, over which an order waits
// for a person in NEEDS_REVIEW. Of that cap one customer may use SUPPLIER_REFUND_USER_SHARE_BPS
// (audit Y-5): else one person with wrong ids would leave everybody else waiting for a person. The
// first such refund of a customer in 24 hours is not held to the share: a single expensive pack may
// be more than that, and one refund is not a pattern.

/** One customer's part of the cap. */
export const SUPPLIER_REFUND_USER_SHARE_BPS = 2_000;

/** `FulfillmentAttempt.error` of an attempt that was closed on the supplier's word alone. */
export const SUPPLIER_WORD_ERRORS: readonly string[] = [
  // In the run (failSupplierOrderAndRefund), or later out of NEEDS_REVIEW (resolveNeedsReview).
  SUPPLIER_NOT_DELIVERED_ERROR,
  'review resolved: SUPPLIER_STATUS' satisfies `review resolved: ${SupplierStatusProof['kind']}`,
];

/** This refund would go over the cap: the whole transaction is rolled back, nothing happened. */
export class SupplierRefundCapError extends Error {
  constructor(
    readonly adapter: string,
    /** Whose limit it is: the supplier's whole cap, or this customer's share of it. */
    readonly scope: 'SUPPLIER' | 'USER' = 'SUPPLIER',
  ) {
    const whose = scope === 'SUPPLIER' ? 'their 24 h cap' : 'the 24 h share of one customer';
    super(`automatic refunds of supplier ${adapter} reached ${whose}`);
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
  { adapter, orderId }: { readonly adapter: string; readonly orderId: string },
  maxMicroUsdt: bigint,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ggpin:supplier-refund:${adapter}`}, 0))`;
  // The 30 days only bound the index range: no supplier is asked about an order for that long.
  const rows = await tx.$queryRaw<{ total: string; own: string; ownOrders: string }[]>`
    SELECT COALESCE(SUM(a."costMinor"), 0)::text AS "total",
      COALESCE(SUM(a."costMinor") FILTER (WHERE o."userId" = me."userId"), 0)::text AS "own",
      COUNT(DISTINCT o."id") FILTER (WHERE o."userId" = me."userId")::text AS "ownOrders"
    FROM "FulfillmentAttempt" a
    JOIN "Order" o ON o."id" = a."orderId"
    JOIN "Order" me ON me."id" = ${orderId}
    WHERE a."adapter" = ${adapter}
      AND a."createdAt" > timezone('UTC', now()) - interval '30 days'
      AND a."status" = 'FAILED' AND a."error" = ANY (${[...SUPPLIER_WORD_ERRORS]}::text[])
      AND EXISTS (SELECT 1 FROM "OrderEvent" e WHERE e."orderId" = a."orderId"
        AND e."to" = 'REFUNDED' AND e."createdAt" > timezone('UTC', now()) - interval '24 hours')`;
  const [row] = rows;
  if (row === undefined) throw new Error('the refunds of the supplier could not be summed');
  if (BigInt(row.total) > maxMicroUsdt) throw new SupplierRefundCapError(adapter);
  const share = percentOf(maxMicroUsdt, SUPPLIER_REFUND_USER_SHARE_BPS, 'down');
  if (BigInt(row.ownOrders) > 1n && BigInt(row.own) > share) {
    throw new SupplierRefundCapError(adapter, 'USER');
  }
}
