import type { Tx } from '@repo/db';
import { SUPPLIER_WORD_ERRORS } from './supplier-refund-cap';

// What a USDT supplier was paid in the last 24 hours, by the database clock (D-108 (7)). An attempt
// counts from its SENDING commit, before anything is sent, and keeps counting while its outcome is
// unclear (SENDING, SENT, UNKNOWN): the money may be gone. A FAILED attempt counts too, unless it is
// PROVEN that the money never left or came back: an owner who refunds a customer by hand does not
// get our balance back by doing so. What the supplier says it gave back has its own daily cap
// (supplier-refund-cap.ts).

/** `FulfillmentAttempt.error` of a FAILED attempt that cost us nothing. */
export const SUPPLIER_UNSPENT_ERRORS: readonly string[] = [
  // The core's own proof before anything left (AttemptsRepository.failProven).
  'NOT_SENT',
  // The supplier's final failed / refunded: in the run, or later out of NEEDS_REVIEW.
  ...SUPPLIER_WORD_ERRORS,
];

type SpendDb = Pick<Tx, '$queryRaw'>;

export async function supplierSpentLast24h(db: SpendDb, adapter: string): Promise<bigint> {
  const rows = await db.$queryRaw<{ total: string }[]>`
    SELECT COALESCE(SUM("costMinor"), 0)::text AS "total" FROM "FulfillmentAttempt"
    WHERE "adapter" = ${adapter}
      AND "createdAt" > timezone('UTC', now()) - interval '24 hours'
      AND NOT ("status" = 'FAILED' AND COALESCE("error", '') = ANY (${[...SUPPLIER_UNSPENT_ERRORS]}::text[]))`;
  return BigInt(rows[0]?.total ?? '0');
}

/**
 * Whether `costMicroUsdt` more fits under the daily limit. Takes the supplier's advisory lock FIRST
 * and holds it to the end of the transaction: two orders committing their attempts at the same
 * moment are summed one after the other (READ COMMITTED: the second sum sees the first attempt).
 * Lock order: the order row, then this lock; nobody who holds it waits for an order row.
 */
export async function fitsSupplierDailyLimit(
  tx: Tx,
  adapter: string,
  costMicroUsdt: bigint,
  maxMicroUsdt: bigint,
): Promise<boolean> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ggpin:supplier-spend:${adapter}`}, 0))`;
  return (await supplierSpentLast24h(tx, adapter)) + costMicroUsdt <= maxMicroUsdt;
}
