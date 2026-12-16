import {
  ADMIN_MAX_FIXED_PRICE_TIYIN,
  ADMIN_MAX_MIN_MARGIN_TIYIN,
  AdminSkuCreateBodySchema,
  AdminSkuUpdateBodySchema,
  isValidFixedPriceTiyin,
  type AdminProductDetailResponse,
  type AdminSkuCreateBody,
  type AdminSkuUpdateBody,
} from '@repo/shared';
import { formatTiyin } from '../../lib/format';
import { parseAmountInput } from '../common/amount-input';

// The SKU dialog's text fields and their wire values (plan S8b). A percent is read as text into
// whole basis points (no float ever: "12.5" is 12 and 50 hundredths), so'm into tiyin through the
// shared money parser only. The server checks every bound again (docs/04 «Katalog»).

type Sku = AdminProductDetailResponse['skus'][number];

export interface SkuDraft {
  tab: string;
  labelUz: string;
  labelRu: string;
  quantity: string;
  supplierSku: string;
  markup: string;
  minMargin: string;
  /** The owner's fixed price in so‘m (D-87); blank: the cost formula prices the package. */
  fixedPrice: string;
  isActive: boolean;
  sort: string;
}

export type SkuField = Exclude<keyof SkuDraft, 'isActive'>;
export type SkuIssues = Partial<Record<SkuField, 'required' | 'invalid'>>;

const PERCENT = /^(\d{1,3})(?:[.,](\d{1,2}))?$/;
const MAX_BPS = 10_000;

/** "12.5" / "12,5" → 1250; more than two decimals, above 100 % or not a number → null. */
export function percentToBps(raw: string): number | null {
  const match = PERCENT.exec(raw.trim());
  if (match === null) return null;
  const whole = match[1] ?? '0';
  const hundredths = (match[2] ?? '').padEnd(2, '0');
  // Digits glued as text, then read as one integer: 12 and "50" → "1250".
  const bps = Number.parseInt(`${whole}${hundredths}`, 10);
  return bps <= MAX_BPS ? bps : null;
}

/** 1250 → "12,5", 1205 → "12,05", 1200 → "12": exact, for refilling the field. */
export function bpsToPercentText(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const rest = String(bps % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  return rest === '' ? String(whole) : `${whole},${rest}`;
}

/** The minimum margin in tiyin: 0 is allowed, the top is 100 mln so‘m; null when not valid. */
export function minMarginToTiyin(raw: string): string | null {
  const parsed = parseAmountInput(raw, { maxTiyin: ADMIN_MAX_MIN_MARGIN_TIYIN });
  if (parsed.ok) return parsed.tiyin;
  return parsed.issue === 'zero' ? '0' : null;
}

/**
 * The fixed price field (D-87): blank is no fixed price (`null`, the formula); otherwise a whole
 * so‘m above 0 and at most 100 mln so‘m (`isValidFixedPriceTiyin`, the API's own bound).
 */
export type FixedPriceParse = { ok: true; tiyin: string | null } | { ok: false };

export function fixedPriceToTiyin(raw: string): FixedPriceParse {
  if (raw.trim() === '') return { ok: true, tiyin: null };
  const parsed = parseAmountInput(raw, { maxTiyin: ADMIN_MAX_FIXED_PRICE_TIYIN });
  if (!parsed.ok || !isValidFixedPriceTiyin(BigInt(parsed.tiyin))) return { ok: false };
  return { ok: true, tiyin: parsed.tiyin };
}

function wholeNumber(raw: string, min: number, max: number): number | null {
  const text = raw.trim();
  if (!/^\d{1,10}$/.test(text)) return null;
  const value = Number.parseInt(text, 10);
  return value >= min && value <= max ? value : null;
}

export const quantityOf = (raw: string) => wholeNumber(raw, 1, 1_000_000_000);
export const sortOf = (raw: string) => wholeNumber(raw, 0, 1_000_000);

export function skuDraftOf(sku: Sku): SkuDraft {
  return {
    tab: sku.tab ?? '',
    labelUz: sku.labelUz,
    labelRu: sku.labelRu,
    quantity: String(sku.quantity),
    supplierSku: sku.supplierSku ?? '',
    markup: bpsToPercentText(sku.markupBps),
    minMargin: formatTiyin(sku.minMarginTiyin),
    fixedPrice: sku.fixedPriceTiyin === null ? '' : formatTiyin(sku.fixedPriceTiyin),
    isActive: sku.isActive,
    sort: String(sku.sort),
  };
}

export function emptySkuDraft(sort: number): SkuDraft {
  return {
    tab: '',
    labelUz: '',
    labelRu: '',
    quantity: '',
    supplierSku: '',
    markup: '',
    minMargin: '0',
    fixedPrice: '',
    isActive: true,
    sort: String(sort),
  };
}

const optional = (text: string) => (text.trim() === '' ? null : text.trim());

/**
 * Every field of the draft as the API takes it (a create body without the reason). The shared
 * schema checks only the fixed price's shape: its bounds are `fixedPriceToTiyin`'s, checked by
 * `skuIssues` and `skuCreateBody` before this wire is used.
 */
function wireOf(draft: SkuDraft) {
  const fixed = fixedPriceToTiyin(draft.fixedPrice);
  return {
    tab: optional(draft.tab),
    labelUz: draft.labelUz.trim(),
    labelRu: draft.labelRu.trim(),
    quantity: quantityOf(draft.quantity),
    supplierSku: optional(draft.supplierSku),
    markupBps: percentToBps(draft.markup),
    minMarginTiyin: minMarginToTiyin(draft.minMargin),
    fixedPriceTiyin: fixed.ok ? fixed.tiyin : null,
    isActive: draft.isActive,
    sort: sortOf(draft.sort),
  };
}

const FIELD_OF: Record<string, SkuField> = {
  tab: 'tab',
  labelUz: 'labelUz',
  labelRu: 'labelRu',
  quantity: 'quantity',
  supplierSku: 'supplierSku',
  markupBps: 'markup',
  minMarginTiyin: 'minMargin',
  fixedPriceTiyin: 'fixedPrice',
  sort: 'sort',
};

/**
 * The saved supplier SKU left as it is. It is not sent, so its shape is not checked (D-109 (4)): a
 * package with a code older than the shape rule can still be repriced or switched off.
 */
const keepsSupplierSku = (sku: Sku | null, draft: SkuDraft) =>
  sku !== null && draft.supplierSku === (sku.supplierSku ?? '');
const checkedDraft = (sku: Sku | null, draft: SkuDraft): SkuDraft =>
  keepsSupplierSku(sku, draft) ? { ...draft, supplierSku: '' } : draft;

/**
 * What is wrong with the draft, field by field (the shared schema has the last word). `sku`: the
 * package being edited; null for a new one.
 */
export function skuIssues(typed: SkuDraft, sku: Sku | null): SkuIssues {
  const draft = checkedDraft(sku, typed);
  const issues: SkuIssues = {};
  // Blank is a valid fixed price (none); anything typed must be a whole so‘m within the bounds.
  if (!fixedPriceToTiyin(draft.fixedPrice).ok) issues.fixedPrice = 'invalid';
  const parsed = AdminSkuCreateBodySchema.safeParse(wireOf(draft));
  if (parsed.success) return issues;
  for (const issue of parsed.error.issues) {
    const field = FIELD_OF[String(issue.path[0])];
    if (field === undefined || issues[field] !== undefined) continue;
    const blank = draft[field].trim() === '';
    issues[field] = blank && field !== 'tab' && field !== 'supplierSku' ? 'required' : 'invalid';
  }
  return issues;
}

export function skuCreateBody(draft: SkuDraft): AdminSkuCreateBody | null {
  if (!fixedPriceToTiyin(draft.fixedPrice).ok) return null;
  const parsed = AdminSkuCreateBodySchema.safeParse(wireOf(draft));
  return parsed.success ? parsed.data : null;
}

export interface SkuChange {
  /** Only the fields that differ from the saved SKU; null when the draft is not valid. */
  body: AdminSkuUpdateBody | null;
  /** Nothing differs: there is nothing to save. */
  empty: boolean;
  /** The package size changes: no price until the next cost sync (docs/04, PRICE_UNAVAILABLE). */
  quantityChanged: boolean;
  /**
   * SA L-2 (D-87): the size of a package WITH a fixed price changes. The body then always carries
   * the fixed price (the API refuses the edit otherwise, `REQUIRED`), and the dialog asks the
   * owner to confirm it is right for the new size.
   */
  fixedPriceToConfirm: boolean;
}

export function skuUpdateChange(sku: Sku, draft: SkuDraft): SkuChange {
  const wire = skuCreateBody(checkedDraft(sku, draft));
  if (wire === null) {
    return { body: null, empty: false, quantityChanged: false, fixedPriceToConfirm: false };
  }
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(wire)) {
    if (key === 'supplierSku' && keepsSupplierSku(sku, draft)) continue;
    const before = sku[key as keyof Sku];
    if (value !== before) changed[key] = value;
  }
  const quantityChanged = 'quantity' in changed;
  const fixedPriceToConfirm = quantityChanged && sku.fixedPriceTiyin !== null;
  // Restated even when unchanged: the price is the price of THIS quantity.
  if (fixedPriceToConfirm) changed.fixedPriceTiyin = wire.fixedPriceTiyin ?? null;
  if (Object.keys(changed).length === 0) {
    return { body: null, empty: true, quantityChanged, fixedPriceToConfirm };
  }
  const parsed = AdminSkuUpdateBodySchema.safeParse(changed);
  return {
    body: parsed.success ? parsed.data : null,
    empty: false,
    quantityChanged,
    fixedPriceToConfirm,
  };
}
