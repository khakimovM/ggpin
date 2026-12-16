// The labels of the REAL price sources (D-35 (h), K1/K2) and the rule that re-checks a derived
// TON_UZS against its parents (D-35 (h), p5 S12 gate). The worker writes only these labels from a
// live source; the database stamps such rows with its own clock (migration k1_live_price_db_clock,
// D-35 (g)). Defined once for the worker (writer), the database trigger's prefix and the readers.
import { FX_PAIRS, convertPair, multiplyRates, percentOf, type FxPair } from '../money';
import { isDerivedFxSource, parseDerivedFxSource } from './price-sources';
import { FX_MAX_AGE_MS, MAX_CLOCK_SKEW_MS } from './pricing-constants';
import { isPlainPositiveRate } from './rate-shape';

/** Every live label starts so; the database trigger keys on it (`LIKE 'live:%'`). */
export const LIVE_SOURCE_PREFIX = 'live:';

/**
 * `FxRate.source` of each live pair (K1): TON_USDT from tonapi checked against Binance's spot
 * ticker, USDT_UZS from the Central Bank of Uzbekistan's USD rate plus FX_USDT_UZS_SPREAD_BPS.
 */
export const LIVE_FX_SOURCES = Object.freeze({
  TON_USDT: 'live:tonapi+binance',
  USDT_UZS: 'live:cbu',
} as const);
export type LiveFxPair = keyof typeof LIVE_FX_SOURCES;

/** `CostSnapshot.source` prefix of the Fragment cost (K2 variant B): `<prefix><micro-USD price>`. */
export const LIVE_FRAGMENT_COST_PREFIX = 'live:fragment-usd:';
const FRAGMENT_COST_LABEL = /^live:fragment-usd:[1-9]\d{0,14}$/;

/**
 * The label of a Fragment cost row priced from `microUsd` (the configured USD price of one Star or
 * one Premium term). The price is part of the label so the previous-snapshot rule (D-35 (f)) only
 * compares rows of the same configured price: an owner's price change starts a new class.
 */
export function liveFragmentCostSource(microUsd: bigint): string {
  const label = `${LIVE_FRAGMENT_COST_PREFIX}${microUsd.toString()}`;
  if (!FRAGMENT_COST_LABEL.test(label)) throw new RangeError('invalid Fragment USD price');
  return label;
}

export function isLiveFragmentCostSource(source: string): boolean {
  return FRAGMENT_COST_LABEL.test(source);
}

/**
 * `CostSnapshot.source` of the BuyPin game supplier (D-108): its price list under our API key, plus
 * BUYPIN_COST_SURCHARGE_BPS. One fixed label: the price itself is the supplier's, not our setting.
 */
export const LIVE_BUYPIN_COST_SOURCE = 'live:buypin';

export function isLiveFxSource(pair: string, source: string): boolean {
  return (Object.entries(LIVE_FX_SOURCES) as [string, string][]).some(
    ([livePair, label]) => livePair === pair && label === source,
  );
}

/** How far a stored derived TON_UZS may sit from its recomputation (rounding of the 18th decimal). */
export const DERIVED_FX_TOLERANCE_BPS = 1;

/** The columns the derived re-check reads. */
export interface FxRateCheckRow {
  readonly id: string;
  readonly pair: string;
  readonly rate: string;
  readonly source: string;
  readonly createdAt: Date;
}

const REFERENCE_AMOUNT = 10n ** 18n;

function scaled(pair: FxPair, rate: string): bigint {
  return convertPair({
    amount: REFERENCE_AMOUNT,
    pair,
    from: FX_PAIRS[pair].base,
    rate,
    rounding: 'down',
  });
}

/** True when `next` is more than `bps` away from `reference` (exactly `bps` is allowed). */
export function rateMovedMoreThan(
  pair: FxPair,
  reference: string,
  next: string,
  bps: number,
): boolean {
  const before = scaled(pair, reference);
  const after = scaled(pair, next);
  const move = after > before ? after - before : before - after;
  return move > percentOf(before, bps, 'down');
}

/** -1, 0 or 1 as rate `a` of `pair` is below, equal to or above `b`. */
export function compareRates(pair: FxPair, a: string, b: string): number {
  const x = scaled(pair, a);
  const y = scaled(pair, b);
  return x === y ? 0 : x > y ? 1 : -1;
}

/** The larger of two rates of one pair (a tie keeps `a`). */
export function higherRate(pair: FxPair, a: string, b: string): string {
  return scaled(pair, b) > scaled(pair, a) ? b : a;
}

function fresh(createdAt: Date, now: Date): boolean {
  const age = now.getTime() - createdAt.getTime();
  return age <= FX_MAX_AGE_MS && age >= -MAX_CLOCK_SKEW_MS;
}

/**
 * Why a derived TON_UZS may not price anything, or null (D-35 (h)): it is recomputed from the two
 * parents it names (TON_USDT × USDT_UZS, rounded up) and must equal the stored rate within
 * DERIVED_FX_TOLERANCE_BPS, and each parent must itself be fresh at `now` (a derived row written
 * from an old parent would otherwise live 30 more minutes) and not stamped after the derived row.
 * A non-derived row passes. Callers judge simulated parents separately (`fxRateSimulated`).
 */
export function derivedFxProblem(
  fx: FxRateCheckRow,
  parents: readonly FxRateCheckRow[],
  now: Date,
): string | null {
  if (fx.pair !== 'TON_UZS' || !isDerivedFxSource(fx.source)) return null;
  const ids = parseDerivedFxSource(fx.source);
  if (ids === null) return 'derived rate names no parents';
  const tonUsdt = parents.find((p) => p.id === ids[0] && p.pair === 'TON_USDT');
  const usdtUzs = parents.find((p) => p.id === ids[1] && p.pair === 'USDT_UZS');
  if (tonUsdt === undefined || usdtUzs === undefined)
    return 'a parent of the derived rate is missing';
  for (const parent of [tonUsdt, usdtUzs]) {
    if (!fresh(parent.createdAt, now)) return `parent ${parent.pair} of the derived rate is stale`;
    if (parent.createdAt.getTime() > fx.createdAt.getTime() + MAX_CLOCK_SKEW_MS) {
      return `parent ${parent.pair} is stamped after the derived rate`;
    }
  }
  // FxRate_rate_check keeps stored rates in this shape; anything else is refused, not computed.
  if (![fx, tonUsdt, usdtUzs].every((row) => isPlainPositiveRate(row.rate))) {
    return 'derived rate cannot be recomputed';
  }
  const expected = multiplyRates(tonUsdt.rate, usdtUzs.rate, 'up');
  return rateMovedMoreThan('TON_UZS', expected, fx.rate, DERIVED_FX_TOLERANCE_BPS)
    ? 'derived rate differs from its parents'
    : null;
}
