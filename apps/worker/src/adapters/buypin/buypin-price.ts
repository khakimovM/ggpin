import { applyMarkup } from '@repo/shared';

// What one BuyPin price costs us: shared by the cost sync (the price we sell from) and the check
// right before the purchase (the price we would pay), so the two can be compared.

/**
 * Absolute bounds of one price, in micro-USDT (0.05 .. 1000 USD): they catch only an absurd number.
 * A wrong but plausible one is stopped by the jump guard of the cost source and, at the purchase, by
 * the order's own ceiling.
 */
export const BUYPIN_PRICE_BOUNDS = Object.freeze({ min: 50_000n, max: 1_000_000_000n });

export function buypinPriceInBounds(priceMicroUsdt: bigint): boolean {
  return priceMicroUsdt >= BUYPIN_PRICE_BOUNDS.min && priceMicroUsdt <= BUYPIN_PRICE_BOUNDS.max;
}

/** BUYPIN_COST_SURCHARGE_BPS on top, rounded UP: a cost is never short. */
export function buypinCost(priceMicroUsdt: bigint, surchargeBps: number): bigint {
  return applyMarkup(priceMicroUsdt, surchargeBps, 'up');
}
