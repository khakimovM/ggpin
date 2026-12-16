import { validationError } from '../../../common/admin/admin-input';
import {
  ADMIN_MAX_MIN_MARGIN_TIYIN,
  isValidFixedPriceTiyin,
  mediaMimeOfExtension,
  parseMediaPath,
  packageQuantityInRange,
  premiumMonthsAllowed,
  type AdminCatalogFieldErrorCode,
} from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import type { AdminCatalogWriteRepository, LockedProduct } from './admin-catalog-write.repository';

// The domain rules of a catalog write (docs/04 «Katalog», D-63 (8), owner Q5/Q6 and 2026-11-22),
// checked in the write's transaction under the Product row lock. The shared Zod body already
// refused shapes; the money bounds are checked again here because they price every future quote
// (fail closed).

/** What the package rules read (a slice of the repository: unit tests pass a plain fake). */
export type PackageRuleStore = Pick<AdminCatalogWriteRepository, 'activeSkusWithQuantity'>;

/**
 * D-105: a product's new `/media/...` imageUrl must name an uploaded picture, by its hash AND its
 * type (the extension), or the store would show an empty slot. An `/assets/` path is the web's.
 */
export async function checkMediaPath(
  tx: Db,
  repo: Pick<AdminCatalogWriteRepository, 'mediaExists'>,
  imageUrl: unknown,
): Promise<void> {
  if (typeof imageUrl !== 'string') return;
  const media = parseMediaPath(imageUrl);
  if (media === null) return;
  const mime = mediaMimeOfExtension(media.extension);
  if (mime === null || !(await repo.mediaExists(tx, media.sha256, mime))) {
    throw catalogRuleError('imageUrl', 'MEDIA_NOT_FOUND');
  }
}

/**
 * D-107 (5): a product goes on sale only with an enabled route; without one every paid order would
 * find no adapter. `changed` is the write's diff, so only switching ON is checked: an active
 * product stays editable whatever its routes are. The caller holds the Product lock, which a route
 * write takes too, so the routes read under it cannot change before the commit.
 */
export function checkRouteForActivation(
  changed: { readonly isActive?: unknown },
  routes: readonly { readonly isEnabled: boolean }[],
): void {
  if (changed.isActive !== true || routes.some((route) => route.isEnabled)) return;
  throw catalogRuleError('isActive', 'ROUTE_REQUIRED');
}

/** `400 VALIDATION_ERROR` + `fields[{ path, code }]` (mapped by the admin write runner). */
export function catalogRuleError(path: string, code: AdminCatalogFieldErrorCode | 'INVALID') {
  return validationError(path, code);
}

/**
 * Audited fields whose change the owners hear about (owner decision 2026-11-22, D-87): the price
 * (`markupBps`, `minMarginTiyin`, `fixedPriceTiyin`) and what the store sells (`isActive` of a
 * product or a package, `isEnabled` of a route, `supplierSku`: the item the supplier delivers,
 * D-109). Text, order and image edits raise nothing. Nor does the quantity, unless the package
 * already had a supplier SKU (`coded`): its code would then deliver another size than it says.
 */
const ALERT_FIELDS = [
  'markupBps',
  'minMarginTiyin',
  'fixedPriceTiyin',
  'isActive',
  'isEnabled',
  'supplierSku',
] as const;
export const raisesAlert = (
  diff: { readonly before: object; readonly after: object },
  coded: boolean,
): boolean =>
  (coded && 'quantity' in diff.after) ||
  ALERT_FIELDS.some((field) => field in diff.before || field in diff.after);

/** A tiyin string of a body as a bigint: `undefined` = not asked, `null` = clear (as asked). */
export function optionalTiyin(value: string | null | undefined): bigint | null | undefined {
  return value === undefined || value === null ? value : BigInt(value);
}

/**
 * Markup 0..10 000 bps (0–100 %), minimum margin 0..10 000 000 000 tiyin (100 mln so‘m) and a
 * fixed price (D-87) that is positive, whole so‘m and at most 100 mln so‘m (`null` clears it and
 * is always allowed). A fixed price below its floor (`fixedPriceFloorTiyin`) is still saved: the
 * store then refuses to sell the package until it covers the floor again (the panel warns).
 */
export function checkPricingFields(fields: {
  readonly markupBps?: number | undefined;
  readonly minMarginTiyin?: bigint | undefined;
  readonly fixedPriceTiyin?: bigint | null | undefined;
}): void {
  const { markupBps, minMarginTiyin, fixedPriceTiyin } = fields;
  if (
    markupBps !== undefined &&
    (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > 10_000)
  ) {
    throw catalogRuleError('markupBps', 'INVALID');
  }
  if (
    minMarginTiyin !== undefined &&
    (minMarginTiyin < 0n || minMarginTiyin > ADMIN_MAX_MIN_MARGIN_TIYIN)
  ) {
    throw catalogRuleError('minMarginTiyin', 'INVALID');
  }
  if (
    fixedPriceTiyin !== undefined &&
    fixedPriceTiyin !== null &&
    !isValidFixedPriceTiyin(fixedPriceTiyin)
  ) {
    throw catalogRuleError('fixedPriceTiyin', 'INVALID');
  }
}

/**
 * SA L-2 (D-87): a fixed price is the price of THIS quantity. An edit that changes the quantity of a
 * package with a fixed price must say the fixed price again in the same body (a value, the same
 * one too, or null to drop it); otherwise the old price would silently sell the new size.
 * Returns what the audit row adds to `after` (SA I-8): the fixed price the owner confirmed for the
 * new size, also when it did not change (then it is not in the diff); nothing otherwise.
 */
export function checkFixedPriceRestated(
  savedFixedTiyin: bigint | null,
  quantityChanged: boolean,
  askedFixedTiyin: bigint | null | undefined,
): { readonly fixedPriceConfirmedTiyin?: string | null } {
  if (savedFixedTiyin === null || !quantityChanged) return {};
  if (askedFixedTiyin === undefined) throw catalogRuleError('fixedPriceTiyin', 'REQUIRED');
  return { fixedPriceConfirmedTiyin: askedFixedTiyin === null ? null : askedFixedTiyin.toString() };
}

/** A package as it will be after the write. */
export interface PackageAfter {
  /** null for a new package. */
  readonly skuId: string | null;
  readonly quantity: number;
  readonly isActive: boolean;
}

/**
 * The package rules, on the state the write leaves behind:
 * - Telegram Premium: the quantity (months) is 3, 6 or 12 (`PREMIUM_MONTHS`) — checked when the
 *   quantity is set (a new package, or an edit that asks for a quantity);
 * - a free-quantity product: the quantity is inside the product's `minQty..maxQty`
 *   (`QUANTITY_RANGE`, owner 2026-11-22) — checked when the quantity is set, or when the package
 *   is switched on (an older package outside the range does not come back to the store);
 * - a free-quantity product: no second ACTIVE package of the same quantity (`DUPLICATE_PACKAGE`)
 *   — the quote's exact-pack lookup would otherwise be ambiguous. Checked when the package ends
 *   active and its quantity or activity is set by this write. The caller holds the Product lock,
 *   so two parallel writes of one quantity are serialised and the second one sees the first.
 */
export async function checkPackageRules(
  tx: Db,
  repo: PackageRuleStore,
  product: LockedProduct,
  next: PackageAfter,
  touched: { readonly quantity: boolean; readonly isActive: boolean },
): Promise<void> {
  if (touched.quantity && !premiumMonthsAllowed(product.slug, next.quantity)) {
    throw catalogRuleError('quantity', 'PREMIUM_MONTHS');
  }
  const switchedOn = touched.isActive && next.isActive;
  if ((touched.quantity || switchedOn) && !packageQuantityInRange(product, next.quantity)) {
    throw catalogRuleError('quantity', 'QUANTITY_RANGE');
  }
  if (!product.allowCustomQty || !next.isActive) return;
  if (!touched.quantity && !touched.isActive) return;
  const twins = await repo.activeSkusWithQuantity(tx, product.id, next.quantity, next.skuId);
  if (twins > 0) throw catalogRuleError('quantity', 'DUPLICATE_PACKAGE');
}
