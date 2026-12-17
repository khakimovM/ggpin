import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  LIVE_FX_SOURCES,
  MAX_CLOCK_SKEW_MS,
  derivedFxSource,
  multiplyRates,
  type FxPair,
  type PriceAlertScope,
} from '@repo/shared';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.module';
import { liveFxBounds } from '../config/pricing-env';
import { validFxQuotes } from './fx-quotes';
import {
  SOURCED_FX_PAIRS,
  type FxQuote,
  type FxSource,
  type SourcedFxPair,
} from './fx-sources/fx-source';
import type { FxSyncResult } from './fx-sync.service';
import { judgeLiveRate, type LiveFxVerdict } from './live-fx-guard';
import { LivePriceRepository, type FxReferences, type LiveFxReads } from './live-price.repository';
import { PRICE_ALERTS, type PriceAlerts } from './price-alert.queue';
import {
  PricingSyncRepository,
  latestAnchorCreatedAt,
  type FxRateStore,
  type StoredFxRate,
} from './pricing-sync.repository';

/** The reference window of the cumulative rule (D-35 (b)). */
export const LIVE_FX_WINDOW_MS = 24 * 3_600_000;
/** The worker's clock may differ from the database's by at most this (D-35 (g)). */
export const LIVE_CLOCK_MAX_DRIFT_MS = MAX_CLOCK_SKEW_MS / 2;

const SCOPE: Readonly<Record<FxPair, PriceAlertScope>> = {
  TON_USDT: 'TONUSDT',
  USDT_UZS: 'USDTUZS',
  TON_UZS: 'TONUZS',
};

const NOTHING: FxSyncResult = { written: [], skipped: [...SOURCED_FX_PAIRS] };

/**
 * The FX sync of a LIVE source (K1, D-35 (a)-(h); docs/06 "Jonli narx manbalari"):
 * 1. (g) the database clock is the clock: the worker's own must be within LIVE_CLOCK_MAX_DRIFT_MS
 *    of it, else nothing is written (SKEW); the rows themselves are stamped by the database
 *    (migration k1_live_price_db_clock);
 * 2. (h) each quote must carry its pair's LIVE_FX_SOURCES label;
 * 3. (a)-(e) each rate is judged by judgeLiveRate against its configured bounds and its same-class
 *    references of the last 24 h (or the owner's newer `fx:set` rate);
 * 4. (d) TON_UZS is derived only from two parents written in this run and judged against the
 *    previous live-derived rows the same way (or the owner's newer derived rate).
 * Every refusal is logged and raises `priceSourceRefused` (one per scope, cause and hour).
 */
@Injectable()
export class LiveFxSync {
  private readonly logger = new Logger(LiveFxSync.name);

  constructor(
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @Inject(LivePriceRepository) private readonly reads: LiveFxReads,
    @Inject(PricingSyncRepository) private readonly store: Pick<FxRateStore, 'writeFxRates'>,
    @Inject(PRICE_ALERTS) private readonly alerts: PriceAlerts,
  ) {}

  async run(source: FxSource, workerNow: Date): Promise<FxSyncResult> {
    const now = await this.reads.dbNow();
    if (Math.abs(workerNow.getTime() - now.getTime()) > LIVE_CLOCK_MAX_DRIFT_MS) {
      this.logger.error(
        `fx sync: the worker clock is ${String(workerNow.getTime() - now.getTime())} ms off the database clock; nothing written`,
      );
      await this.alerts.refused('CLOCK', 'SKEW', now);
      return NOTHING;
    }
    // Minor 7: the source's calendar day (CBU) and its alert hours follow the database clock.
    const quotes = validFxQuotes(await source.fetchRates(now), source.name, this.logger);
    const accepted = new Map<SourcedFxPair, FxQuote>();
    const skipped: SourcedFxPair[] = [];
    for (const pair of SOURCED_FX_PAIRS) {
      const quote = quotes.get(pair);
      const verdict = quote === undefined ? null : await this.judgeSourced(pair, quote, now);
      if (quote === undefined || verdict === null || !verdict.ok) {
        skipped.push(pair);
        if (verdict !== null && !verdict.ok)
          await this.refuse(pair, verdict, quote?.rate ?? '', now);
        continue;
      }
      accepted.set(pair, quote);
    }
    if (accepted.size === 0) return { written: [], skipped };

    const tonUsdt = accepted.get('TON_USDT');
    const usdtUzs = accepted.get('USDT_UZS');
    const derivedRate =
      tonUsdt === undefined || usdtUzs === undefined
        ? null
        : await this.judgedDerived(multiplyRates(tonUsdt.rate, usdtUzs.rate, 'up'), now);

    const written = await this.store.writeFxRates(async (insert) => {
      const rows = new Map<SourcedFxPair, StoredFxRate>();
      for (const [pair, quote] of accepted) {
        rows.set(pair, await insert({ pair, rate: quote.rate, source: LIVE_FX_SOURCES[pair] }));
      }
      const pairs: FxPair[] = [...rows.keys()];
      const ton = rows.get('TON_USDT');
      const usdt = rows.get('USDT_UZS');
      if (derivedRate !== null && ton !== undefined && usdt !== undefined) {
        await insert({
          pair: 'TON_UZS',
          rate: derivedRate,
          source: derivedFxSource(ton.id, usdt.id),
        });
        pairs.push('TON_UZS');
      }
      return pairs;
    });
    this.logger.log(`fx sync: wrote ${written.join(', ')} from the live sources`);
    return { written, skipped };
  }

  /** null: the quote is not a live quote of this pair (logged, not alerted: a code error). */
  private async judgeSourced(
    pair: SourcedFxPair,
    quote: FxQuote,
    now: Date,
  ): Promise<LiveFxVerdict | null> {
    if (quote.source !== LIVE_FX_SOURCES[pair]) {
      this.logger.error(`fx sync: ${pair} quote without its live label; not written`);
      return null;
    }
    const bounds = liveFxBounds(this.config, pair);
    if (bounds === null) {
      // Boot refuses a live worker without bounds (pricing-env.ts); a config built another way
      // must not write unbounded rates either.
      return { ok: false, cause: 'BOUNDS' };
    }
    const references = await this.references(pair, LIVE_FX_SOURCES[pair], now);
    return judgeLiveRate({
      pair,
      rate: quote.rate,
      bounds,
      references,
      firstAllowed: false,
      downsideBps: pair === 'USDT_UZS' ? this.config.FX_DOWNSIDE_MAX_BPS : null,
    });
  }

  private async references(pair: SourcedFxPair, label: string, now: Date): Promise<FxReferences> {
    const until = latestAnchorCreatedAt(now);
    const since = new Date(now.getTime() - LIVE_FX_WINDOW_MS);
    const manual = await this.reads.latestManual(pair, since, until);
    const from = manual !== null && manual.createdAt > since ? manual.createdAt : since;
    return { extremes: await this.reads.extremes(pair, label, from, until), manual };
  }

  /** The derived rate, or null when its guard refuses it (the parents are still written). */
  private async judgedDerived(rate: string, now: Date): Promise<string | null> {
    const until = latestAnchorCreatedAt(now);
    const since = new Date(now.getTime() - LIVE_FX_WINDOW_MS);
    const [manual = null] = await this.reads.derived('owner', since, until, true);
    const from = manual !== null && manual.createdAt > since ? manual.createdAt : since;
    const extremes = await this.reads.derived('live', from, until);
    const verdict = judgeLiveRate({
      pair: 'TON_UZS',
      rate,
      bounds: null,
      references: { extremes, manual },
      firstAllowed: true,
      // Decision 1a: TON's moves are guarded by two sources and the divergence; the derived rate
      // keeps its own JUMP rule and its parents' bounds, no DOWNSIDE.
      downsideBps: null,
    });
    if (verdict.ok) return rate;
    await this.refuse('TON_UZS', verdict, rate, now);
    return null;
  }

  private async refuse(
    pair: FxPair,
    verdict: LiveFxVerdict,
    rate: string,
    now: Date,
  ): Promise<void> {
    if (verdict.ok) return;
    // Market data, not secrets: the rate helps the owner judge.
    this.logger.warn(`fx sync: ${pair} ${rate} refused (${verdict.cause}); not written`);
    await this.alerts.refused(SCOPE[pair], verdict.cause, now);
  }
}
