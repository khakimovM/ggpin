import type { Tx } from '@repo/db';

// How many unclear game orders one customer may leave behind (audit E-1). A clear refusal ends the
// supplier's send pause (supplier-pause.ts), so one customer with a player id the supplier refuses
// could turn order after order into NEEDS_REVIEW, and each of them fills the supplier's daily limit
// (supplier-spend.ts) until every game is HELD. With this many unresolved, the customer's next order
// is HELD before its SENDING commit, and waits there until a person has closed one of them. Counted
// from the database: a restart changes nothing. Only for a supplier without an idempotency key
// (hasSupplierOrders); Stars and Premium are never counted nor held.

export const CUSTOMER_REVIEWS_MAX = 2;

/** Such a hold; `why` is in `OrderEvent.note`. */
export const CUSTOMER_REVIEWS_HOLD = {
  kind: 'HOLD',
  reason: 'NO_ADAPTER',
  why: 'the customer has unresolved orders in review at this supplier (CUSTOMER_REVIEWS)',
} as const;

type ReviewsDb = Pick<Tx, '$queryRaw'>;

/**
 * Whether the customer of this order already has CUSTOMER_REVIEWS_MAX other ones unresolved at the
 * supplier: in NEEDS_REVIEW, or with a purchase still without an answer (SENDING), which may
 * become one. Asked twice: before the supplier is asked for a price, and by the SENDING commit under the supplier's advisory lock, so of two orders at the
 * same moment the second one sees the first.
 */
export async function customerReviewsFull(
  db: ReviewsDb,
  adapter: string,
  orderId: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<{ total: string }[]>`
    SELECT COUNT(DISTINCT other."id")::text AS "total"
    FROM "Order" own
    JOIN "Order" other ON other."userId" = own."userId" AND other."id" <> own."id"
    JOIN "FulfillmentAttempt" a ON a."orderId" = other."id" AND a."adapter" = ${adapter}
    WHERE own."id" = ${orderId}
      AND (other."status" = 'NEEDS_REVIEW'
        OR (other."status" = 'PROCESSING' AND a."status" = 'SENDING'))`;
  return Number(rows[0]?.total ?? '0') >= CUSTOMER_REVIEWS_MAX;
}
