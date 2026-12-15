import { costSnapshotKey, type CostSnapshot } from '@repo/db';
import {
  COST_CURRENCIES,
  MoneyError,
  costForQuantity,
  costMatchesSupplierSku,
  costSnapshotSimulated,
  resolveSkuPrice,
  type CostCurrency,
} from '@repo/shared';
import type { FixedPriceFx, FixedPriceSku } from './fixed-price-watch.repository';

/**
 * Where a fixed-price pack stands now (D-87 (3)):
 * - `below`: price < its loss floor (cost + TON fee + minimum margin, kept after the worst-case
 *   rewards: `fixedPriceFloorTiyin`): the api does not sell it;
 * - `ok`: the price covers the floor;
 * - `unknown`: no fresh cost row or FX rate, a simulated one (D-87 review CR M2: the api refuses
 *   those in production; the caller passes a simulated FX rate as null), a cost row for another
 *   supplier code than the pack's current one (D-108), or inconsistent data: the api has no price
 *   either, and the watch says nothing (neither alert, the stored state is kept).
 */
export type FixedPriceVerdict = 'below' | 'ok' | 'unknown';

/**
 * The pack's cost row, picked like the api's catalog price (`displayPrices`): the pack's own row,
 * or for a custom-quantity product (Stars) the product-level row scaled to the pack.
 */
function snapshotOf(
  sku: FixedPriceSku,
  snapshots: ReadonlyMap<string, CostSnapshot>,
): CostSnapshot | undefined {
  const own = snapshots.get(costSnapshotKey(sku.productId, sku.id));
  if (own !== undefined || !sku.allowCustomQty) return own;
  return snapshots.get(costSnapshotKey(sku.productId, null));
}

/**
 * The money math is shared `resolveSkuPrice`, the one the api's quote and catalog use, on the same
 * stored inputs, so the alert says what a quote would answer at that moment.
 */
export function fixedPriceVerdict(
  sku: FixedPriceSku,
  snapshots: ReadonlyMap<string, CostSnapshot>,
  fx: ReadonlyMap<CostCurrency, FixedPriceFx | null>,
): FixedPriceVerdict {
  const snapshot = snapshotOf(sku, snapshots);
  if (snapshot === undefined || costSnapshotSimulated(snapshot)) return 'unknown';
  if (!costMatchesSupplierSku(snapshot, sku.supplierSku)) return 'unknown';
  const currency = COST_CURRENCIES.find((c) => c === snapshot.currency);
  if (currency === undefined) return 'unknown';
  const rate = fx.get(currency) ?? null;
  if (rate === null) return 'unknown';
  try {
    const costMinor = costForQuantity({
      snapshotCostMinor: snapshot.costMinor,
      basisQuantity: snapshot.basisQuantity,
      quantity: sku.quantity,
      scope: snapshot.skuId === null ? 'product' : 'sku',
    });
    const resolved = resolveSkuPrice({
      costMinor,
      costCurrency: currency,
      rate: rate.rate,
      markupBps: sku.markupBps,
      minMarginTiyin: sku.minMarginTiyin,
      fixedPriceTiyin: sku.fixedPriceTiyin,
      packQuantity: sku.quantity,
      quantity: sku.quantity,
    });
    return resolved.belowFloor ? 'below' : 'ok';
  } catch (error) {
    if (error instanceof MoneyError) return 'unknown';
    throw error;
  }
}
