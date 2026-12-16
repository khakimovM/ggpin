import {
  formulaPackages,
  sameMarkups,
  type AdminMarkupPackages,
  type AdminProductMarkupBody,
} from '@repo/shared';
import { AppError } from '../../../common/exceptions/app-error';
import type { AdminSkuSource, CatalogWriteStore } from './admin-catalog-write.repository';

/** What the code binds (targetId: the product): the POST body without reason and otp. */
export function markupBound(
  body: AdminProductMarkupBody,
): Omit<AdminProductMarkupBody, 'reason' | 'otp'> {
  const { reason: _reason, otp: _otp, ...bound } = body;
  return bound;
}

/**
 * The product's formula packages, when they are exactly the ones the admin saw (each with the
 * markup seen); `409 CATALOG_CHANGED` otherwise: another admin added, removed or repriced one, or
 * gave one a fixed price. Reads nothing: the caller passes the rows it read (the write: under the
 * product lock).
 */
export function seenFormulaPackages(
  skus: readonly AdminSkuSource[],
  seen: AdminMarkupPackages,
): AdminSkuSource[] {
  const rows = formulaPackages(skus);
  if (!sameMarkups(rows, seen)) throw new AppError('CATALOG_CHANGED');
  return rows;
}

/** What the code message names: the product, in both languages. */
export interface ProductConfirmSubject {
  readonly nameUz: string;
  readonly nameRu: string;
}

/**
 * For `POST /admin/confirmations`: an unknown product is 404 and a stale page 409, so no code is
 * sent (nor counted in the daily limit) for an action the write would refuse.
 */
export async function markupConfirmSubject(
  repo: Pick<CatalogWriteStore, 'transaction' | 'product'>,
  productId: string,
  seen: AdminMarkupPackages,
): Promise<ProductConfirmSubject> {
  const product = await repo.transaction((tx) => repo.product(tx, productId));
  if (product === null) throw new AppError('NOT_FOUND');
  seenFormulaPackages(product.skus, seen);
  return { nameUz: product.nameUz, nameRu: product.nameRu };
}
