// Hot-wallet payout limits, part of the money module (rules/40, rules/45). Split out of
// money-pricing.ts (which re-exports it) to keep that file within the size limit.
import { MoneyError } from './money';

function requireBigInt(value: bigint, name: string, min: bigint): void {
  if (typeof value !== 'bigint') throw new MoneyError(`${name} must be a bigint`);
  if (value < min) throw new MoneyError(`${name} must be at least ${min}`);
}

// Moved from the worker's TON module (rules/45, docs/06 "Limitlar") so the money math lives in
// one module. Pure bigint comparisons in nanotons: the rolling 24 h sum is read by the worker
// inside its signing transaction. "Exactly at the limit" is allowed; one nanoton more is refused
// (the order is HELD).

export interface TonLimits {
  readonly perOrderMaxNano: bigint;
  readonly dailyMaxNano: bigint;
}

export type TonLimitRefusal = 'LIMIT_PER_ORDER' | 'LIMIT_DAILY';

export type TonLimitVerdict =
  { readonly ok: true } | { readonly ok: false; readonly reason: TonLimitRefusal };

// The one per-order comparison, shared by the worker's signing check and the API's checkout
// copy below, so the two can never disagree on the boundary.
function withinPerOrderLimit(amountNano: bigint, perOrderMaxNano: bigint): boolean {
  return amountNano <= perOrderMaxNano;
}

/**
 * `spentLast24hNano` counts EVERY transfer of the wallet of the last 24 hours, whatever its status:
 * the EXPIRED ones (provably never sent) too, and the bounced and failed ones. Conservative (audit
 * I-4, D-60 (2)): a payout re-signed after EXPIRED counts twice towards the daily limit, so the
 * limit can only refuse earlier, never let more out. The per-order limit is checked first.
 */
export function checkTonLimits(
  amountNano: bigint,
  spentLast24hNano: bigint,
  limits: TonLimits,
): TonLimitVerdict {
  requireBigInt(amountNano, 'a TON payout', 1n);
  requireBigInt(spentLast24hNano, 'the spent sum', 0n);
  if (!withinPerOrderLimit(amountNano, limits.perOrderMaxNano)) {
    return { ok: false, reason: 'LIMIT_PER_ORDER' };
  }
  if (spentLast24hNano + amountNano > limits.dailyMaxNano) {
    return { ok: false, reason: 'LIMIT_DAILY' };
  }
  return { ok: true };
}

/**
 * Checkout copy of the per-order limit (K7): the API refuses to quote, show or sell a pack whose
 * locked cost is a TON payout above `CHECKOUT_MAX_TON_NANO` (preflight pins it to the worker's
 * `TON_MAX_PER_ORDER_NANO`), so such an order is never paid only to be HELD. A TON cost is already
 * in nanotons: no FX step, nothing to round. A USDT cost (paid by a supplier) is no TON payout
 * and is not limited here. Any other currency (a stored string this code does not know) is
 * refused: fail closed (SA K7-L1). Same boundary as `checkTonLimits`: exactly at the limit
 * passes, one nanoton more is refused.
 */
export function quoteCostWithinTonLimit(
  cost: { readonly costCurrency: string; readonly costMinor: bigint },
  checkoutMaxTonNano: bigint,
): boolean {
  requireBigInt(checkoutMaxTonNano, 'the checkout TON limit', 1n);
  if (cost.costCurrency === 'USDT') return true;
  if (cost.costCurrency !== 'TON') return false;
  requireBigInt(cost.costMinor, 'a TON cost', 0n);
  return withinPerOrderLimit(cost.costMinor, checkoutMaxTonNano);
}

/** The balance pays the amount and keeps the fee reserve (D-56 (12): fees are not in maxCost). */
export function coversPayout(
  balanceNano: bigint,
  amountNano: bigint,
  feeReserveNano: bigint,
): boolean {
  return balanceNano >= amountNano + feeReserveNano;
}

/** Under the alert threshold (TON_MIN_BALANCE_ALERT_NANO): the owner is told. */
export function isLowBalance(balanceNano: bigint, alertBelowNano: bigint): boolean {
  return balanceNano < alertBelowNano;
}
