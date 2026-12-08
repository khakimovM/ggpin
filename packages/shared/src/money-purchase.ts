// What a purchase leaves in the wallet: the discounted total, the shortfall of 422
// INSUFFICIENT_BALANCE and the "left after" display figure. Part of the money module (rules/40),
// split out of money-pricing.ts (which re-exports it) to keep that file within the size limit.
import { MoneyError } from './money';

function requireBigInt(value: bigint, name: string, min: bigint): void {
  if (typeof value !== 'bigint') throw new MoneyError(`${name} must be a bigint`);
  if (value < min) throw new MoneyError(`${name} must be at least ${min}`);
}

/**
 * Step 5: what the customer pays for a quote. A discount can never exceed the price (the
 * total is never negative) and is never negative itself (it cannot raise the price).
 */
export function totalAfterDiscount(priceTiyin: bigint, discountTiyin: bigint): bigint {
  requireBigInt(priceTiyin, 'price', 0n);
  requireBigInt(discountTiyin, 'discount', 0n);
  if (discountTiyin > priceTiyin) {
    throw new MoneyError('discount is larger than the price');
  }
  return priceTiyin - discountTiyin;
}

/**
 * What the wallet still lacks to pay `totalTiyin` (the `shortfall` of 422 INSUFFICIENT_BALANCE):
 * 0 when the balance covers it. The balance may be NEGATIVE (a reversed top-up, D-41), and then
 * the shortfall includes the debt: topping up exactly this much makes the purchase possible.
 */
export function purchaseShortfall(balanceTiyin: bigint, totalTiyin: bigint): bigint {
  if (typeof balanceTiyin !== 'bigint') throw new MoneyError('balance must be a bigint');
  requireBigInt(totalTiyin, 'total', 0n);
  return balanceTiyin >= totalTiyin ? 0n : totalTiyin - balanceTiyin;
}

const TIYIN_STRING = /^(0|[1-9]\d{0,18})$/;

/**
 * What is left in the wallet after paying `totalTiyin` out of `balanceTiyin`, for DISPLAY next to
 * the buy button ("85 400 -> 74 350"). `null` when either is not a tiyin string or the balance
 * does not cover the total: a screen then shows no "left" figure at all instead of a negative
 * or invented one. It never decides whether a purchase may happen: the server locks the wallet
 * and answers 422 INSUFFICIENT_BALANCE with its own numbers.
 */
export function balanceAfterPurchase(balanceTiyin: string, totalTiyin: string): string | null {
  if (!TIYIN_STRING.test(balanceTiyin) || !TIYIN_STRING.test(totalTiyin)) return null;
  const left = BigInt(balanceTiyin) - BigInt(totalTiyin);
  return left < 0n ? null : left.toString();
}
