import { z } from 'zod';
import { parsePrices, priceLabelOf } from '../adapters/buypin/buypin-parsers';
import { comparableFormValue } from '../adapters/supplier-orders';

// The answers to our ASSUMPTIONS about BuyPin (docs/suppliers/buypin.md §3a), as counts: the masked
// shape of a value cannot tell whether `product_id` is the pack id of their price list or a number of
// their own. Counts and field names only, never a value.

/** How a price list names its currency, and how many of its packs we would price. */
export function priceFacts(json: unknown) {
  let priced = 0;
  try {
    priced = parsePrices(json).size;
  } catch {
    // Not a price list we can read: none.
  }
  return { ...priceLabelOf(json), priced };
}

const RowsSchema = z.object({ data: z.array(z.record(z.string(), z.unknown())) });
const IdsSchema = z.object({ data: z.array(z.object({ id: z.string() })) });

const textOf = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : null;

/**
 * The last orders against the packs of the price lists just read and the player of this run: how many
 * rows name a pack we know, how many name this player (buy one pack for that player first, then
 * record), and how many carry a time with its zone.
 */
export function orderFacts(json: unknown, lists: readonly unknown[], player: string | null) {
  const rows = RowsSchema.safeParse(json).data?.data ?? [];
  const packs = new Set(
    lists.flatMap((list) => IdsSchema.safeParse(list).data?.data.map(({ id }) => id) ?? []),
  );
  const count = (is: (row: Readonly<Record<string, unknown>>) => boolean): number =>
    rows.filter(is).length;
  const samePlayer = (value: string | null): boolean =>
    player !== null && value !== null && comparableFormValue(value) === comparableFormValue(player);
  return {
    rows: rows.length,
    productIdIsAPackOfThePriceLists: count((row) => packs.has(textOf(row['product_id']) ?? '')),
    gameUserIdIsThePlayer:
      player === null ? 'not asked' : count((row) => samePlayer(textOf(row['game_user_id']))),
    createdAtHasAZone: count(
      (row) => z.iso.datetime({ offset: true }).safeParse(row['created_at']).success,
    ),
  };
}
