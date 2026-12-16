// Which price rows may price a customer where simulated prices are not allowed (production; SA L1
// of the K1/K2 audit, D-35 (h)): an allowlist of source classes, not "anything but the simulator".
import { LIVE_BUYPIN_COST_SOURCE, isLiveFragmentCostSource, isLiveFxSource } from './live-sources';
import { MANUAL_FX_PAIRS, MANUAL_FX_SOURCE } from './manual-fx';
import { isDerivedFxSource, parseDerivedFxSource, type FxRateSourceRow } from './price-sources';

/** The ProductRoute adapter of Fragment (worker FRAGMENT_ADAPTER): its costs must be live rows. */
export const FRAGMENT_COST_ADAPTER = 'FRAGMENT';

/** The ProductRoute adapter of the BuyPin game supplier (worker adapters/buypin, D-108). */
export const BUYPIN_COST_ADAPTER = 'BUYPIN';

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

// The labels each adapter's cost rows may carry. An adapter that is not listed prices nothing: a
// supplier is added here together with its live cost source (games: the supplier's own label).
const TRUSTED_COST_LABELS: ReadonlyMap<string, (source: string) => boolean> = new Map([
  [FRAGMENT_COST_ADAPTER, isLiveFragmentCostSource],
  [BUYPIN_COST_ADAPTER, (source) => source === LIVE_BUYPIN_COST_SOURCE],
]);

/**
 * True when a cost row may price where simulated prices are not allowed: its adapter is in the
 * allowlist above and the row carries one of that adapter's live labels (K2). Any other adapter or
 * label (a fixture, a typo, a supplier without a live source yet) fails closed.
 */
export function costSnapshotTrusted(snapshot: {
  readonly adapter: string;
  readonly source: string;
}): boolean {
  return TRUSTED_COST_LABELS.get(snapshot.adapter)?.(snapshot.source) ?? false;
}
