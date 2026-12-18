import { Logger } from '@nestjs/common';
import {
  FX_MAX_AGE_MS,
  PRICE_SYNC_EVERY_MS,
  amountMovesMoreThan,
  applyMarkup,
  convertPairForCost,
  costMaxJumpBps,
  fragmentProductKind,
  isPremiumMonths,
  liveFragmentCostSource,
  type PremiumMonths,
} from '@repo/shared';
import {
  FRAGMENT_ADAPTER,
  type CostLine,
  type CostProduct,
  type CostSource,
} from '../../pricing-sync/cost-sources/cost-source';
import type { LiveCostReads } from '../../pricing-sync/live-price.repository';
import type { PriceAlerts } from '../../pricing-sync/price-alert.queue';
import { latestAnchorCreatedAt } from '../../pricing-sync/pricing-sync.repository';
import type { TonJumpLimitReader } from '../../pricing-sync/ton-jump-limit';

/** The configured Fragment USD prices (micro-USD), checked at boot (pricing-env.ts). */
export interface FragmentUsdPrices {
  readonly starMicroUsd: bigint;
  readonly premiumMicroUsd: Readonly<Record<PremiumMonths, bigint>>;
}

/**
 * Absolute bounds of one cost row, in nanoTON per basis (D-35 (f)): one Star, one Premium term.
 * Wide: they stop a wrong rate or price reaching a snapshot, not a market move.
 */
export const FRAGMENT_COST_BOUNDS_NANO = Object.freeze({
  star: { min: 100_000n, max: 50_000_000n },
  3: { min: 300_000_000n, max: 60_000_000_000n },
  6: { min: 500_000_000n, max: 100_000_000_000n },
  12: { min: 1_000_000_000n, max: 200_000_000_000n },
} as const);

/** The previous same-class snapshot is looked for in this window (D-35 (f)). */
export const FRAGMENT_COST_WINDOW_MS = 24 * 3_600_000;

/**
 * How long after the owner's confirmation a snapshot may still have been computed from the rate it
 * replaced: a cost run reads TON_USDT per product and writes all its rows at the end. A run's waits
 * are bounded: one BuyPin list per game (11 × 8 s) and a health answer per product (2 s), about two
 * minutes for today's catalog; a run longer than the 5-minute tick would hold up the queue, which
 * runs one job at a time. Snapshots inside it are no reference (review L-2).
 */
export const FRAGMENT_COST_CONFIRM_MARGIN_MS = PRICE_SYNC_EVERY_MS;

interface Priced {
  readonly line: CostLine;
  readonly bounds: { readonly min: bigint; readonly max: bigint };
}

/**
 * The live Fragment cost (K2, owner variant B): Fragment's USD price of one Star / one Premium term
 * (worker config), raised by FX_SOURCE_MAX_DIVERGENCE_BPS (CR2), over the freshest TON_USDT that is
 * live or the owner's `fx:set` (CR3), in nanoTON, rounded UP (a cost: never short).
 * Products are recognised by slug only (D-68 (9)): `telegram-stars` gets one product-level row per
 * Star, `telegram-premium` one row per active 3 / 6 / 12-month pack; any other slug gets nothing.
 *
 * D-35 (f) guards, each refusal logged and raised as `priceSourceRefused` COST: a row outside its
 * product's absolute bounds (BOUNDS), or more than `costMaxJumpBps` of TON's jump limit from the
 * previous snapshot of the same product, pack and label within 24 h (JUMP), is not written; with
 * no fresh live or owner TON_USDT nothing is (NOFX). The configured price is part of the label,
 * so the owner's own price change starts a new class instead of tripping JUMP. So does the
 * owner's own TON_USDT rate: it confirms the move, and a snapshot from before it was computed
 * from the rate it replaced (2026-12-17). Fulfillment still re-checks the real Fragment amount
 * against the quote's maxCost (HELD PRICE_ABOVE_MAX), unchanged.
 */
export class FragmentCostSource implements CostSource {
  readonly adapter = FRAGMENT_ADAPTER;
  /** Not a `live:` name (storedSourceLabel refuses one): every row carries its own live label. */
  readonly name = 'fragment-usd';
  readonly simulated = false;
  readonly live = true;
  private readonly logger = new Logger(FragmentCostSource.name);

  constructor(
    private readonly prices: FragmentUsdPrices,
    private readonly reads: LiveCostReads,
    private readonly alerts: PriceAlerts,
    /** FX_SOURCE_MAX_DIVERGENCE_BPS: the margin that covers the cheaper of the two TON sources. */
    private readonly divergenceBps: number,
    /** The jump limit of the live TON rate (the owner's setting); the cost limit follows it. */
    private readonly tonLimit: TonJumpLimitReader,
  ) {}

  async costs(product: CostProduct): Promise<readonly CostLine[]> {
    const kind = fragmentProductKind(product.slug);
    if (kind === null) return [];
    const now = await this.reads.dbNow();
    const until = latestAnchorCreatedAt(now);
    const fx = await this.reads.latestCostTonUsdt(new Date(now.getTime() - FX_MAX_AGE_MS), until);
    if (fx === null) {
      this.logger.warn(`cost sync: no fresh live or owner TON_USDT; ${product.slug} not priced`);
      await this.alerts.refused('COST', 'NOFX', now);
      return [];
    }
    const priced = kind === 'STARS' ? this.stars(product, fx.rate) : this.premium(product, fx.rate);
    const since = await this.comparedSince(now, until);
    const maxJumpBps = costMaxJumpBps(await this.tonLimit.current());
    const lines: CostLine[] = [];
    for (const { line, bounds } of priced) {
      const cause = await this.problem(product, line, bounds, { since, until, maxJumpBps });
      if (cause === null) {
        lines.push(line);
        continue;
      }
      const what = `${product.slug} ${String(line.basisQuantity)}`;
      this.logger.warn(
        `cost sync: ${what} at ${line.costMinor.toString()} nanoTON refused (${cause})`,
      );
      await this.alerts.refused('COST', cause, now);
    }
    return lines;
  }

  private stars(product: CostProduct, rate: string): Priced[] {
    if (!product.allowCustomQty) return [];
    const usd = this.prices.starMicroUsd;
    return [{ line: this.line(null, 1, usd, rate), bounds: FRAGMENT_COST_BOUNDS_NANO.star }];
  }

  private premium(product: CostProduct, rate: string): Priced[] {
    if (product.allowCustomQty) return [];
    return product.skus.flatMap((sku): Priced[] => {
      if (!isPremiumMonths(sku.quantity)) return [];
      const usd = this.prices.premiumMicroUsd[sku.quantity];
      return [
        {
          line: this.line(sku.id, sku.quantity, usd, rate),
          bounds: FRAGMENT_COST_BOUNDS_NANO[sku.quantity],
        },
      ];
    });
  }

  private line(skuId: string | null, basis: number, microUsd: bigint, rate: string): CostLine {
    // micro-USD read as micro-USDT (USDT ≈ USD, the same assumption as USDT_UZS from the CBU USD).
    // CR2: the stored TON_USDT is the HIGHER of tonapi and Binance, so TON in USD may really be up
    // to FX_SOURCE_MAX_DIVERGENCE_BPS cheaper; a cost from the higher rate alone could be short.
    // The USD price is raised by that margin first (rounded up), then converted (rounded up):
    // nanoTON = ceil(ceil(microUSD × (10000 + d) / 10000) / TON_USDT), never below the cost at the
    // cheaper source (fragment-cost.source.spec.ts proves it).
    const costMinor = convertPairForCost({
      amount: applyMarkup(microUsd, this.divergenceBps, 'up'),
      pair: 'TON_USDT',
      from: 'USDT',
      rate,
    });
    return {
      skuId,
      basisQuantity: basis,
      currency: 'TON',
      costMinor,
      source: liveFragmentCostSource(microUsd),
    };
  }

  /**
   * From when a snapshot may be compared with: 24 h back, or the owner's newest TON_USDT rate when
   * that is later, plus FRAGMENT_COST_CONFIRM_MARGIN_MS. Skipping a right snapshot of that margin
   * is safe: the cost is the owner's configured USD price over a TON_USDT that has passed its own
   * guard against the owner's rate, the absolute bounds still hold for every row, and fulfillment
   * re-checks the real amount; the first snapshot after the margin is the reference again.
   */
  private async comparedSince(now: Date, until: Date): Promise<Date> {
    const since = new Date(now.getTime() - FRAGMENT_COST_WINDOW_MS);
    const owner = await this.reads.latestManual('TON_USDT', since, until);
    return owner === null
      ? since
      : new Date(owner.createdAt.getTime() + FRAGMENT_COST_CONFIRM_MARGIN_MS);
  }

  private async problem(
    product: CostProduct,
    line: CostLine,
    bounds: Priced['bounds'],
    compare: { readonly since: Date; readonly until: Date; readonly maxJumpBps: number },
  ): Promise<'BOUNDS' | 'JUMP' | null> {
    if (line.costMinor < bounds.min || line.costMinor > bounds.max) return 'BOUNDS';
    const previous = await this.reads.previousCost(
      product.productId,
      line.skuId,
      line.source ?? '',
      compare.since,
      compare.until,
    );
    if (previous === null) return null;
    // The cost is the USD price over TON_USDT: a legal 20% TON_USDT drop is +25% here, so the
    // limit is the one derived from the live TON_USDT limit (2501 bps), not the same (CR item 3).
    return amountMovesMoreThan(previous.costMinor, line.costMinor, compare.maxJumpBps)
      ? 'JUMP'
      : null;
  }
}
