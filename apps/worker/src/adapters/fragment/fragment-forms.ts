import { isPremiumMonths, type FragmentProductKind } from '@repo/shared';
import type { SkuRef } from '../fulfillment-adapter';
import { STARS_PAGE_PATH } from './fragment-page';

// What the real Fragment adapter (phase 5 S8) sends to fragment.com's internal API: the method
// names, the page each call is made "from" (Referer, and the page whose `hash` the call carries),
// and the form fields. They are the SAME methods and fields the owner's recorder sends
// (cli/fragment-record-*.ts, docs/suppliers/fragment.md §5-6); the recorder is not in the
// production image, so they are repeated here rather than imported.
//
// TODO(fixtures): every name and field below is still a GUESS from open sources until the owner's
// recording shows Fragment answering them (docs/suppliers/fragment.md marks them «taxmin»). Phase 2
// of S8 confirms or corrects each one against the fixtures; nothing here is a verified fact.

/** The internal API methods the adapter may call. Never the one that submits a signed BOC. */
export const FRAGMENT_ADAPTER_METHODS = [
  'searchStarsRecipient',
  'initBuyStarsRequest',
  'getBuyStarsLink',
  'searchPremiumGiftRecipient',
  'initGiftPremiumRequest',
  'getGiftPremiumLink',
] as const;
export type FragmentAdapterMethod = (typeof FRAGMENT_ADAPTER_METHODS)[number];

/**
 * The one call made AFTER a payment is confirmed on chain (owner 2026-12-02, Q-3 variant B): the
 * link answer's `confirm_method` with its `confirm_params` (`id` = req_id). It carries no BOC and
 * moves nothing; it is kept apart from FRAGMENT_ADAPTER_METHODS, the calls before a payment.
 */
export const FRAGMENT_CONFIRM_METHOD = 'confirmReq';
/** Every method the client may call. */
export type FragmentCallMethod = FragmentAdapterMethod | typeof FRAGMENT_CONFIRM_METHOD;

/** The Premium gift page (guess, the recorder's PREMIUM_GIFT_PAGE_PATH). */
export const PREMIUM_PAGE_PATH = '/premium/gift';

export interface FragmentProductSpec {
  readonly kind: FragmentProductKind;
  /** The page the calls are made from (Referer) and whose API `hash` they carry. */
  readonly pagePath: string;
  readonly search: FragmentAdapterMethod;
  readonly init: FragmentAdapterMethod;
  readonly link: FragmentAdapterMethod;
}

export const FRAGMENT_PRODUCT_SPECS: Readonly<Record<FragmentProductKind, FragmentProductSpec>> =
  Object.freeze({
    STARS: {
      kind: 'STARS',
      pagePath: STARS_PAGE_PATH,
      search: 'searchStarsRecipient',
      init: 'initBuyStarsRequest',
      link: 'getBuyStarsLink',
    },
    PREMIUM: {
      kind: 'PREMIUM',
      pagePath: PREMIUM_PAGE_PATH,
      search: 'searchPremiumGiftRecipient',
      init: 'initGiftPremiumRequest',
      link: 'getGiftPremiumLink',
    },
  });

/**
 * The months a Premium recipient check asks about (owner Q14, D-68 (7)): the check has no SKU yet,
 * so it asks for the shortest pack; the payment re-checks with the order's own months.
 */
export const VALIDATE_PREMIUM_MONTHS = 3;

/**
 * How many units an order line stands for at Fragment, or null when Fragment must not be asked:
 * Stars — any positive whole quantity (the catalog bounds it); Premium — a SKU of 3, 6 or 12
 * months only (D-68 (3), owner Q4). The product kind comes from the slug, never the SKU size.
 */
export function fragmentUnits(kind: FragmentProductKind, sku: SkuRef): number | null {
  if (!Number.isSafeInteger(sku.quantity) || sku.quantity < 1) return null;
  if (kind === 'STARS') return sku.quantity;
  if (sku.id === null || !isPremiumMonths(sku.quantity)) return null;
  return sku.quantity;
}

/**
 * The recipient search. `units`: null for a recipient check (Stars: an empty quantity, as the
 * recorder sends; Premium: VALIDATE_PREMIUM_MONTHS), the order's units before a payment.
 */
export function searchForm(
  kind: FragmentProductKind,
  username: string,
  units: number | null,
): Record<string, string> {
  if (kind === 'STARS') return { query: username, quantity: units === null ? '' : String(units) };
  return { query: username, months: String(units ?? VALIDATE_PREMIUM_MONTHS) };
}

/** The purchase request for a found recipient: no money moves (a request id and a price). */
export function initForm(
  kind: FragmentProductKind,
  recipient: string,
  units: number,
): Record<string, string> {
  if (kind === 'STARS') {
    return { recipient, quantity: String(units), payment_method: 'ton' };
  }
  // Fragment's own page sends payment_method=ton for Premium too; without it the gift request is
  // refused with "Access denied" (browser capture, 2026-12-07).
  return { recipient, months: String(units), payment_method: 'ton' };
}

/**
 * The payment link: a DESCRIPTION of the TON transfer Fragment wants (nothing is signed here).
 * `show_sender` = 0 for Stars and Premium alike (owner Q5, D-68 (4)).
 * TODO(fixtures): whether `account` / `device` (TON Connect JSON of our wallet) are required is
 * open question 5 (docs/suppliers/fragment.md §9); they are not sent until the fixtures say so.
 */
export function linkForm(reqId: string): Record<string, string> {
  return { id: reqId, transaction: '1', show_sender: '0' };
}
