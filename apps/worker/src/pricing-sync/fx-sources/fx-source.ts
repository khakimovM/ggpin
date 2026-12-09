import { PLAIN_RATE_RE, ZERO_RATE_RE, type FxPair } from '@repo/shared';
import { z } from 'zod';

/**
 * Pairs an FX source quotes directly. TON_UZS is never fetched: it is derived from these two
 * (TON_USDT × USDT_UZS, rounded up) so the three stored rates can never disagree.
 */
export const SOURCED_FX_PAIRS = ['USDT_UZS', 'TON_USDT'] as const satisfies readonly FxPair[];
export type SourcedFxPair = (typeof SOURCED_FX_PAIRS)[number];

export interface FxQuote {
  readonly pair: SourcedFxPair;
  /** Decimal string: QUOTE major units per 1 BASE major unit (FxRate.rate). */
  readonly rate: string;
  /** A live source's label of this pair (LIVE_FX_SOURCES, K1); absent for other sources. */
  readonly source?: string;
}

/**
 * Where FX rates come from: the simulator (dry run) or, from K1, the live public sources
 * (LiveFxSource: tonapi + Binance, the Central Bank of Uzbekistan).
 */
export interface FxSource {
  /**
   * FxRate.source of a REAL source's rows (see storedSourceLabel: reserved names are refused).
   * A simulated source's rows always get SIMULATOR_SOURCE, which the API refuses in production.
   */
  readonly name: string;
  /** Fake data. Used only while FULFILLMENT_DRY_RUN=true; decides the stored label. */
  readonly simulated: boolean;
  /**
   * A production source (K1, LiveFxSource): each quote carries its LIVE_FX_SOURCES label and the
   * full D-35 guard runs (live-fx-sync.ts). In a live worker only such a source writes.
   */
  readonly live?: boolean;
  /**
   * Raw quotes. Typed `unknown` on purpose: whatever a source returns is untrusted input and the
   * sync service validates every item with FxQuoteSchema before using it. `now`: the live sync
   * passes the database clock (a calendar-day source and the alert hours follow it).
   */
  fetchRates(now?: Date): Promise<readonly unknown[]>;
}

export const FX_SOURCE = Symbol('FX_SOURCE');

// Same shape the FxRate_rate_check constraint accepts (≤ 18 decimals, not zero), plus no
// leading zeros and a bounded integer part: a source answer is untrusted input even when typed.

export const FxQuoteSchema = z
  .object({
    pair: z.enum(SOURCED_FX_PAIRS),
    rate: z
      .string()
      .regex(PLAIN_RATE_RE, 'rate must be a positive decimal string with at most 18 decimals')
      .refine((rate) => !ZERO_RATE_RE.test(rate), 'rate must be positive'),
    source: z.string().min(1).max(64).optional(),
  })
  .strict();
