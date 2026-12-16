// `POST /admin/products/:id/markup` (docs/04 «Katalog» — «Ustamani hammaga qo‘llash»): one markup for
// every formula package of a product. A package with a fixed price is not priced by its markup, so
// it is left alone and only counted.
import { z } from 'zod';
import { ResourceIdSchema } from '../common-schemas';
import { AdminProductDetailResponseSchema, MarkupBpsSchema } from './admin-catalog-schemas';
import {
  AdminOtpAnswerSchema,
  AdminReasonSchema,
  adminStateResultShape,
} from './admin-common-schemas';

/** The most packages one call may name (the reorder's bound). */
export const ADMIN_MARKUP_MAX_PACKAGES = 500;

/**
 * Every formula package of the product as the admin saw it, with the markup it had then. The API
 * compares it with the rows under the product lock: anything else is `409 CATALOG_CHANGED`, so a
 * stale page never overwrites another admin's edit unseen.
 */
export const AdminMarkupPackagesSchema = z
  .array(z.strictObject({ id: ResourceIdSchema, markupBps: MarkupBpsSchema }))
  .min(1)
  .max(ADMIN_MARKUP_MAX_PACKAGES);
export type AdminMarkupPackages = z.infer<typeof AdminMarkupPackagesSchema>;

/** What the step-up code binds (with the product id): the new markup and the packages seen. */
export const adminMarkupBoundShape = {
  markupBps: MarkupBpsSchema,
  packages: AdminMarkupPackagesSchema,
} as const;

export const AdminProductMarkupBodySchema = z.strictObject({
  ...adminMarkupBoundShape,
  reason: AdminReasonSchema,
  /** The step-up answer: always needed (matrix ALWAYS); absent is `OTP_REQUIRED`. */
  otp: AdminOtpAnswerSchema.optional(),
});
export type AdminProductMarkupBody = z.infer<typeof AdminProductMarkupBodySchema>;

const CountSchema = z.number().int().min(0);

export const AdminProductMarkupResponseSchema = z.strictObject({
  product: AdminProductDetailResponseSchema,
  /** Formula packages whose markup this action changed. */
  changedCount: CountSchema,
  /** Formula packages that already had the asked markup. */
  unchangedCount: CountSchema,
  /** Packages with a fixed price: not touched, their price does not depend on the markup. */
  fixedPriceCount: CountSchema,
  ...adminStateResultShape,
});
export type AdminProductMarkupResponse = z.infer<typeof AdminProductMarkupResponseSchema>;

interface PackageMarkup {
  readonly id: string;
  readonly markupBps: number;
}

/** The packages the markup prices: those without a fixed price, switched off ones too. */
export function formulaPackages<T extends { readonly fixedPriceTiyin: unknown }>(
  skus: readonly T[],
): T[] {
  return skus.filter((sku) => sku.fixedPriceTiyin === null);
}

/** True when `seen` is exactly `now`: the same packages (any order), each with the same markup. */
export function sameMarkups(
  now: readonly PackageMarkup[],
  seen: readonly PackageMarkup[],
): boolean {
  if (now.length !== seen.length) return false;
  const left = new Map(now.map((row) => [row.id, row.markupBps]));
  for (const row of seen) {
    if (left.get(row.id) !== row.markupBps) return false;
    left.delete(row.id); // a repeated id is not the set
  }
  return left.size === 0;
}
