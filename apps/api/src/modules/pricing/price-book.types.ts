import type { FxRate } from '@repo/db';
import type { CostCurrency, ResolveSkuPriceInput, ResolvedSkuPrice } from '@repo/shared';

/** The SKU row whose markup, minimum margin and fixed price price an order. */
export interface PricingSku {
  readonly id: string;
  readonly quantity: number;
  readonly markupBps: number;
  readonly minMarginTiyin: bigint;
  /** `Sku.fixedPriceTiyin` (D-87): the owner's price of this pack, or null (cost formula). */
  readonly fixedPriceTiyin: bigint | null;
  /** `Sku.supplierSku` now: a supplier's cost row for another code does not price it (D-108). */
  readonly supplierSku: string | null;
}

export interface PriceRequest {
  /**
   * `allowCustomQty` decides where the cost comes from: a fixed-pack product is priced from its
   * own pack-level cost row only, never from a product-level one (see PriceBookService).
   */
  readonly product: { readonly id: string; readonly allowCustomQty: boolean };
  /** Fixed pack: the SKU itself. Custom quantity: `pickPricingSku(skus, quantity)`. */
  readonly pricingSku: PricingSku;
  /** The pack being bought, or null for a custom quantity (priced from the product snapshot). */
  readonly sku: { readonly id: string } | null;
  readonly quantity: number;
  readonly now: Date;
  /** Discount applied to the price; lowers the margin ceiling. Always 0 in phase 3. */
  readonly discountTiyin?: bigint;
}

export interface PriceResult {
  readonly costCurrency: CostCurrency;
  /** Our cost in TON nano / USDT micro. Never sent to a client. */
  readonly costMinor: bigint;
  readonly costSnapshotId: string;
  readonly fxRateId: string;
  readonly priceTiyin: bigint;
  /** Most fulfillment may pay (cost currency minor units). Never sent to a client. */
  readonly maxCostMinor: bigint;
}

/**
 * A priced selection BEFORE the loss check (`PriceBookService.evaluateUnchecked`): the stored inputs and
 * what `resolveSkuPrice` made of them. `resolved.belowFloor` may be true here; `price()`
 * refuses it, the admin preview shows it.
 */
export interface PriceEvaluation {
  readonly costSnapshotId: string;
  readonly fx: FxRate;
  /** The exact input of `resolveSkuPrice` (the preview reuses it). */
  readonly input: ResolveSkuPriceInput;
  readonly resolved: ResolvedSkuPrice;
}

export interface DisplayProduct {
  readonly id: string;
  /** Same meaning as in PriceRequest: false means pack-level cost rows only. */
  readonly allowCustomQty: boolean;
  /** Active SKUs only. */
  readonly skus: readonly PricingSku[];
}

export interface ProductDisplayPrices {
  /** Cheapest priced pack; null when no pack has a fresh price. */
  readonly fromPriceTiyin: bigint | null;
  /** Price of the smallest pack divided by its quantity (display only); null as above. */
  readonly unitPriceTiyin: bigint | null;
  /** skuId -> price, only for packs with a fresh price. */
  readonly skuPriceTiyin: ReadonlyMap<string, bigint>;
}
