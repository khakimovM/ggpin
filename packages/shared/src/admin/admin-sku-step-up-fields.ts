// K15 A-3: the package fields of the step-up code rule (API, panel and their tests share them).

/** The SKU fields whose change always needs the step-up code (K15 A-3). */
export const ADMIN_SKU_PRICE_FIELDS = Object.freeze([
  'markupBps',
  'minMarginTiyin',
  'fixedPriceTiyin',
] as const);

/**
 * The SKU fields a step-up code is bound to (K15 A-3, D-109): the prices, and what the package
 * sells and delivers (quantity, supplier SKU), whose change needs the code when the package has a
 * fixed price or a supplier SKU. A PATCH's code binds each of them exactly as sent.
 */
export const ADMIN_SKU_BOUND_FIELDS = Object.freeze([
  ...ADMIN_SKU_PRICE_FIELDS,
  'quantity',
  'supplierSku',
] as const);
