// Labels the worker writes to FxRate.source / CostSnapshot.source and the API judges. Defined
// once for both apps: if the worker's name for fake prices drifted from what the API refuses,
// production could sell at simulated prices (docs/06 "Narx sinxronlash", D-34 (15)).

/** `source` of every row written from a simulated (dry-run) price source. */
export const SIMULATOR_SOURCE = 'simulator';

/** `FxRate.source` prefix of a derived row: `derived:<TON_USDT id>*<USDT_UZS id>`. */
export const DERIVED_FX_SOURCE_PREFIX = 'derived:';
const DERIVED_PREFIX = DERIVED_FX_SOURCE_PREFIX;
const FX_RATE_ID = /^[A-Za-z0-9_-]+$/;
/**
 * The whole derived source, anchored, with the two parent ids as groups 1 and 2. Written so that
 * JavaScript and PostgreSQL (`~`, `regexp_match`) read it the same way: the API's SQL matches
 * derived rows with this very string, so `derived:a*b*c` never passes there as `a*b` (K1 CR I-1)
 * while `parseDerivedFxSource` refuses it here.
 */
export const DERIVED_FX_SOURCE_PATTERN = '^derived:([A-Za-z0-9_-]+)\\*([A-Za-z0-9_-]+)$';
const DERIVED_SOURCE = new RegExp(DERIVED_FX_SOURCE_PATTERN);

/**
 * `source` of a derived TON_UZS row: the ids of the TON_USDT and USDT_UZS rows it was computed
 * from, in that order, so the API can judge the parents (a derived row is simulated when either
 * parent is).
 */
export function derivedFxSource(tonUsdtId: string, usdtUzsId: string): string {
  if (!FX_RATE_ID.test(tonUsdtId) || !FX_RATE_ID.test(usdtUzsId)) {
    throw new RangeError('derived FX source needs two plain FxRate ids');
  }
  return `${DERIVED_PREFIX}${tonUsdtId}*${usdtUzsId}`;
}

export function isDerivedFxSource(source: string): boolean {
  return source.startsWith(DERIVED_PREFIX);
}

/** The [TON_USDT id, USDT_UZS id] of a derived source, or null when it is malformed. */
export function parseDerivedFxSource(source: string): readonly [string, string] | null {
  const match = DERIVED_SOURCE.exec(source);
  const tonUsdtId = match?.[1];
  const usdtUzsId = match?.[2];
  return tonUsdtId !== undefined && usdtUzsId !== undefined ? [tonUsdtId, usdtUzsId] : null;
}

/** The columns of an FxRate row the simulated-data rule reads. */
export interface FxRateSourceRow {
  readonly id: string;
  readonly pair: string;
  readonly source: string;
}

/**
 * The parent rows `fxRateSimulated` needs for this rate: the two ids a well-formed derived
 * TON_UZS row names; none otherwise (the rule then decides without them).
 */
export function derivedFxParentIds(fx: FxRateSourceRow): readonly string[] {
  if (fx.pair !== 'TON_UZS' || !isDerivedFxSource(fx.source)) return [];
  const ids = parseDerivedFxSource(fx.source);
  if (ids === null || ids[0] === ids[1]) return [];
  return ids;
}

/**
 * True when a rate is, or may have been built from, simulator data: the one rule of the api's
 * price book and the worker's fixed-price watch (D-87 review CR M2). A derived rate (TON_UZS)
 * carries its parents' ids in `source`; `parents` are the rows of `derivedFxParentIds` that were
 * found, and THEY are judged (matching the derived row's own source alone would let a simulated
 * TON_USDT through). Fails closed: a derived source not proven well-formed counts as simulated.
 * Well-formed: the TON_UZS row, two DISTINCT parents, the first a TON_USDT row and the second a
 * USDT_UZS row, and neither parent simulator or itself derived.
 */
export function fxRateSimulated(fx: FxRateSourceRow, parents: readonly FxRateSourceRow[]): boolean {
  if (fx.source === SIMULATOR_SOURCE) return true;
  if (!isDerivedFxSource(fx.source)) return false;
  if (fx.pair !== 'TON_UZS') return true;
  const parentIds = parseDerivedFxSource(fx.source);
  if (parentIds === null) return true;
  const [tonUsdtId, usdtUzsId] = parentIds;
  if (tonUsdtId === usdtUzsId) return true;
  const tonUsdt = parents.find((parent) => parent.id === tonUsdtId);
  const usdtUzs = parents.find((parent) => parent.id === usdtUzsId);
  if (tonUsdt === undefined || usdtUzs === undefined) return true;
  if (tonUsdt.pair !== 'TON_USDT' || usdtUzs.pair !== 'USDT_UZS') return true;
  return [tonUsdt, usdtUzs].some(
    (parent) => parent.source === SIMULATOR_SOURCE || isDerivedFxSource(parent.source),
  );
}

/** True for a cost row written from a simulated (dry-run) source. */
export function costSnapshotSimulated(snapshot: { readonly source: string }): boolean {
  return snapshot.source === SIMULATOR_SOURCE;
}
