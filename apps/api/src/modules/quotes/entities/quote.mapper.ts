import type { Quote } from '@repo/db';
import {
  RecipientSchema,
  recipientFieldsOf,
  totalAfterDiscount,
  type QuoteResponse,
  type Recipient,
} from '@repo/shared';

// Phase 3 has no discounts (a discountCode is refused with CODE_INVALID); phase 10 stores the
// applied amount and replaces this constant.
const NO_DISCOUNT_TIYIN = 0n;

// Telegram: exactly the two keys it always had. Web tabs opened before D-107 read this object with a
// strict schema, so a `fields` key here would stop every Stars and Premium sale in them.
function publicRecipient(recipient: Recipient): QuoteResponse['recipient'] {
  const { username, displayName } = recipient;
  return username === undefined
    ? { displayName, fields: recipientFieldsOf(recipient) }
    : { username, displayName };
}

/**
 * The only place a Quote row becomes the public shape. Fields are listed one by one so cost,
 * maxCost, FX/snapshot ids and markup (all columns of the row) can never reach the wire.
 */
export function toQuoteResponse(row: Quote): QuoteResponse {
  const recipient = RecipientSchema.parse(row.recipient);
  return {
    quoteId: row.id,
    priceTiyin: row.priceTiyin.toString(),
    discountTiyin: NO_DISCOUNT_TIYIN.toString(),
    totalTiyin: totalAfterDiscount(row.priceTiyin, NO_DISCOUNT_TIYIN).toString(),
    expiresAt: row.expiresAt.toISOString(),
    recipient: publicRecipient(recipient),
    currency: 'UZS',
  };
}
