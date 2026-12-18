// The owner alert of the live price sources (K1/K2, D-35 (a)-(h)): a live FX rate or a Fragment
// cost was NOT written (a guard refused it, the sources disagree, a source failed). Quotes then stop
// once the last good row is FX_MAX_AGE_MS / COST_MAX_AGE_MS old (PRICE_UNAVAILABLE): fail closed.
// Like the reward alerts, the text is built from the refId alone (no row is read): the refId names
// the scope, the cause and the hour, so one alert per scope, cause and hour while it lasts.
import { z } from 'zod';

export const PRICE_ALERT_KINDS = ['priceSourceRefused'] as const;
export const PriceAlertKindSchema = z.enum(PRICE_ALERT_KINDS);
export type PriceAlertKind = z.infer<typeof PriceAlertKindSchema>;

/**
 * What was refused: one live pair, the derived TON_UZS, a clock check, a Fragment cost (COST) or the
 * price of a BuyPin game pack (BUYPIN, D-108).
 */
export const PRICE_ALERT_SCOPES = [
  'TONUSDT',
  'USDTUZS',
  'TONUZS',
  'CLOCK',
  'COST',
  'BUYPIN',
] as const;
export type PriceAlertScope = (typeof PRICE_ALERT_SCOPES)[number];

/**
 * Why (docs/06 "Jonli narx manbalari" runbook):
 * - SOURCE: a source did not answer, or answered something we cannot read;
 * - DIVERGENCE: tonapi and Binance differ by more than FX_SOURCE_MAX_DIVERGENCE_BPS;
 * - BOUNDS: outside the configured absolute bounds (FX_*_MIN/MAX, the per-product cost bounds);
 * - DOWNSIDE: USDT_UZS more than FX_DOWNSIDE_MAX_BPS below the highest anchor (SA M2);
 * - JUMP: more than the pair's jump limit (`liveFxMaxJumpBps`) away from a same-class row of the
 *   last 24 h (or the owner's newer rate), or from the previous cost snapshot;
 * - NOREF: no same-class row and no owner rate in the last 24 h: the owner anchors with `fx:set`;
 * - SKEW: the worker's clock and the database's differ by more than half MAX_CLOCK_SKEW_MS;
 * - NOFX: no fresh live TON_USDT to price the Fragment cost from;
 * - EMPTY: a supplier's price list was read, and none of a product's packs has a price in it.
 */
export const PRICE_ALERT_CAUSES = [
  'SOURCE',
  'DIVERGENCE',
  'BOUNDS',
  'DOWNSIDE',
  'JUMP',
  'NOREF',
  'SKEW',
  'NOFX',
  'EMPTY',
] as const;
export type PriceAlertCause = (typeof PRICE_ALERT_CAUSES)[number];

/**
 * The catalog keys of `priceSourceRefused` (`alerts.price.*`, both locales): a plain sentence for
 * every scope group and cause the worker raises. The refId stays `<scope>_<cause>_<hour>`, so a job
 * queued by an older worker reads the new texts and the other way round.
 */
export const PRICE_ALERT_TEXT_CAUSES = Object.freeze({
  fx: ['SOURCE', 'DIVERGENCE', 'BOUNDS', 'DOWNSIDE', 'JUMP', 'NOREF'],
  clock: ['SKEW'],
  cost: ['NOFX', 'BOUNDS', 'JUMP'],
  buypin: ['BOUNDS', 'JUMP', 'EMPTY'],
} as const satisfies Record<string, readonly PriceAlertCause[]>);
export type PriceAlertTextGroup = keyof typeof PRICE_ALERT_TEXT_CAUSES;

const TEXT_GROUP: Readonly<Record<PriceAlertScope, PriceAlertTextGroup>> = Object.freeze({
  TONUSDT: 'fx',
  USDTUZS: 'fx',
  TONUZS: 'fx',
  CLOCK: 'clock',
  COST: 'cost',
  BUYPIN: 'buypin',
});

/** The text of a refId that is not one, or of a scope and cause that never go together. */
export const PRICE_ALERT_FALLBACK_KEY = 'alerts.price.sourceRefused';

/** The catalog key of one refusal: `alerts.price.<group>.<CAUSE>`, or the general text. */
export function priceAlertKey(scope: PriceAlertScope, cause: PriceAlertCause): string {
  const group = TEXT_GROUP[scope];
  const causes: readonly PriceAlertCause[] = PRICE_ALERT_TEXT_CAUSES[group];
  return causes.includes(cause) ? `alerts.price.${group}.${cause}` : PRICE_ALERT_FALLBACK_KEY;
}

const HOUR_MS = 3_600_000;

/** `<scope>_<cause>_<hours since the epoch>`: one alert per scope, cause and hour. */
export function priceAlertRef(
  scope: PriceAlertScope,
  cause: PriceAlertCause,
  nowMs: number,
): string {
  return `${scope}_${cause}_${String(Math.floor(nowMs / HOUR_MS))}`;
}

const REF = new RegExp(
  `^(${PRICE_ALERT_SCOPES.join('|')})_(${PRICE_ALERT_CAUSES.join('|')})_(\\d{1,10})$`,
);

/** The scope and cause of a price alert refId, or null for anything else. */
export function parsePriceAlertRef(
  refId: string,
): { readonly scope: PriceAlertScope; readonly cause: PriceAlertCause } | null {
  const match = REF.exec(refId);
  const scope = PRICE_ALERT_SCOPES.find((s) => s === match?.[1]);
  const cause = PRICE_ALERT_CAUSES.find((c) => c === match?.[2]);
  return scope === undefined || cause === undefined ? null : { scope, cause };
}

/** The refId pattern a worker job must match (notify-worker-refs.ts), group `ph` = the hour. */
export const PRICE_ALERT_REF_SOURCE = `(?:${PRICE_ALERT_SCOPES.join('|')})_(?:${PRICE_ALERT_CAUSES.join('|')})_(?<ph>\\d{1,10})`;
