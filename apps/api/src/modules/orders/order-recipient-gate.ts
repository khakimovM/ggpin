import { storedRecipientView } from '@repo/shared';
import { gameRecipientGap } from '../recipients/game-recipient';
import type { QuoteForOrder } from './orders.repository';

/**
 * Why a quote's recipient could not be re-checked by fulfillment before it pays (CLAUDE.md invariant
 * 8), or null when it can. Such a quote (written by hand, under an older rule, or before the
 * product's form changed) must not take the customer's money. The answer is for the log: it names
 * keys, never a value.
 *
 * - The provider's handle: required for both kinds; one of spaces is no handle (re-audit N2).
 * - Telegram: a readable username to check the handle against (review M3).
 * - Game: a recipient that fits the product's form (game-recipient.ts).
 * - Any other delivery type is refused: nothing here knows what its recipient needs. A type is sold
 *   only once it has its own rule in this function.
 */
export function recipientGap(
  quote: Pick<QuoteForOrder, 'providerRef' | 'recipient' | 'product'>,
): string | null {
  const { deliveryType, inputSchema } = quote.product;
  if (deliveryType !== 'TG_USERNAME' && deliveryType !== 'GAME_ID') {
    return `of a ${deliveryType} product has no recipient rule`;
  }
  const product = deliveryType === 'GAME_ID' ? 'a game product' : 'a Telegram product';
  const missing = (what: string): string => `of ${product} has no ${what}`;

  if ((quote.providerRef ?? '').trim() === '') return missing('providerRef');
  if (deliveryType === 'TG_USERNAME') {
    const username = storedRecipientView(quote.recipient)?.fields['username'];
    return username === undefined ? missing('username') : null;
  }
  const gap = gameRecipientGap(inputSchema, quote.recipient);
  return gap === null ? null : missing(gap);
}
