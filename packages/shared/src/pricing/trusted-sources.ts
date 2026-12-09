// Which price rows may price a customer where simulated prices are not allowed (production; SA L1
// of the K1/K2 audit, D-35 (h)): an allowlist of source classes, not "anything but the simulator".
import { isLiveFragmentCostSource, isLiveFxSource } from './live-sources';
import { MANUAL_FX_PAIRS, MANUAL_FX_SOURCE } from './manual-fx';
import { isDerivedFxSource, parseDerivedFxSource, type FxRateSourceRow } from './price-sources';

/** The ProductRoute adapter of Fragment (worker FRAGMENT_ADAPTER): its costs must be live rows. */
export const FRAGMENT_COST_ADAPTER = 'FRAGMENT';

// SA L-b: an owner's row only of a pair the owner types (MANUAL_FX_PAIRS: never TON_UZS itself).
function trustedOwnRow(row: FxRateSourceRow): boolean {
  const ownerPair = (MANUAL_FX_PAIRS as readonly string[]).includes(row.pair);
  return (row.source === MANUAL_FX_SOURCE && ownerPair) || isLiveFxSource(row.pair, row.source);
}

/**
 * True when an FX rate is of a trusted class: the owner's `fx:set` row (`manual`, USDT_UZS or
 * TON_USDT only), the live label
 * of its own pair (LIVE_FX_SOURCES), or a derived TON_UZS whose two parents (found in `parents`,
 * TON_USDT first, USDT_UZS second) are each of those classes. Any other label (a fixture, a former
 * source name, a typo) fails closed.
 */
export function fxRateTrusted(fx: FxRateSourceRow, parents: readonly FxRateSourceRow[]): boolean {
  if (!isDerivedFxSource(fx.source)) return trustedOwnRow(fx);
  const ids = parseDerivedFxSource(fx.source);
  if (fx.pair !== 'TON_UZS' || ids === null) return false;
  const tonUsdt = parents.find((p) => p.id === ids[0] && p.pair === 'TON_USDT');
  const usdtUzs = parents.find((p) => p.id === ids[1] && p.pair === 'USDT_UZS');
  return (
    tonUsdt !== undefined &&
    usdtUzs !== undefined &&
    trustedOwnRow(tonUsdt) &&
    trustedOwnRow(usdtUzs)
  );
}

/**
 * True when a cost row may price where simulated prices are not allowed: a FRAGMENT row only with a
 * live Fragment label (K2). Rows of other adapters keep the earlier rule (anything but the
 * simulator, which `costSnapshotSimulated` refuses): no real supplier source exists yet.
 */
export function costSnapshotTrusted(snapshot: {
  readonly adapter: string;
  readonly source: string;
}): boolean {
  return snapshot.adapter !== FRAGMENT_COST_ADAPTER || isLiveFragmentCostSource(snapshot.source);
}
