import { SupplierOrderIdSchema } from '@repo/shared';
import { z } from 'zod';
import { SUPPLIER_LOOKUP_MAX_SKEW_MS, comparableFormValue } from '../supplier-orders';
import { buypinGameNeedsZone } from './buypin-games';
import type { BuypinPlayer } from './buypin-player';
import type { BuypinSku } from './buypin-sku';

// What BuyPin says about an order (docs/suppliers/buypin.md §3a). The created order and its status
// are documented with examples; a row of GET /orders is NOT, so its field names are an ASSUMPTION
// (those of their documented webhook, plus `created_at`) and a row without them makes the whole list
// unreadable: an order we could not find by guessing goes to a person, never to a refund.

/** Their examples write ids as text; a whole number is read as the same text. */
const Text = z.union([z.string(), z.number().int().nonnegative().transform(String)]);
const OrderId = Text.pipe(SupplierOrderIdSchema);

const CreatedSchema = z.object({
  success: z.literal(true),
  // An unreadable pack id must not cost us the order id beside it.
  data: z.object({ order_id: OrderId, product_id: Text.nullish().catch(null) }),
});

/**
 * The id of the order a POST created, or null: no id can be read, or the answer is about another
 * pack than the one we asked for. Null never means "not created".
 */
export function parseCreatedOrder(json: unknown, productId: string): string | null {
  const data = CreatedSchema.safeParse(json).data?.data;
  if (data === undefined) return null;
  const named = data.product_id ?? null;
  return named === null || named === productId ? data.order_id : null;
}

export type BuypinOrderState = 'PENDING' | 'COMPLETED' | 'FAILED' | 'REFUNDED';

/** Their table of statuses. The four final ones "never change". */
const FINAL: ReadonlyMap<string, BuypinOrderState> = new Map([
  ['completed', 'COMPLETED'],
  ['delivered', 'COMPLETED'],
  ['failed', 'FAILED'],
  ['refunded', 'REFUNDED'],
]);

const StatusSchema = z.object({
  success: z.literal(true),
  data: z.object({ order_id: OrderId, status: z.string().min(1).max(64) }),
});

/**
 * The order the ANSWER names and its state, or null for an unknown shape. A status we do not know is
 * PENDING, as their guide says ("treat any status you don't know as still in progress"): it can only
 * end in NEEDS_REVIEW, never in a delivery or a refund.
 */
export function parseOrderStatus(
  json: unknown,
): { readonly orderId: string; readonly state: BuypinOrderState } | null {
  const data = StatusSchema.safeParse(json).data?.data;
  if (data === undefined) return null;
  return { orderId: data.order_id, state: FINAL.get(data.status) ?? 'PENDING' };
}

const PageSchema = z.object({
  success: z.literal(true),
  data: z.array(z.unknown()),
  meta: z.object({
    current_page: z.number().int().positive(),
    last_page: z.number().int().positive(),
  }),
});

/** Enough of a row to tell that it is NOT ours. */
const RowSchema = z.object({ order_id: OrderId, product_id: Text, game_user_id: Text.nullable() });
/** A row that may be ours needs all of this. */
const OurRowSchema = z.object({
  order_id: OrderId,
  game_zone_id: Text.nullish(),
  created_at: z.iso.datetime({ offset: true }),
});

/** Another order of ours, by the id BuyPin gave us when we bought it. */
export interface BuypinKnownOrder {
  readonly orderId: string;
  readonly sku: BuypinSku;
  readonly player: BuypinPlayer;
  readonly sentAt: Date;
}

export interface OrderWanted {
  readonly sku: BuypinSku;
  readonly player: BuypinPlayer;
  /** Inclusive, already widened for a clock that differs from ours. */
  readonly from: Date;
  readonly to: Date;
  readonly known: readonly BuypinKnownOrder[];
}

export interface OrderListPage {
  readonly page: number;
  readonly lastPage: number;
  /** The orders of the page that could be the wanted one. */
  readonly orderIds: readonly string[];
  /** The page has at least one order of ours whose id we know. */
  readonly showsKnown: boolean;
}

const sameValue = (a: string, b: string): boolean =>
  comparableFormValue(a) === comparableFormValue(b);

/** How long after its attempt was committed an order may have reached BuyPin (a send of ours is bounded). */
const KNOWN_SENT_WITHIN_MS = 2 * 60_000;

/**
 * Does the row of an order we know say what we bought? If not, the field names do not mean what we
 * think (say, `product_id` is a number of their own), and "not ours" would be said about every row.
 */
function saysWhatWeBought(raw: unknown, { sku, player, sentAt }: BuypinKnownOrder): boolean {
  const row = RowSchema.extend(OurRowSchema.shape).safeParse(raw).data;
  if (row === undefined || row.product_id !== sku.productId) return false;
  if (row.game_user_id === null || !sameValue(row.game_user_id, player.playerId)) return false;
  if (buypinGameNeedsZone(sku.game) && !sameValue(row.game_zone_id ?? '', player.zone ?? '')) {
    return false;
  }
  const afterMs = Date.parse(row.created_at) - sentAt.getTime();
  return (
    afterMs >= -SUPPLIER_LOOKUP_MAX_SKEW_MS &&
    afterMs <= SUPPLIER_LOOKUP_MAX_SKEW_MS + KNOWN_SENT_WITHIN_MS
  );
}

/**
 * One page of GET /orders; null when anything on it cannot be judged: an unknown shape, a row that
 * does not say whose it is, one of this pack and player whose id, time or zone is missing, or an order
 * of ours shown as something else than what we bought (saysWhatWeBought).
 * The row does not name the game, only the pack, so an order of another game with the same pack id
 * and player is a candidate too: the core refuses it when that order is one of ours.
 */
export function parseOrderPage(json: unknown, wanted: OrderWanted): OrderListPage | null {
  const list = PageSchema.safeParse(json).data;
  if (list === undefined) return null;
  const { sku, player, from, to } = wanted;
  const orderIds: string[] = [];
  let showsKnown = false;
  for (const raw of list.data) {
    const row = RowSchema.safeParse(raw).data;
    if (row === undefined) return null;
    const mine = wanted.known.find(({ orderId }) => orderId === row.order_id);
    if (mine !== undefined && !saysWhatWeBought(raw, mine)) return null;
    showsKnown ||= mine !== undefined;
    if (row.product_id !== sku.productId) continue;
    if (row.game_user_id === null) return null;
    if (!sameValue(row.game_user_id, player.playerId)) continue;
    const ours = OurRowSchema.safeParse(raw).data;
    if (ours === undefined) return null;
    const zone = ours.game_zone_id ?? '';
    if (buypinGameNeedsZone(sku.game)) {
      if (zone === '') return null;
      if (!sameValue(zone, player.zone ?? '')) continue;
    }
    const at = Date.parse(ours.created_at);
    if (at >= from.getTime() && at <= to.getTime()) orderIds.push(ours.order_id);
  }
  return { page: list.meta.current_page, lastPage: list.meta.last_page, orderIds, showsKnown };
}
