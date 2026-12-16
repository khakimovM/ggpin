/** The adapter code of ProductRoute rows served by Fragment (docs/06 "Yetkazish turlari"). */
export const FRAGMENT_ADAPTER = 'FRAGMENT';

export type CostCurrency = 'TON' | 'USDT';

/** One active pack of a product, as a cost source sees it. */
export interface CostSku {
  readonly id: string;
  readonly quantity: number;
  /**
   * `Sku.supplierSku` as it was read for this run: a supplier source asks the price of exactly this
   * code, and the sync stores it with the row (D-108). Fragment has no codes and ignores it.
   */
  readonly supplierSku: string | null;
}

/** An active product as a cost source sees it: only its active SKUs. */
export interface CostProduct {
  readonly productId: string;
  /** Product.slug: a live source prices by slug only (D-68 (9)). */
  readonly slug: string;
  /** Stars-like: the customer picks the quantity; priced from one product-level row. */
  readonly allowCustomQty: boolean;
  readonly skus: readonly CostSku[];
}

/** One future CostSnapshot row: `costMinor` buys `basisQuantity` units. */
export interface CostLine {
  /** null = product-level row (custom-quantity products, basisQuantity 1). */
  readonly skuId: string | null;
  readonly basisQuantity: number;
  readonly currency: CostCurrency;
  /** nanoTON or microUSDT, > 0. */
  readonly costMinor: bigint;
  /**
   * A live source's label of this row (K2: `live:fragment-usd:<micro-USD>`); only a live
   * source may set it, and only to a live label.
   */
  readonly source?: string;
}

/** One sync run, compared by identity (CostSource.costs). */
export interface CostRun {
  readonly startedAtMs: number;
}

/**
 * What one fulfillment adapter currently charges us: the simulators (dry run) or, from K2, the
 * live Fragment cost (FragmentCostSource: the configured USD price × the live TON_USDT).
 */
export interface CostSource {
  /** ProductRoute.adapter this source prices; written to CostSnapshot.adapter. */
  readonly adapter: string;
  /**
   * CostSnapshot.source of a REAL source's rows (see storedSourceLabel: reserved names are
   * refused). A simulated source's rows always get SIMULATOR_SOURCE, refused in production.
   */
  readonly name: string;
  /** Fake data. Used only while FULFILLMENT_DRY_RUN=true; decides the stored label. */
  readonly simulated: boolean;
  /** A production source (K2): its rows carry live labels; in a live worker only such a source writes. */
  readonly live?: boolean;
  /**
   * `run`: the same object for every product of one sync run, never used again. A source that answers
   * several products from one request may keep the answer for that object, and only for it.
   */
  costs(product: CostProduct, run?: CostRun): Promise<readonly CostLine[]>;
}

export const COST_SOURCES = Symbol('COST_SOURCES');
