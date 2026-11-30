import type { Tx } from '../ledger/ledger.js';

/**
 * The CONFIRMED P2P_CARD money of one card, automatic and review credits alike: exactly the sum
 * the migration 12 card cap (`ggpin_payment_card_cap_check`) holds to `TopupCard.receiveLimitTiyin`.
 * A payment's card is its bank message's card, else (no bank message: a review credit by user)
 * its intent's. CANCELLED (reversed) payments do not count. The matcher reads it under the card's
 * advisory lock and sends a credit that would pass the limit to review (CARD_LIMIT) before the
 * database would refuse it at COMMIT (GG006). Change both together: a test holds them equal.
 */
export async function confirmedCardCreditTiyin(db: Tx, cardId: string): Promise<bigint> {
  const [row] = await db.$queryRaw<{ total: bigint }[]>`
    SELECT (
      (SELECT COALESCE(sum(p."amountTiyin"), 0)
         FROM "BankMessage" bm JOIN "Payment" p ON p."bankMessageId" = bm."id"
        WHERE bm."cardId" = ${cardId} AND p."provider" = 'P2P_CARD' AND p."status" = 'CONFIRMED')
      + (SELECT COALESCE(sum(p."amountTiyin"), 0)
         FROM "PaymentIntent" i JOIN "Payment" p ON p."intentId" = i."id"
        WHERE i."cardId" = ${cardId} AND p."bankMessageId" IS NULL
          AND p."provider" = 'P2P_CARD' AND p."status" = 'CONFIRMED')
    )::bigint AS "total"`;
  return row?.total ?? 0n;
}
