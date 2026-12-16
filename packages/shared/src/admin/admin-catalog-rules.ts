// Domain rules of the admin catalog writes (docs/04 "Admin" — Katalog; plan p9 S8a, owner Q5/Q6).
// The API checks them under the Product row lock; the panel uses the same codes to name the field.
//
// The Premium terms and the product's Fragment kind come from the phase 6 exports
// (`fulfillment/fragment-product.ts`, 9-B S-8): the admin rule and the adapter read one list.

import { fragmentProductKind, isPremiumMonths } from '../fulfillment/fragment-product';

/** Field codes a catalog write may put in `details.fields[].code` (docs/04 «Xatolar (admin)»). */
export const ADMIN_CATALOG_FIELD_ERROR_CODES = Object.freeze([
  /** path `quantity`: a free-quantity product already has an active package of this quantity. */
  'DUPLICATE_PACKAGE',
  /** path `quantity`: a Telegram Premium package is not 3, 6 or 12 months. */
  'PREMIUM_MONTHS',
  /** path `productIds`: the reorder list is not every product exactly once (a repeat too). */
  'PRODUCT_SET_MISMATCH',
  /** path `quantity`: a free-quantity product's package is outside its `minQty..maxQty`. */
  'QUANTITY_RANGE',
  /**
   * path `fixedPriceTiyin`: the edit changes the quantity of a package that has a fixed price, but
   * does not say the fixed price again (a value, or null to drop it) (D-87, SA L-2).
   */
  'REQUIRED',
  /** path `fileBase64`: not a PNG, JPEG or WEBP by its magic bytes (SVG, HTML... are refused). */
  'MEDIA_TYPE',
  /** path `fileBase64`: more than MEDIA_MAX_BYTES once decoded. */
  'MEDIA_TOO_LARGE',
  /** path `fileBase64`: a side of 0 or above MEDIA_MAX_SIDE_PX, or no readable size. */
  'MEDIA_DIMENSIONS',
  /** path `fileBase64`: today's (UTC) new pictures would pass MEDIA_DAILY_MAX_FILES or _BYTES. */
  'MEDIA_DAILY_LIMIT',
  /** path `imageUrl`: a `/media/...` path no uploaded picture has (wrong hash or extension). */
  'MEDIA_NOT_FOUND',
  /** path `isActive`: the product is being switched on but has no enabled route (D-107 (5)). */
  'ROUTE_REQUIRED',
] as const);
export type AdminCatalogFieldErrorCode = (typeof ADMIN_CATALOG_FIELD_ERROR_CODES)[number];

/**
 * Upper bound of a package's minimum margin: 10 000 000 000 tiyin = 100 mln so‘m (owner decision
 * 2026-11-22). A typo of a few zeros would otherwise price the package out of the store.
 */
export const ADMIN_MAX_MIN_MARGIN_TIYIN = 10_000_000_000n;

/**
 * Upper bound of a package's fixed price (`Sku.fixedPriceTiyin`, D-87): 10 000 000 000 tiyin =
 * 100 mln so‘m, the same bound as the database CHECK `Sku_fixed_price_check`.
 */
export const ADMIN_MAX_FIXED_PRICE_TIYIN = 10_000_000_000n;

/** A fixed price the owner may save: positive, whole so‘m, at most 100 mln so‘m (D-87 (5)). */
export function isValidFixedPriceTiyin(value: bigint): boolean {
  return value > 0n && value % 100n === 0n && value <= ADMIN_MAX_FIXED_PRICE_TIYIN;
}

/** The free-quantity range of a product (`Product.minQty` / `maxQty`). */
export interface ProductQuantityRange {
  readonly allowCustomQty: boolean;
  readonly minQty: number | null;
  readonly maxQty: number | null;
}

/**
 * True when a package of `quantity` fits the product: inside `minQty..maxQty` (both ends
 * included) on a free-quantity product. A product without both bounds sells no typed quantity
 * at all (the API's `customQtyRange` returns null), so its packages are plain fixed packs and
 * any quantity fits, as on a fixed-pack product.
 */
export function packageQuantityInRange(product: ProductQuantityRange, quantity: number): boolean {
  const { allowCustomQty, minQty, maxQty } = product;
  if (!allowCustomQty || minQty === null || maxQty === null) return true;
  return quantity >= minQty && quantity <= maxQty;
}

/**
 * True when a package of `quantity` is allowed on the product with this slug: a Telegram Premium
 * package only for a term Fragment sells (`PREMIUM_MONTHS`), any other product any quantity.
 */
export function premiumMonthsAllowed(slug: string, quantity: number): boolean {
  return fragmentProductKind(slug) !== 'PREMIUM' || isPremiumMonths(quantity);
}

/**
 * True when `given` is exactly the set `all`: same size, no repeat, nothing missing or foreign.
 * The order of `given` is the new order; the order of `all` does not matter.
 */
export function isFullProductSet(all: readonly string[], given: readonly string[]): boolean {
  if (all.length !== given.length) return false;
  const known = new Set(all);
  const seen = new Set<string>();
  for (const id of given) {
    if (!known.has(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return seen.size === known.size;
}
