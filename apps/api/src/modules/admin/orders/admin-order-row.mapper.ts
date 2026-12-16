import {
  MoneyError,
  orderGrossProfitTiyin,
  totalAfterDiscount,
  type AdminOrderRow,
} from '@repo/shared';
import { iso, isoOrNull, type AdminReadView } from '../read/admin-read-view';
import type { AdminOrderRowSource } from './admin-order-rows.repository';

/**
 * The recipient keys the panel may show (SA #3, fail closed): the input field keys of the
 * products' `inputSchema` (`username` for Telegram, `playerId` and `zone` for a game, D-107 (4))
 * and the ones other planned top-ups will ask for. Anything else the order row holds (a chat id, a
 * phone, an e-mail, a token a future adapter might store) is never shown until it is added here.
 */
export const ADMIN_RECIPIENT_FIELD_KEYS: ReadonlySet<string> = new Set([
  'username',
  'playerId',
  'zone',
  'serverId',
  'steamLogin',
]);

/**
 * `recipient` of an admin order row: the resolved display name and the customer's input fields
 * of ADMIN_RECIPIENT_FIELD_KEYS, flat string values only.
 */
export function adminRecipient(stored: unknown): AdminOrderRow['recipient'] {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return { displayName: null, fields: {} };
  }
  const entries = Object.entries(stored as Record<string, unknown>);
  const displayName = entries.find(([key]) => key === 'displayName')?.[1];
  const fields: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!ADMIN_RECIPIENT_FIELD_KEYS.has(key) || typeof value !== 'string') continue;
    fields[key] = value;
  }
  return { displayName: typeof displayName === 'string' ? displayName : null, fields };
}

/**
 * Profit of a DELIVERED order (null before, docs/04 `AdminOrderRow`): money-pricing.ts at the
 * order's own FX snapshot. A row whose stored cost cannot be priced shows no profit rather than a
 * guessed one.
 */
function profitOf(order: AdminOrderRowSource): string | null {
  if (order.status !== 'DELIVERED') return null;
  try {
    return orderGrossProfitTiyin({
      priceTiyin: order.priceTiyin,
      discountTiyin: order.discountTiyin,
      costCurrency: order.costCurrency,
      costMinor: order.costMinor,
      fxPair: order.fxRate.pair,
      rate: order.fxRate.rate,
    }).toString();
  } catch (error) {
    if (error instanceof MoneyError) return null;
    throw error;
  }
}

/**
 * One admin order row. Cost and profit follow the reader's view: SUPPORT gets `null` in both
 * (D-78 (10)), decided from the role the guard read on this request.
 */
export function toAdminOrderRow(order: AdminOrderRowSource, view: AdminReadView): AdminOrderRow {
  return {
    id: order.id,
    number: order.number,
    createdAt: iso(order.createdAt),
    user: { id: order.user.id, username: order.user.username },
    product: { id: order.product.id, slug: order.product.slug, name: order.product.nameUz },
    sku: order.sku === null ? null : { id: order.sku.id, label: order.sku.labelUz },
    quantity: order.quantity,
    recipient: adminRecipient(order.recipient),
    priceTiyin: order.priceTiyin.toString(),
    discountTiyin: order.discountTiyin.toString(),
    totalTiyin: totalAfterDiscount(order.priceTiyin, order.discountTiyin).toString(),
    costCurrency: order.costCurrency,
    costMinor: view.orderCost ? order.costMinor.toString() : null,
    profitTiyin: view.orderCost ? profitOf(order) : null,
    status: order.status,
    statusReason: order.statusReason,
    adapter: order.attempts[0]?.adapter ?? null,
    deliveredAt: isoOrNull(order.deliveredAt),
  };
}
