import { LIVE_FX_MAX_JUMP_BPS, compareRates, rateMovedMoreThan, type FxPair } from '@repo/shared';
import { rateWithin } from '../config/pricing-env';
import type { FxReferences } from './live-price.repository';

export type LiveFxCause = 'BOUNDS' | 'DOWNSIDE' | 'JUMP' | 'NOREF';

export type LiveFxVerdict =
  { readonly ok: true } | { readonly ok: false; readonly cause: LiveFxCause };

export interface LiveFxCandidate {
  readonly pair: FxPair;
  readonly rate: string;
  /** The configured absolute bounds (D-35 (a)); null for the derived TON_UZS (its parents had them). */
  readonly bounds: { readonly min: string; readonly max: string } | null;
  readonly references: FxReferences;
  /** True for the derived TON_UZS: with no reference it is written (both parents passed). */
  readonly firstAllowed: boolean;
  /**
   * FX_DOWNSIDE_MAX_BPS for USDT_UZS only (its one source, the Central Bank, is the reason for the
   * rule: SA M2, decision 1a); null for TON_USDT and the derived TON_UZS (two TON sources and the
   * divergence rule guard TON).
   */
  readonly downsideBps: number | null;
}

/**
 * The D-35 verdict on one live rate (pure):
 * (a) outside its configured bounds: BOUNDS;
 * the anchors: the lowest and the highest SAME-CLASS row of the window, PLUS the owner's `fx:set`
 *   row of the window when there is one (SA M1: the owner's rate always stays an anchor, so two
 *   legal steps after it cannot walk further than one). Same class = the same live label (simulator,
 *   fixtures and the other live label never count; D-35 (c)). The window starts at the owner's
 *   newer row (D-35 (e): that row is the owner's confirmation of a move);
 * SA M2: USDT_UZS (downsideBps set) more than downsideBps BELOW the highest anchor: DOWNSIDE
 *   (a too low rate sells below cost; the owner confirms a real fall with `fx:set`);
 * (b) more than the pair's LIVE_FX_MAX_JUMP_BPS (TON_USDT and TON_UZS 20%, USDT_UZS 10%; D-116) from
 *   any anchor: JUMP. Checking both extremes is checking every row of the window: many small steps
 *   cannot walk a rate further than one step;
 * nothing to compare with in 24 h (the first live rate, or a source dead for a day): NOREF, the
 *   owner anchors with `fx:set` (docs/06 runbook). The derived TON_UZS is the exception
 *   (`firstAllowed`): its parents were each guarded already.
 */
export function judgeLiveRate(candidate: LiveFxCandidate): LiveFxVerdict {
  const { pair, rate, bounds, references, downsideBps } = candidate;
  if (bounds !== null && !rateWithin(pair, rate, bounds.min, bounds.max)) {
    return { ok: false, cause: 'BOUNDS' };
  }
  const anchors =
    references.manual === null ? references.extremes : [...references.extremes, references.manual];
  if (anchors.length === 0) {
    return candidate.firstAllowed ? { ok: true } : { ok: false, cause: 'NOREF' };
  }
  if (downsideBps !== null) {
    const highest = anchors.reduce((a, b) => (compareRates(pair, b.rate, a.rate) > 0 ? b : a));
    if (
      compareRates(pair, rate, highest.rate) < 0 &&
      rateMovedMoreThan(pair, highest.rate, rate, downsideBps)
    ) {
      return { ok: false, cause: 'DOWNSIDE' };
    }
  }
  const limit = LIVE_FX_MAX_JUMP_BPS[pair];
  const jumped = anchors.some((row) => rateMovedMoreThan(pair, row.rate, rate, limit));
  return jumped ? { ok: false, cause: 'JUMP' } : { ok: true };
}
