import type { FragmentProductKind } from '@repo/shared';
import { parseTonAddress, rawAddress } from '../../ton/ton-address';

// Fragment's recorded payee per product (D-89 residuals SA L-3 / L-6; owner gave full authority
// 2026-12-08). Sources, the owner's money-free recordings (summary.json):
// - Stars: 2026-11-30 run `payAddresses.stars` = 2026-12-07 run `payAddresses.starsGift` (the same
//   account in both runs, confirmed by the review, SA I-5);
// - Premium: 2026-12-07 run `payAddresses.premiumGift`.
// Fragment takes the two products on DIFFERENT accounts. These are public addresses (anyone opening
// fragment.com sees them in the TON link).
//
// FRAGMENT_PAY_ADDRESSES stays the owner's allowlist and is checked first, unchanged. This table
// only adds a product binding on top: a link whose payee is the recorded payee of the OTHER product
// is refused (fragment-payout-link.ts: REFUSED PAYEE + latch, like any foreign payee) and never
// signed (ton-order-sign-checks.ts: HELD PAY_ADDRESS_NOT_ALLOWED; also a payout without a Fragment
// reqId to any recorded payee). A payee in the allowlist that is recorded for no product is not
// judged here (the allowlist alone decides, as before; a live worker logs their count at build).
//
// If Fragment changes a payee, the env alone is NOT enough (review SA L-2): the new account must be
// recorded money-free (`fragment:record`), this table updated and reviewed, and the worker deployed.
// Until then the new account is refused (REFUSED PAYEE + latch); added to the env only, it would be
// paid with no product binding (the build WARN counts such entries).
//
// A live mainnet worker refuses to boot unless FRAGMENT_PAY_ADDRESSES lists both recorded payees
// (ton-env-live.ts, D-89 SA L-6): with the binding above, listing both opens nothing for the other
// product, and a missing one would hold the first order of that product and latch the adapter.

/** The recorded payees in Fragment's own (user-friendly) spelling. */
export const FRAGMENT_RECORDED_PAYEES: Readonly<Record<FragmentProductKind, string>> = {
  STARS: 'UQCFJEP4WZ_mpdo0_kMEmsTgvrMHG7K_tWY16pQhKHwoOtFz',
  PREMIUM: 'UQBAjaOyi2wGWlk-EDkSabqqnF-MrrwMadnwqrurKpkla4QB',
};

const KINDS: readonly FragmentProductKind[] = ['STARS', 'PREMIUM'];

/** The recorded payees in the stored raw spelling (`0:<hex>`, lowercase; TonTransfer.toAddress). */
export const FRAGMENT_RECORDED_PAYEES_RAW: Readonly<Record<FragmentProductKind, string>> = {
  STARS: rawAddress(parseTonAddress(FRAGMENT_RECORDED_PAYEES.STARS, 'the Stars payee')),
  PREMIUM: rawAddress(parseTonAddress(FRAGMENT_RECORDED_PAYEES.PREMIUM, 'the Premium payee')),
};

/** The product whose recorded payee `raw` is, or null for any other address. */
export function recordedPayeeProduct(raw: string): FragmentProductKind | null {
  return KINDS.find((kind) => FRAGMENT_RECORDED_PAYEES_RAW[kind] === raw) ?? null;
}

/** D-89 SA L-3: whether `raw` is the recorded payee of a Fragment product other than `product`. */
export function payeeOfAnotherProduct(raw: string, product: FragmentProductKind): boolean {
  const owner = recordedPayeeProduct(raw);
  return owner !== null && owner !== product;
}

/**
 * How a message names a product's payee: the brand name, never the address (the D-89 SA L-6 boot
 * refusal in ton-env-live.ts). Kept here, not in config/: deploy/vps/env-names-check.mjs reads the
 * UPPER_CASE names of that directory as environment variables.
 */
export const FRAGMENT_PAYEE_LABEL: Readonly<Record<FragmentProductKind, string>> = {
  STARS: 'Telegram Stars',
  PREMIUM: 'Telegram Premium',
};

/** D-89 SA L-6: the products whose recorded payee is not in `allowed` (raw spellings). */
export function productsWithoutPayee(allowed: readonly string[]): FragmentProductKind[] {
  return KINDS.filter((kind) => !allowed.includes(FRAGMENT_RECORDED_PAYEES_RAW[kind]));
}
