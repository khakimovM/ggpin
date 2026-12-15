// "The supplier code that was priced is the code that is sent" (D-108 (1)): the one rule of the
// price sync (writer), the API's price book, the worker's price readers and the payout.
import { FRAGMENT_COST_ADAPTER } from './trusted-sources';

/** The longest `Sku.supplierSku` / `CostSnapshot.supplierSku` (CostSnapshot_supplier_sku_check). */
export const SUPPLIER_SKU_MAX_LENGTH = 128;

/** The columns of a CostSnapshot that say whether it is priced by a supplier code. */
export interface SupplierCodeScope {
  readonly adapter: string;
  readonly skuId: string | null;
}

/**
 * True when a cost row is the price of ONE supplier code: a pack-level row of any adapter except
 * Fragment. Fragment sells by quantity, and a product-level row (Stars) prices one unit: neither
 * has a code, whatever `Sku.supplierSku` says.
 */
export function costPricedBySupplierSku(snapshot: SupplierCodeScope): boolean {
  return snapshot.skuId !== null && snapshot.adapter !== FRAGMENT_COST_ADAPTER;
}

/**
 * True when a cost row may price (or pay for) a pack whose code is now `currentSupplierSku`. A row
 * priced by a code needs that very code, on both sides: a missing one is never "the same".
 */
export function costMatchesSupplierSku(
  snapshot: SupplierCodeScope & { readonly supplierSku: string | null },
  currentSupplierSku: string | null,
): boolean {
  if (!costPricedBySupplierSku(snapshot)) return true;
  return snapshot.supplierSku !== null && snapshot.supplierSku === currentSupplierSku;
}
