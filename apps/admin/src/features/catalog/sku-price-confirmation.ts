import type { AdminConfirmationBody, AdminSkuCreateBody, AdminSkuUpdateBody } from '@repo/shared';

interface SavedSku {
  readonly id: string;
  readonly markupBps: number;
  readonly minMarginTiyin: string;
  readonly fixedPriceTiyin: string | null;
  readonly quantity: number;
  readonly supplierSku: string | null;
}

type Bound = Pick<
  AdminSkuUpdateBody,
  'markupBps' | 'minMarginTiyin' | 'fixedPriceTiyin' | 'quantity' | 'supplierSku'
>;

/** The fields a package edit's code is bound to, exactly as the PATCH sends them. */
function boundOf(body: AdminSkuUpdateBody): Bound {
  const { markupBps, minMarginTiyin, fixedPriceTiyin, quantity, supplierSku } = body;
  return {
    ...(markupBps === undefined ? {} : { markupBps }),
    ...(minMarginTiyin === undefined ? {} : { minMarginTiyin }),
    ...(fixedPriceTiyin === undefined ? {} : { fixedPriceTiyin }),
    ...(quantity === undefined ? {} : { quantity }),
    ...(supplierSku === undefined ? {} : { supplierSku }),
  };
}

const differs = <T>(sent: T | undefined, saved: T) => sent !== undefined && sent !== saved;

/**
 * K15 A-3 (docs/04 «Tasdiq kodi»): the confirmation of a package edit that needs the step-up code,
 * or null. The API's rule, on the package as this page loaded it: a price field (markup, minimum
 * margin, fixed price) that differs, or a new quantity or supplier SKU of a package that has a
 * fixed price or a supplier SKU (D-109). The code binds those five fields as the PATCH sends them.
 * `force`: the API answered
 * OTP_REQUIRED (this page's copy of the package was stale), so the code is asked for what is sent.
 */
export function skuUpdateConfirmation(
  sku: SavedSku,
  body: AdminSkuUpdateBody,
  force = false,
): AdminConfirmationBody | null {
  const bound = boundOf(body);
  if (Object.keys(bound).length === 0) return null;
  const prices =
    differs(bound.markupBps, sku.markupBps) ||
    differs(bound.minMarginTiyin, sku.minMarginTiyin) ||
    differs(bound.fixedPriceTiyin, sku.fixedPriceTiyin);
  const resized =
    (sku.fixedPriceTiyin !== null || sku.supplierSku !== null) &&
    (differs(bound.quantity, sku.quantity) || differs(bound.supplierSku, sku.supplierSku));
  if (!force && !prices && !resized) return null;
  return { action: 'catalog.skuUpdate', targetId: sku.id, ...bound };
}

/**
 * K15 A-3 + SA M-2: EVERY new package needs the code (a formula package at markup 0 is a price
 * change too), bound to every field the POST sends (the body without reason and otp).
 */
export function skuCreateConfirmation(
  productId: string,
  body: AdminSkuCreateBody,
): AdminConfirmationBody {
  const { reason: _reason, otp: _otp, ...fields } = body;
  return { action: 'catalog.skuCreate', targetId: productId, ...fields };
}
