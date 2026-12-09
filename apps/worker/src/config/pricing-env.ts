import { MANUAL_FX_RATE_BOUNDS, PLAIN_RATE_RE, compareRates, type FxPair } from '@repo/shared';
import { z } from 'zod';

// K1/K2 (D-35 (a), (h)): the live price sources' settings. A live fulfillment worker
// (FULFILLMENT_DRY_RUN=false) refuses to boot without every one of them; a dry run ignores them
// (the simulators price everything), but a value that is set must still be well-formed.
//
// - FX_<PAIR>_MIN / _MAX: absolute bounds of each live rate (decimal strings, QUOTE per 1 BASE).
//   A fetched rate outside is never written. They must lie inside the code's own guard rails
//   (MANUAL_FX_RATE_BOUNDS), so a typo here cannot widen what any path accepts.
// - FX_USDT_UZS_SPREAD_BPS: added to the Central Bank's USD rate (USDT is bought above the
//   official rate); 0..1000 bps, explicit in live mode.
// - FX_SOURCE_MAX_DIVERGENCE_BPS: tonapi and Binance must agree within this, else TON_USDT is not
//   written (default 200 = 2%, at most 1000).
// - FX_DOWNSIDE_MAX_BPS (SA M2): USDT_UZS (its one source) more than this below the highest
//   anchor of the 24 h window is not written (default 300 = 3%, 1..1000); the owner confirms a real
//   fall with `fx:set`. A rise keeps the 10% rule.
// - FRAGMENT_*_PRICE_MICRO_USD (K2 variant B): Fragment's USD price of one Star and of each
//   Premium term, in micro-USD (1 USD = 1 000 000). The cost is this × the live TON_USDT.

const DIGITS = /^[1-9]\d{0,14}$/;

const rate = z.string().regex(PLAIN_RATE_RE, 'must be a positive decimal string').optional();
const microUsd = z
  .string()
  .regex(DIGITS, 'must be a positive integer (micro-USD) written with digits only')
  .transform((v) => BigInt(v))
  .optional();

export const workerPricingShape = {
  FX_USDT_UZS_MIN: rate,
  FX_USDT_UZS_MAX: rate,
  FX_TON_USDT_MIN: rate,
  FX_TON_USDT_MAX: rate,
  FX_USDT_UZS_SPREAD_BPS: z.coerce.number().int().min(0).max(1000).optional(),
  FX_SOURCE_MAX_DIVERGENCE_BPS: z.coerce.number().int().min(1).max(1000).default(200),
  FX_DOWNSIDE_MAX_BPS: z.coerce.number().int().min(1).max(1000).default(300),
  FRAGMENT_STAR_PRICE_MICRO_USD: microUsd,
  FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD: microUsd,
  FRAGMENT_PREMIUM_6M_PRICE_MICRO_USD: microUsd,
  FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD: microUsd,
} as const;

/**
 * Sanity bounds of the configured Fragment USD prices (micro-USD): a slipped digit is refused at
 * boot. Wide on purpose (Fragment's public prices in 2026: about $0.015 a Star, $12 / $16 / $29
 * for 3 / 6 / 12 months); they stop typos, not market moves.
 */
export const FRAGMENT_USD_PRICE_BOUNDS = Object.freeze({
  FRAGMENT_STAR_PRICE_MICRO_USD: { min: 5_000n, max: 50_000n },
  FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD: { min: 3_000_000n, max: 40_000_000n },
  FRAGMENT_PREMIUM_6M_PRICE_MICRO_USD: { min: 5_000_000n, max: 60_000_000n },
  FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD: { min: 10_000_000n, max: 100_000_000n },
} as const);

type PriceVar = keyof typeof FRAGMENT_USD_PRICE_BOUNDS;

export interface WorkerPricingSettings {
  readonly FX_USDT_UZS_MIN?: string | undefined;
  readonly FX_USDT_UZS_MAX?: string | undefined;
  readonly FX_TON_USDT_MIN?: string | undefined;
  readonly FX_TON_USDT_MAX?: string | undefined;
  readonly FX_USDT_UZS_SPREAD_BPS?: number | undefined;
  readonly FRAGMENT_STAR_PRICE_MICRO_USD?: bigint | undefined;
  readonly FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD?: bigint | undefined;
  readonly FRAGMENT_PREMIUM_6M_PRICE_MICRO_USD?: bigint | undefined;
  readonly FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD?: bigint | undefined;
}

/** The bounds of one live pair, or null when not both set. */
export function liveFxBounds(
  settings: WorkerPricingSettings,
  pair: 'USDT_UZS' | 'TON_USDT',
): { readonly min: string; readonly max: string } | null {
  const min = pair === 'USDT_UZS' ? settings.FX_USDT_UZS_MIN : settings.FX_TON_USDT_MIN;
  const max = pair === 'USDT_UZS' ? settings.FX_USDT_UZS_MAX : settings.FX_TON_USDT_MAX;
  return min === undefined || max === undefined ? null : { min, max };
}

/** True when `value` lies in [min, max] (rates of `pair`, compared exactly). */
export function rateWithin(pair: FxPair, value: string, min: string, max: string): boolean {
  return compareRates(pair, value, min) >= 0 && compareRates(pair, value, max) <= 0;
}

function pairProblems(settings: WorkerPricingSettings, pair: 'USDT_UZS' | 'TON_USDT'): string[] {
  const bounds = liveFxBounds(settings, pair);
  const name = `FX_${pair}`;
  if (bounds === null)
    return [`${name}_MIN and ${name}_MAX: required with FULFILLMENT_DRY_RUN=false`];
  const rails = MANUAL_FX_RATE_BOUNDS[pair];
  const problems: string[] = [];
  if (compareRates(pair, bounds.min, bounds.max) >= 0)
    problems.push(`${name}_MIN: must be below ${name}_MAX`);
  if (
    compareRates(pair, bounds.min, rails.min) < 0 ||
    compareRates(pair, bounds.max, rails.max) > 0
  ) {
    problems.push(`${name}_MIN/_MAX: must lie within ${rails.min}..${rails.max}`);
  }
  return problems;
}

/** Problems of a LIVE fulfillment worker's pricing settings (names and reasons, never values). */
export function livePricingProblems(settings: WorkerPricingSettings): string[] {
  const problems = [...pairProblems(settings, 'USDT_UZS'), ...pairProblems(settings, 'TON_USDT')];
  if (settings.FX_USDT_UZS_SPREAD_BPS === undefined) {
    problems.push('FX_USDT_UZS_SPREAD_BPS: required with FULFILLMENT_DRY_RUN=false (0 is allowed)');
  }
  for (const name of Object.keys(FRAGMENT_USD_PRICE_BOUNDS) as PriceVar[]) {
    const value = settings[name];
    const { min, max } = FRAGMENT_USD_PRICE_BOUNDS[name];
    if (value === undefined) {
      problems.push(`${name}: required with FULFILLMENT_DRY_RUN=false`);
    } else if (value < min || value > max) {
      problems.push(`${name}: must be within ${min.toString()}..${max.toString()} micro-USD`);
    }
  }
  return problems;
}
