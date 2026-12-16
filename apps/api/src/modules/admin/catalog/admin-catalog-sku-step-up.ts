import {
  ADMIN_SKU_BOUND_FIELDS,
  type AdminSkuCreateBody,
  type AdminSkuUpdateBody,
} from '@repo/shared';
import { checkedAuditActor, type AdminActor } from '../../../common/admin/audit-actor';
import { requireStepUp, verifyAdminStepUp } from '../../../common/admin/step-up';
import { AppError } from '../../../common/exceptions/app-error';
import { catalogDiff, type CatalogRecord } from './admin-catalog-write.diff';
import type { AdminSkuSource, CatalogWriteStore } from './admin-catalog-write.repository';
import { optionalTiyin } from './admin-catalog-write.rules';

// K15 A-3: the step-up code of the package writes (matrix `catalog.skuCreate` / `skuUpdate`: RULE).
// - An edit needs it when a price field (markupBps, minMarginTiyin, fixedPriceTiyin) really
//   changes, or when the quantity or supplier SKU of a package that HAS a fixed price (the same
//   price would then sell something else) or HAS a supplier SKU (D-109: "60 UC" could be sold as
//   "8100 UC", or another item delivered) changes. A package with neither takes a new size and its
//   first supplier SKU without one. Decided by the server: the asked fields compared with
//   the row read under the product lock (the write) or just read (`POST /admin/confirmations`).
// - A new package always needs it (delta review SA M-2: a formula package at markup 0 / margin 0
//   next to a deactivated old one is a price change too), bound to every create field.
// The code binds the fields exactly as sent, so a code for one price or size cannot save another.

type BoundField = (typeof ADMIN_SKU_BOUND_FIELDS)[number];
type Bound = Partial<Pick<AdminSkuUpdateBody, BoundField>>;
type Current = Pick<AdminSkuSource, BoundField>;

/** The bound fields of a PATCH exactly as sent (absent stays absent), for the code's binding. */
export function skuBoundAsked(body: Bound): Bound {
  return {
    ...(body.markupBps === undefined ? {} : { markupBps: body.markupBps }),
    ...(body.minMarginTiyin === undefined ? {} : { minMarginTiyin: body.minMarginTiyin }),
    ...(body.fixedPriceTiyin === undefined ? {} : { fixedPriceTiyin: body.fixedPriceTiyin }),
    ...(body.quantity === undefined ? {} : { quantity: body.quantity }),
    ...(body.supplierSku === undefined ? {} : { supplierSku: body.supplierSku }),
  };
}

/** The binding of a new package (targetId: the product): the POST body without reason and otp. */
export function skuCreateBound(
  body: AdminSkuCreateBody,
): Omit<AdminSkuCreateBody, 'reason' | 'otp'> {
  const { reason: _reason, otp: _otp, ...bound } = body;
  return bound;
}

const changed = (current: CatalogRecord, asked: Partial<CatalogRecord>): boolean =>
  catalogDiff(current, asked).changed;

/** True when the PATCH needs the code against this row (catalogDiff's comparison). */
export function skuUpdateNeedsCode(current: Current, body: Bound): boolean {
  const prices = changed(
    {
      markupBps: current.markupBps,
      minMarginTiyin: current.minMarginTiyin,
      fixedPriceTiyin: current.fixedPriceTiyin,
    },
    {
      markupBps: body.markupBps,
      minMarginTiyin: body.minMarginTiyin === undefined ? undefined : BigInt(body.minMarginTiyin),
      fixedPriceTiyin: optionalTiyin(body.fixedPriceTiyin),
    },
  );
  if (prices) return true;
  if (current.fixedPriceTiyin === null && current.supplierSku === null) return false;
  return changed(
    { quantity: current.quantity, supplierSku: current.supplierSku },
    { quantity: body.quantity, supplierSku: body.supplierSku },
  );
}

/** Before the transaction: checks a sent code (its attempt counted even if the write is refused). */
export const verifySkuCode = (actor: AdminActor): Promise<boolean> =>
  verifyAdminStepUp(checkedAuditActor(actor));

/** Inside the write's transaction: refuses a write that needs the code without a verified one. */
export function requireSkuCode(actor: AdminActor, needsCode: boolean, verified: boolean): void {
  requireStepUp(checkedAuditActor(actor), {
    confirmAmountTiyin: undefined,
    verified,
    thresholdTiyin: 0n,
    ruleRequiresCode: needsCode,
  });
}

/** `{ otpVerified: true }` for the audit `after` when the write carried a verified code. */
export const otpAudit = (verified: boolean): { otpVerified?: true } =>
  verified ? { otpVerified: true } : {};

/** What the code message names (CR minor): the product and the package, as the server reads them. */
export interface SkuConfirmSubject {
  readonly productUz: string;
  readonly productRu: string;
  readonly labelUz: string;
  readonly labelRu: string;
}

/**
 * For `POST /admin/confirmations`: does the asked package write need the code now, and what does
 * it touch (unknown SKU or product: 404). A plain class over the catalog repository (built by
 * AdminConfirmService).
 */
export class AdminSkuStepUpView {
  constructor(
    private readonly repo: Pick<
      CatalogWriteStore,
      'transaction' | 'skuProductId' | 'sku' | 'product'
    >,
  ) {}

  async update(
    skuId: string,
    body: Bound,
  ): Promise<{ needsCode: boolean; sku: SkuConfirmSubject }> {
    const found = await this.repo.transaction(async (tx) => {
      const productId = await this.repo.skuProductId(tx, skuId);
      if (productId === null) return null;
      const [product, sku] = [
        await this.repo.product(tx, productId),
        await this.repo.sku(tx, productId, skuId),
      ];
      return product === null || sku === null ? null : { product, sku };
    });
    if (found === null) throw new AppError('NOT_FOUND');
    const { product, sku } = found;
    return {
      needsCode: skuUpdateNeedsCode(sku, body),
      sku: {
        productUz: product.nameUz,
        productRu: product.nameRu,
        labelUz: sku.labelUz,
        labelRu: sku.labelRu,
      },
    };
  }

  /** A new package: the product must exist; the label is the one the code binds. */
  async create(
    productId: string,
    label: { readonly labelUz: string; readonly labelRu: string },
  ): Promise<SkuConfirmSubject> {
    const product = await this.repo.transaction((tx) => this.repo.product(tx, productId));
    if (product === null) throw new AppError('NOT_FOUND');
    // Only the two labels: the caller may pass the whole confirmation body.
    return {
      productUz: product.nameUz,
      productRu: product.nameRu,
      labelUz: label.labelUz,
      labelRu: label.labelRu,
    };
  }
}
