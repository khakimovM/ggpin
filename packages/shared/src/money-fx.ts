// FX rate comparisons (the owner's manual rate, D-35 (a), (b), (e); plan Q4). Part of the money
// module (.claude/rules/40-domain-money.md): rates are decimal strings and are compared only as
// BigInts, never as floats.
import {
  FX_PAIRS,
  MoneyError,
  convertPair,
  mulDiv,
  parseRate,
  percentOf,
  type FxPair,
  type Rounding,
} from './money';

// Both rates convert the same reference amount of the pair's base currency into the quote
// currency. 10^30 minor units keep the result exact for every stored pair and every rate with up
// to 18 decimals (the most a rate may have), so equal rates compare equal and the order is exact.
const REFERENCE_AMOUNT = 10n ** 30n;

function scaled(pair: FxPair, rate: string): bigint {
  return convertPair({
    amount: REFERENCE_AMOUNT,
    pair,
    from: FX_PAIRS[pair].base,
    rate,
    rounding: 'down',
  });
}

/** -1, 0 or 1 as `a` is below, equal to or above `b` (both rates of `pair`). */
export function compareFxRates(pair: FxPair, a: string, b: string): -1 | 0 | 1 {
  const x = scaled(pair, a);
  const y = scaled(pair, b);
  return x === y ? 0 : x < y ? -1 : 1;
}

/** True when `rate` lies in `[bounds.min, bounds.max]` (both inclusive). */
export function fxRateWithin(
  pair: FxPair,
  rate: string,
  bounds: { readonly min: string; readonly max: string },
): boolean {
  return compareFxRates(pair, rate, bounds.min) >= 0 && compareFxRates(pair, rate, bounds.max) <= 0;
}

/**
 * True when `next` is more than `maxJumpBps` away from `previous`, in either direction, measured
 * against `previous`. A move of exactly the limit is not a jump. The limit is rounded down, so a
 * move a fraction of a unit above it already counts (the safe side: the owner confirms).
 */
export function fxRateMovesMoreThan(
  pair: FxPair,
  previous: string,
  next: string,
  maxJumpBps: number,
): boolean {
  const before = scaled(pair, previous);
  const after = scaled(pair, next);
  const move = after > before ? after - before : before - after;
  return move > percentOf(before, maxJumpBps, 'down');
}

/** The move from `previous` to `next` in whole basis points, rounded up (for the owner to read). */
export function fxRateMoveBps(pair: FxPair, previous: string, next: string): bigint {
  const before = scaled(pair, previous);
  const after = scaled(pair, next);
  const move = after > before ? after - before : before - after;
  return mulDiv(move, 10_000n, before, 'up');
}

const BPS = 10_000n;

/**
 * `rate` × `bps` / 10000 as a plain decimal string with at most `decimals` decimals, rounded in the
 * given direction (a shown limit is rounded inward, so it is itself inside the limit).
 */
export function scaleFxRateBps(
  rate: string,
  bps: number,
  decimals: number,
  rounding: Rounding,
): string {
  const { numerator, scaleDigits } = parseRate(rate);
  const units = mulDiv(
    numerator * 10n ** BigInt(decimals),
    BigInt(bps),
    BPS * 10n ** BigInt(scaleDigits),
    rounding,
  );
  const digits = units.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * The move limit (bps) of an amount that is INVERSELY proportional to a rate whose own moves are
 * limited to `rateMaxJumpBps` (the Fragment cost in TON = USD price / TON_USDT). A legal rate drop
 * of m bps raises the amount by 10000² / (10000 − m) − 10000 bps (a 10% drop: +11.11%), more than
 * m itself, so the same limit would refuse a legal move. Rounded up, so a legal rate move never
 * trips it: 1000 → 1112. A rate rise lowers the amount by less than m, which is inside it too.
 */
export function inverseJumpLimitBps(rateMaxJumpBps: number): number {
  if (!Number.isSafeInteger(rateMaxJumpBps) || rateMaxJumpBps < 0 || rateMaxJumpBps >= 10_000) {
    throw new MoneyError('rateMaxJumpBps must be an integer in [0, 10000)');
  }
  return Number(mulDiv(BPS, BPS, BPS - BigInt(rateMaxJumpBps), 'up') - BPS);
}

/**
 * The live Fragment cost's JUMP limit (D-35 (f)) for a live TON_USDT limit of `tonMaxJumpBps` (the
 * owner's setting, pricing/fx-jump-limit.ts): the cost is the USD price over TON_USDT, so a legal
 * 20% drop is +25% here. One bps more (2501): 2000 converts exactly, and the cost itself is
 * rounded up to a whole nanoTON.
 */
export function costMaxJumpBps(tonMaxJumpBps: number): number {
  return inverseJumpLimitBps(tonMaxJumpBps) + 1;
}

/**
 * True when `next` is more than `maxJumpBps` away from `previous` (minor units), in either
 * direction, measured against `previous`. A move of exactly the limit is not a jump; the limit is
 * rounded down, so a fraction of a unit above it already is.
 */
export function amountMovesMoreThan(previous: bigint, next: bigint, maxJumpBps: number): boolean {
  const move = next > previous ? next - previous : previous - next;
  return move > percentOf(previous, maxJumpBps, 'down');
}
