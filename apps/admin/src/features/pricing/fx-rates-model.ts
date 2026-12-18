import {
  ADMIN_FX_PAIRS,
  AdminManualFxRateSchema,
  MANUAL_FX_RATE_BOUNDS,
  MANUAL_FX_SOURCE,
  PRICE_SYNC_EVERY_MS,
  compareFxRates,
  fxRateMoveBps,
  fxRateWithin,
  isDerivedFxSource,
  LIVE_FX_SOURCES,
  type AdminFxRate,
  type ManualFxPair,
} from '@repo/shared';

export type FxPair = AdminFxRate['pair'];
export type RateState = 'fresh' | 'soon' | 'stale';

const MINUTE_MS = 60_000;

/**
 * The worker writes a rate every PRICE_SYNC_EVERY_MS. Two missed runs in a row mean the rate is
 * being refused or its source is down: said while there is still time to confirm it.
 */
const SOON_AFTER_MS = 2 * PRICE_SYNC_EVERY_MS + MINUTE_MS;

export const pairText = (pair: FxPair): string => pair.replace('_', '/');

export function ageOf(rate: AdminFxRate, now: number): number {
  return Math.max(0, now - Date.parse(rate.createdAt));
}

/** The newest rate against the limit the API sells by (`FX_MAX_AGE_MS`, inclusive). */
export function rateState(rate: AdminFxRate | null, now: number, maxAgeMs: number): RateState {
  if (rate === null) return 'stale';
  const age = ageOf(rate, now);
  if (age > maxAgeMs) return 'stale';
  return age > Math.min(SOON_AFTER_MS, maxAgeMs) ? 'soon' : 'fresh';
}

export interface FxAlert {
  state: 'soon' | 'stale';
  pairs: readonly FxPair[];
  /** Everything is priced through USDT/UZS; the two TON rates price only Stars and Premium. */
  affected: 'ton' | 'all';
  /** `soon`: whole minutes since the oldest of these rates, and until it stops the prices. */
  sinceMin: number;
  leftMin: number;
}

/** The worst thing the newest rates say about the prices, or null while all of them are fresh. */
export function fxAlert(
  rates: Readonly<Record<FxPair, AdminFxRate | null>>,
  now: number,
  maxAgeMs: number,
): FxAlert | null {
  const inState = (state: RateState) =>
    ADMIN_FX_PAIRS.filter((pair) => rateState(rates[pair], now, maxAgeMs) === state);
  const stale = inState('stale');
  const state = stale.length > 0 ? 'stale' : 'soon';
  const pairs = state === 'stale' ? stale : inState('soon');
  if (pairs.length === 0) return null;
  const ages = pairs.flatMap((pair) => {
    const rate = rates[pair];
    return rate === null ? [] : [ageOf(rate, now)];
  });
  const oldest = Math.max(0, ...ages);
  return {
    state,
    pairs,
    affected: pairs.includes('USDT_UZS') ? 'all' : 'ton',
    sinceMin: Math.floor(oldest / MINUTE_MS),
    leftMin: Math.max(1, Math.ceil((maxAgeMs - oldest) / MINUTE_MS)),
  };
}

export function ageParts(ms: number): {
  unit: 'now' | 'minutes' | 'hours' | 'days';
  count: number;
} {
  const minutes = Math.floor(ms / MINUTE_MS);
  if (minutes < 1) return { unit: 'now', count: 0 };
  if (minutes < 120) return { unit: 'minutes', count: minutes };
  const hours = Math.floor(minutes / 60);
  return hours < 48
    ? { unit: 'hours', count: hours }
    : { unit: 'days', count: Math.floor(hours / 24) };
}

/**
 * The rate a new owner rate is compared with (the server's M-1 rule, `planFx`): the pair's newest
 * LIVE row, and only when the page holds none, its newest trusted (owner's or live) row. `rows` is
 * the pair's history, newest first. The owner's own rows never stand in for the market, so a chain
 * of small steps cannot walk the warning away from it.
 */
export function marketRate(pair: ManualFxPair, rows: readonly AdminFxRate[]): AdminFxRate | null {
  const live = rows.find((row) => row.source === LIVE_FX_SOURCES[pair]);
  if (live !== undefined) return live;
  return rows.find((row) => row.source === MANUAL_FX_SOURCE) ?? null;
}

export function sourceKind(source: string): 'manual' | 'live' | 'derived' | 'other' {
  if (source === MANUAL_FX_SOURCE) return 'manual';
  if (source.startsWith('live:')) return 'live';
  return isDerivedFxSource(source) ? 'derived' : 'other';
}

/** A rate as typed ("12 650", "3,41") in the API's shape, or null when it is not one. */
export function typedRate(text: string): string | null {
  const parsed = AdminManualFxRateSchema.safeParse(text.replace(/\s/g, '').replace(',', '.'));
  return parsed.success ? parsed.data : null;
}

export function rateInBounds(pair: ManualFxPair, rate: string): boolean {
  return fxRateWithin(pair, rate, MANUAL_FX_RATE_BOUNDS[pair]);
}

/** The signed move from the last rate in basis points (BigInt math of the shared money module). */
export function signedMoveBps(pair: ManualFxPair, last: string, next: string): number {
  const bps = Number(fxRateMoveBps(pair, last, next));
  return compareFxRates(pair, next, last) < 0 ? -bps : bps;
}
