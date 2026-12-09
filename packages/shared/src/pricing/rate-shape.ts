// The one shape of a stored FX rate (FxRate.rate, FxRate_rate_check): a plain decimal string, no
// leading zeros, at most 12 integer digits and 18 decimals, not zero. Every writer and checker of a
// rate (the owner's `fx:set`, the worker's sources and settings, the derived re-check) uses this.

/** A plain decimal with the FxRate shape; zero passes this one (see ZERO_RATE_RE). */
export const PLAIN_RATE_RE = /^(0|[1-9]\d{0,11})(\.\d{1,18})?$/;

/** Zero written as a plain decimal (`0`, `0.000`). */
export const ZERO_RATE_RE = /^0(\.0+)?$/;

/** True for a positive rate in the stored shape. */
export function isPlainPositiveRate(text: string): boolean {
  return PLAIN_RATE_RE.test(text) && !ZERO_RATE_RE.test(text);
}
