// The D-35 verdict on one live rate, in ONE place (pure): the worker's live sync judges a fetched
// rate with it, and the admin panel shows which rates it would accept now. The rows are read by
// @repo/db (pricing/fx-anchors.ts), also one query for both.
import { compareFxRates, fxRateMovesMoreThan, fxRateWithin, scaleFxRateBps } from '../money-fx';
import type { FxPair } from '../money';
import { LIVE_FX_SOURCES, type LiveFxPair } from './live-sources';
import { MAX_CLOCK_SKEW_MS } from './pricing-constants';

/** The reference window of the cumulative rule (D-35 (b)). */
export const LIVE_FX_WINDOW_MS = 24 * 3_600_000;

/** FX_DOWNSIDE_MAX_BPS when the worker's environment does not set it (pricing-env.ts). */
export const FX_DOWNSIDE_DEFAULT_BPS = 300;

export type LiveFxCause = 'BOUNDS' | 'DOWNSIDE' | 'JUMP' | 'NOREF';
export type LiveFxVerdict =
  { readonly ok: true } | { readonly ok: false; readonly cause: LiveFxCause };

export interface FxAnchor {
  readonly rate: string;
}

/** The reference rows of one live rate (D-35 (b), (c), (e)). */
export interface FxReferences<Row extends FxAnchor = FxAnchor> {
  /** The lowest and the highest same-class row of the window (one row when they coincide). */
  readonly extremes: readonly Row[];
  /** The owner's newest `manual` row of the window (the confirmation anchor), if any. */
  readonly manual: Row | null;
}

export interface LiveFxRules {
  readonly pair: FxPair;
  /** Absolute bounds (D-35 (a)); null for the derived TON_UZS (its parents had them). */
  readonly bounds: { readonly min: string; readonly max: string } | null;
  readonly references: FxReferences;
  /** The JUMP limit of the pair (`liveFxMaxJumpBps`). */
  readonly maxJumpBps: number;
  /**
   * FX_DOWNSIDE_MAX_BPS for USDT_UZS only (its one source, the Central Bank, is the reason for the
   * rule: SA M2, decision 1a); null for TON_USDT and the derived TON_UZS (two TON sources and the
   * divergence rule guard TON).
   */
  readonly downsideBps: number | null;
}

export interface LiveFxCandidate extends LiveFxRules {
  readonly rate: string;
  /** True for the derived TON_UZS: with no reference it is written (both parents passed). */
  readonly firstAllowed: boolean;
}

/** Every row a candidate is measured against: the owner's row is always one of them (SA M1). */
export function fxAnchors<Row extends FxAnchor>(references: FxReferences<Row>): readonly Row[] {
  return references.manual === null
    ? references.extremes
    : [...references.extremes, references.manual];
}

/** The lowest and the highest anchor, or null with none. */
export function fxAnchorRange(
  pair: FxPair,
  references: FxReferences,
): { readonly low: string; readonly high: string } | null {
  const rates = fxAnchors(references).map((row) => row.rate);
  const [first] = rates;
  if (first === undefined) return null;
  return rates.reduce(
    (range, rate) => ({
      low: compareFxRates(pair, rate, range.low) < 0 ? rate : range.low,
      high: compareFxRates(pair, rate, range.high) > 0 ? rate : range.high,
    }),
    { low: first, high: first },
  );
}

/**
 * (a) outside its absolute bounds: BOUNDS;
 * the anchors: the lowest and the highest SAME-CLASS row of the window, PLUS the owner's row of the
 *   window when there is one (SA M1: two legal steps after it cannot walk further than one). Same
 *   class = the same live label (D-35 (c)). The window starts at the owner's newer row (D-35 (e):
 *   that row is the owner's confirmation of a move);
 * SA M2: USDT_UZS (downsideBps set) more than downsideBps BELOW the highest anchor: DOWNSIDE
 *   (a too low rate sells below cost; the owner confirms a real fall);
 * (b) more than `maxJumpBps` from any anchor: JUMP. Checking both extremes is checking every row
 *   of the window: many small steps cannot walk a rate further than one step;
 * nothing to compare with in 24 h (the first live rate, or a source dead for a day): NOREF, the
 *   owner anchors (docs/06 runbook). The derived TON_UZS is the exception (`firstAllowed`).
 */
export function judgeLiveRate(candidate: LiveFxCandidate): LiveFxVerdict {
  const { pair, rate, bounds, references, downsideBps, maxJumpBps } = candidate;
  if (bounds !== null && !fxRateWithin(pair, rate, bounds)) return { ok: false, cause: 'BOUNDS' };
  const range = fxAnchorRange(pair, references);
  if (range === null) return candidate.firstAllowed ? { ok: true } : { ok: false, cause: 'NOREF' };
  if (
    downsideBps !== null &&
    compareFxRates(pair, rate, range.high) < 0 &&
    fxRateMovesMoreThan(pair, range.high, rate, downsideBps)
  ) {
    return { ok: false, cause: 'DOWNSIDE' };
  }
  const jumped = [range.low, range.high].some((anchor) =>
    fxRateMovesMoreThan(pair, anchor, rate, maxJumpBps),
  );
  return jumped ? { ok: false, cause: 'JUMP' } : { ok: true };
}

/** Decimals of the shown ends: far finer than any limit, short enough to read. */
const RANGE_DECIMALS = 6;

/**
 * The lowest and the highest rate `judgeLiveRate` accepts under `rules` (both accepted, rounded
 * inward), or null when it accepts none: no anchor at all (NOREF), or the anchors are further apart
 * than the limit allows (possible only after the limit was lowered).
 */
export function liveFxAcceptRange(
  rules: LiveFxRules,
): { readonly low: string; readonly high: string } | null {
  const { pair, bounds, references, maxJumpBps, downsideBps } = rules;
  const anchors = fxAnchorRange(pair, references);
  if (anchors === null) return null;
  const lows = [scaleFxRateBps(anchors.high, 10_000 - maxJumpBps, RANGE_DECIMALS, 'up')];
  const highs = [scaleFxRateBps(anchors.low, 10_000 + maxJumpBps, RANGE_DECIMALS, 'down')];
  if (downsideBps !== null) {
    lows.push(scaleFxRateBps(anchors.high, 10_000 - downsideBps, RANGE_DECIMALS, 'up'));
  }
  if (bounds !== null) {
    lows.push(bounds.min);
    highs.push(bounds.max);
  }
  const low = lows.reduce((a, b) => (compareFxRates(pair, b, a) > 0 ? b : a));
  const high = highs.reduce((a, b) => (compareFxRates(pair, b, a) < 0 ? b : a));
  return compareFxRates(pair, low, high) > 0 ? null : { low, high };
}

/** The reads behind `liveFxReferences` (@repo/db `fxAnchorReads`; a fake in unit tests). */
export interface FxAnchorReads<Row extends FxAnchor & { readonly createdAt: Date }> {
  /** The owner's newest `manual` row of `pair` in `[since, until]`. */
  latestManual(pair: FxPair, since: Date, until: Date): Promise<Row | null>;
  /** The lowest and highest row of `pair` labelled `source` in `[since, until]`. */
  extremes(pair: FxPair, source: string, since: Date, until: Date): Promise<readonly Row[]>;
}

/** `[since, until]` of the references at the database's `now`. */
export function liveFxWindow(now: Date): { readonly since: Date; readonly until: Date } {
  return {
    since: new Date(now.getTime() - LIVE_FX_WINDOW_MS),
    until: new Date(now.getTime() + MAX_CLOCK_SKEW_MS),
  };
}

/** The references of a sourced pair at the database's `now`: from the owner's row, when newer. */
export async function liveFxReferences<Row extends FxAnchor & { readonly createdAt: Date }>(
  reads: FxAnchorReads<Row>,
  pair: LiveFxPair,
  now: Date,
): Promise<FxReferences<Row>> {
  const { since, until } = liveFxWindow(now);
  const manual = await reads.latestManual(pair, since, until);
  const from = manual !== null && manual.createdAt > since ? manual.createdAt : since;
  return { extremes: await reads.extremes(pair, LIVE_FX_SOURCES[pair], from, until), manual };
}
