// The floor a FIXED package price must clear (D-87, security audit M-1). Part of the money module
// (rules/40), split out of money-pricing.ts (which re-exports it) to keep that file within the
// size limit. A formula price carries the delivery rewards and the network fee in its markup
// (D-72 (10)); an owner's fixed price does not, so the floor of a fixed price adds them.
import { convertPairForCost, mulDiv, percentOf } from './money';
import { PROMO_TOTAL_MAX_BPS } from './promo/promo-settings';

/**
 * The TON network fee one Fragment payout is assumed to cost when a fixed price is checked:
 * 0.05 TON, the worker's default `TON_FEE_RESERVE_NANO`. The fee is not in `maxCost` (D-56 (12)),
 * so a fixed price must carry it itself. A USDT supplier is paid without a TON fee.
 */
export const FIXED_PRICE_TON_FEE_NANO = 50_000_000n;

/**
 * The rewards one sale may give away, in the worst case: `PROMO_TOTAL_MAX_BPS` (referral +
 * cashback + the biggest discount tier, 5 %) of the price, rounded UP. The configured rates can
 * only be lower, so the floor never trusts a setting that may change after the price is saved.
 */
export function fixedPriceRewardReserveTiyin(priceTiyin: bigint): bigint {
  return percentOf(priceTiyin, PROMO_TOTAL_MAX_BPS, 'up');
}

/** The network fee of one payout in tiyin, rounded UP at the order's own rate; 0 for USDT. */
export function fixedPriceFeeTiyin(costCurrency: 'TON' | 'USDT', rate: string): bigint {
  if (costCurrency !== 'TON') return 0n;
  return convertPairForCost({
    amount: FIXED_PRICE_TON_FEE_NANO,
    pair: 'TON_UZS',
    from: 'TON',
    rate,
  });
}

/**
 * What a FIXED price must leave on top of cost + minimum margin: the worst-case rewards of that
 * price and the TON fee of one payout. `maxCostFor` subtracts it (`reserveTiyin`, SA L-4), so a
 * cost that drifts up to the stored ceiling still leaves rewards, fee and margin covered.
 */
export function fixedPriceReserveTiyin(
  priceTiyin: bigint,
  costCurrency: 'TON' | 'USDT',
  rate: string,
): bigint {
  return fixedPriceRewardReserveTiyin(priceTiyin) + fixedPriceFeeTiyin(costCurrency, rate);
}

export interface FixedPriceFloorInput {
  /** The cost of the units sold, in tiyin, rounded UP. */
  readonly costTiyin: bigint;
  readonly minMarginTiyin: bigint;
  readonly costCurrency: 'TON' | 'USDT';
  readonly rate: string;
}

/**
 * The lowest price p whose `p − fixedPriceRewardReserveTiyin(p)` still covers cost + network fee +
 * minimum margin. Exact: `p − ceil(p × b / 10 000) = floor(p × (10 000 − b) / 10 000)`, which is at
 * least the need exactly when `p ≥ ceil(need × 10 000 / (10 000 − b))`.
 */
export function fixedPriceFloorTiyin(input: FixedPriceFloorInput): bigint {
  const need =
    input.costTiyin + fixedPriceFeeTiyin(input.costCurrency, input.rate) + input.minMarginTiyin;
  return mulDiv(need, 10_000n, BigInt(10_000 - PROMO_TOTAL_MAX_BPS), 'up');
}
