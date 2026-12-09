import { Logger } from '@nestjs/common';
import {
  LIVE_FX_SOURCES,
  describeErrorForLog,
  higherRate,
  multiplyRates,
  rateMovedMoreThan,
  type PriceAlertScope,
} from '@repo/shared';
import type { TonWitnessConfig } from '../../config/ton-witness-env';
import type { PriceAlerts } from '../price-alert.queue';
import type { FxQuote, FxSource } from './fx-source';
import type { PriceFetch } from './json-get';
import { binanceTonUsdt, cbuUsdUzs, tonapiTonUsd } from './public-rate-clients';

export interface LiveFxSourceOptions {
  readonly fetch: PriceFetch;
  readonly witness: TonWitnessConfig | undefined;
  /** FX_USDT_UZS_SPREAD_BPS: added to the Central Bank's USD rate. */
  readonly spreadBps: number;
  /** FX_SOURCE_MAX_DIVERGENCE_BPS: how far tonapi and Binance may differ. */
  readonly divergenceBps: number;
  readonly alerts: PriceAlerts;
  readonly clock?: () => Date;
}

/** `1 + bps / 10000` as a decimal string (0..9999 bps). */
export function spreadFactor(bps: number): string {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 9_999) throw new RangeError('spread bps');
  return `1.${String(bps).padStart(4, '0')}`;
}

/**
 * The production FX source (K1, D-35): TON_USDT from tonapi checked against Binance, USDT_UZS
 * from the Central Bank of Uzbekistan's USD rate plus the configured spread. Fails closed per
 * pair: a source that fails, or two TON sources that disagree by more than divergenceBps, give
 * no quote for that pair (the owner hears `priceSourceRefused` once an hour) and the last good
 * rate ages out after FX_MAX_AGE_MS. When both TON sources agree the HIGHER one is used: the rate
 * converts what we pay, so the safe side is the dearer TON. The CBU spread rounds up for the same
 * reason. The sync then runs the D-35 guards on these quotes (live-fx-sync.ts).
 */
export class LiveFxSource implements FxSource {
  readonly name = 'live';
  readonly simulated = false;
  readonly live = true;
  private readonly logger = new Logger(LiveFxSource.name);
  private readonly clock: () => Date;

  constructor(private readonly options: LiveFxSourceOptions) {
    this.clock = options.clock ?? (() => new Date());
  }

  async fetchRates(at?: Date): Promise<readonly FxQuote[]> {
    const now = at ?? this.clock();
    const [ton, usdt] = await Promise.all([this.tonUsdt(now), this.usdtUzs(now)]);
    return [...ton, ...usdt];
  }

  private async tonUsdt(now: Date): Promise<FxQuote[]> {
    const { fetch, witness, divergenceBps } = this.options;
    const [primary, secondary] = await Promise.allSettled([
      tonapiTonUsd({ fetch, witness }),
      binanceTonUsdt(fetch),
    ]);
    if (primary.status === 'rejected' || secondary.status === 'rejected') {
      for (const failed of [primary, secondary]) {
        if (failed.status === 'rejected') {
          this.logger.warn(`fx source: ${describeErrorForLog(failed.reason)}; TON_USDT not quoted`);
        }
      }
      await this.refuse('TONUSDT', 'SOURCE', now);
      return [];
    }
    // Measured from the LOWER of the two (CR2): then higher ≤ lower × (1 + d), so a cost raised by
    // d from the higher rate is never below the cost at the cheaper source.
    const rate = higherRate('TON_USDT', primary.value, secondary.value);
    const lower = rate === primary.value ? secondary.value : primary.value;
    if (rateMovedMoreThan('TON_USDT', lower, rate, divergenceBps)) {
      // Market data, not secrets: the two values help the owner judge.
      this.logger.warn(
        `fx source: tonapi ${primary.value} and binance ${secondary.value} differ by more than ${String(divergenceBps)} bps; TON_USDT not quoted`,
      );
      await this.refuse('TONUSDT', 'DIVERGENCE', now);
      return [];
    }
    return [{ pair: 'TON_USDT', rate, source: LIVE_FX_SOURCES.TON_USDT }];
  }

  private async usdtUzs(now: Date): Promise<FxQuote[]> {
    try {
      const official = await cbuUsdUzs(this.options.fetch, now);
      const rate = multiplyRates(official, spreadFactor(this.options.spreadBps), 'up');
      return [{ pair: 'USDT_UZS', rate, source: LIVE_FX_SOURCES.USDT_UZS }];
    } catch (error) {
      this.logger.warn(`fx source: ${describeErrorForLog(error)}; USDT_UZS not quoted`);
      await this.refuse('USDTUZS', 'SOURCE', now);
      return [];
    }
  }

  private refuse(scope: PriceAlertScope, cause: 'SOURCE' | 'DIVERGENCE', now: Date) {
    return this.options.alerts.refused(scope, cause, now);
  }
}
