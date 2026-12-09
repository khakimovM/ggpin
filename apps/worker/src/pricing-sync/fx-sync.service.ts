import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { FX_MAX_JUMP_BPS, derivedFxSource, multiplyRates, type FxPair } from '@repo/shared';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.module';
import { exceedsJumpLimit } from './fx-jump-guard';
import {
  FX_SOURCE,
  SOURCED_FX_PAIRS,
  type FxQuote,
  type FxSource,
  type SourcedFxPair,
} from './fx-sources/fx-source';
import {
  PricingSyncRepository,
  type FxRateStore,
  type StoredFxRate,
} from './pricing-sync.repository';
import { validFxQuotes } from './fx-quotes';
import { LiveFxSync } from './live-fx-sync';
import { storedSourceLabel } from './source-label';

export interface FxSyncResult {
  /** Pairs stored in this run, TON_UZS last when it was derived. */
  readonly written: readonly FxPair[];
  /** Sourced pairs NOT stored: missing/invalid in the source answer or blocked by the jump guard. */
  readonly skipped: readonly SourcedFxPair[];
}

export const NOTHING_WRITTEN: FxSyncResult = { written: [], skipped: [...SOURCED_FX_PAIRS] };

/**
 * One FX sync run (docs/06 "Narx sinxronlash"): USDT_UZS and TON_USDT from the source, each
 * validated and jump-guarded against the last stored rate of its pair, then TON_UZS derived
 * from the two rows written in THIS run. The derived row is skipped unless both parents were
 * written now, so it never mixes a fresh rate with an old one.
 *
 * A live source (K1) is handed to LiveFxSync, which runs the full D-35 guard instead. In a live
 * worker (dry run off) ONLY a live source writes: the simulator and any other source are refused.
 */
@Injectable()
export class FxSyncService {
  private readonly logger = new Logger(FxSyncService.name);

  constructor(
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @Inject(FX_SOURCE) private readonly source: FxSource,
    @Inject(PricingSyncRepository) private readonly repository: FxRateStore,
    @Optional() @Inject(LiveFxSync) private readonly live: Pick<LiveFxSync, 'run'> | null = null,
  ) {}

  /**
   * `now` is the caller's clock (the processor passes `new Date()`); it bounds which stored row
   * the jump guard may compare with, and is a parameter so tests can pin it.
   */
  async run(now: Date): Promise<FxSyncResult> {
    if (this.source.live === true) {
      if (this.live !== null) return this.live.run(this.source, now);
      this.logger.error('fx sync: a live FX source without the live sync; nothing written');
      return NOTHING_WRITTEN;
    }
    // Fails closed: with dry-run off only the live source (K1, with every D-35 guard) may write,
    // so nothing is written and quotes stop once the last rates pass FX_MAX_AGE_MS (30 min).
    if (!this.config.FULFILLMENT_DRY_RUN) {
      this.logger.error(
        `fx sync: ${this.source.simulated ? 'a simulated' : 'a non-live'} FX source with FULFILLMENT_DRY_RUN=false; nothing written`,
      );
      return NOTHING_WRITTEN;
    }
    const label = storedSourceLabel(this.source);
    if (label === null) {
      this.logger.error(
        `fx sync: a real FX source may not be named ${JSON.stringify(this.source.name)} (empty, simulator and derived: are reserved); nothing written`,
      );
      return NOTHING_WRITTEN;
    }

    const quotes = validFxQuotes(await this.source.fetchRates(), this.source.name, this.logger);
    const accepted: FxQuote[] = [];
    const skipped: SourcedFxPair[] = [];
    for (const pair of SOURCED_FX_PAIRS) {
      const quote = quotes.get(pair);
      if (quote === undefined) {
        skipped.push(pair);
        continue;
      }
      const last = await this.repository.latestFxRate(pair, now);
      if (last !== null && exceedsJumpLimit(pair, last.rate, quote.rate)) {
        // Rates are public market data, not secrets; the values help the operator judge.
        this.logger.warn(
          `fx sync: ${pair} ${quote.rate} is more than ${FX_MAX_JUMP_BPS} bps away from FxRate ${last.id} (${last.rate}); not written`,
        );
        skipped.push(pair);
        continue;
      }
      accepted.push(quote);
    }

    if (accepted.length === 0) {
      this.logger.warn('fx sync: no rate written in this run');
      return { written: [], skipped };
    }
    const written = await this.repository.writeFxRates(async (insert) => {
      const rows = new Map<SourcedFxPair, StoredFxRate>();
      for (const { pair, rate } of accepted) {
        rows.set(pair, await insert({ pair, rate, source: label }));
      }
      const pairs: FxPair[] = [...rows.keys()];
      const tonUsdt = rows.get('TON_USDT');
      const usdtUzs = rows.get('USDT_UZS');
      if (tonUsdt !== undefined && usdtUzs !== undefined) {
        await insert({
          pair: 'TON_UZS',
          // Used for COST conversion, so the 18-decimal cut rounds up (never undercharges).
          rate: multiplyRates(tonUsdt.rate, usdtUzs.rate, 'up'),
          // Shared helper: the API parses this exact format to judge the parents.
          source: derivedFxSource(tonUsdt.id, usdtUzs.id),
        });
        pairs.push('TON_UZS');
      }
      return pairs;
    });

    this.logger.log(`fx sync: wrote ${written.join(', ')} from ${this.source.name}`);
    return { written, skipped };
  }
}
