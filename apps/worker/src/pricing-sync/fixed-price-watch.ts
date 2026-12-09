import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  COST_CURRENCIES,
  COST_FX_PAIR,
  NOTIFY_JOB_NAME,
  QUEUES,
  derivedFxParentIds,
  derivedFxProblem,
  describeErrorForLog,
  fixedPriceAlertRef,
  fxRateSimulated,
  notifyJobId,
  notifyJobSchema,
  type CostCurrency,
} from '@repo/shared';
import type { NoticeQueue } from '../ton/ton-notifier';
import { FIXED_PRICE_STATE, type FixedPriceState } from './fixed-price-state';
import { fixedPriceVerdict } from './fixed-price-verdict';
import {
  FixedPriceWatchRepository,
  type FixedPriceFx,
  type FixedPriceReads,
} from './fixed-price-watch.repository';

export interface FixedPriceWatchResult {
  /** Fixed-price packs looked at. */
  readonly checked: number;
  readonly below: number;
  /** Packs whose recovery was told this run. */
  readonly restored: number;
  /** Packs with no fresh cost or FX rate (the api has no price for them either). */
  readonly unknown: number;
}

const NOTHING: FixedPriceWatchResult = { checked: 0, below: 0, restored: 0, unknown: 0 };

type FixedPriceAlert = 'fixedPriceBelowFloor' | 'fixedPriceRestored';

/**
 * D-87 (5): after each cost sync, every active fixed-price pack is priced the api's way
 * (`fixedPriceVerdict`). Below its floor: the pack is marked (fixed-price-state.ts) and the owner
 * hears `fixedPriceBelowFloor`; marked but covering its floor again: `fixedPriceRestored`, then
 * the mark goes. Unknown (no fresh inputs): nothing happens.
 *
 * Dedupe: the refId is `<skuId>_<UTC day>` and the notify job id is built from it, so BullMQ
 * keeps one job per kind, pack and day (NOTIFY_DEDUPE_SEC keeps completed ones): a pack still below
 * on the next day is named again once, a second recovery on the same day is dropped. The job
 * carries ids only; the api reads the names and the numbers when it renders.
 *
 * Idempotent and retry-safe: the below mark is set before the alert is queued (a failed queue is
 * queued again by the next run while the pack stays below), and the mark is cleared only after the
 * recovery was queued (a failed queue is retried by the next run). Never throws: the cost rows of
 * the run are already written, so a failed watch is logged and the next run (PRICE_SYNC_EVERY_MS)
 * tries again.
 */
@Injectable()
export class FixedPriceWatch {
  private readonly logger = new Logger(FixedPriceWatch.name);

  constructor(
    @Inject(FixedPriceWatchRepository) private readonly reads: FixedPriceReads,
    @Inject(FIXED_PRICE_STATE) private readonly state: FixedPriceState,
    @InjectQueue(QUEUES.NOTIFY_FULFILLMENT) private readonly queue: NoticeQueue,
  ) {}

  async run(now: Date): Promise<FixedPriceWatchResult> {
    try {
      return await this.check(now);
    } catch (error) {
      this.logger.error(`fixed-price watch failed: ${describeErrorForLog(error)}`);
      return NOTHING;
    }
  }

  private async check(now: Date): Promise<FixedPriceWatchResult> {
    const skus = await this.reads.fixedPriceSkus();
    if (skus.length === 0) return NOTHING;
    const productIds = [...new Set(skus.map((sku) => sku.productId))];
    const snapshots = await this.reads.freshSnapshots(productIds, now);
    const fx = new Map<CostCurrency, FixedPriceFx | null>();
    for (const currency of COST_CURRENCIES) fx.set(currency, await this.usableFx(currency, now));

    let below = 0;
    let restored = 0;
    let unknown = 0;
    for (const sku of skus) {
      const verdict = fixedPriceVerdict(sku, snapshots, fx);
      if (verdict === 'unknown') {
        unknown += 1;
      } else if (verdict === 'below') {
        below += 1;
        await this.state.markBelow(sku.id);
        await this.queueAlert('fixedPriceBelowFloor', sku.id, now);
      } else if (await this.state.wasBelow(sku.id)) {
        if (await this.queueAlert('fixedPriceRestored', sku.id, now)) {
          await this.state.clear(sku.id);
          restored += 1;
        }
      }
    }
    if (below > 0 || unknown > 0) {
      this.logger.log(
        `fixed-price watch: ${String(below)} pack(s) below the floor, ${String(unknown)} without fresh inputs (of ${String(skus.length)})`,
      );
    }
    return { checked: skus.length, below, restored, unknown };
  }

  /**
   * The fresh FX rate of a cost currency, or null when there is none or it is (or may be built
   * from) simulator data: shared `fxRateSimulated`, the rule of the api's price book (CR M2).
   */
  private async usableFx(currency: CostCurrency, now: Date): Promise<FixedPriceFx | null> {
    const fx = await this.reads.freshFxRate(COST_FX_PAIR[currency], now);
    if (fx === null) return null;
    const parentIds = derivedFxParentIds(fx);
    const parents = parentIds.length === 0 ? [] : await this.reads.fxRatesByIds(parentIds);
    // D-35 (h): a derived TON_UZS must also recompute from fresh parents (the api's rule too).
    if (fxRateSimulated(fx, parents) || derivedFxProblem(fx, parents, now) !== null) return null;
    return fx;
  }

  /** Validated and queued under its stable job id; true when queued (or already there). */
  private async queueAlert(alert: FixedPriceAlert, skuId: string, now: Date): Promise<boolean> {
    const parsed = notifyJobSchema.safeParse({
      kind: 'OWNER_ALERT',
      alert,
      refId: fixedPriceAlertRef(skuId, now.getTime()),
    });
    if (!parsed.success) {
      this.logger.error(`${alert} for pack ${skuId} has an invalid id: not queued`);
      return false;
    }
    try {
      await this.queue.add(NOTIFY_JOB_NAME, parsed.data, { jobId: notifyJobId(parsed.data) });
      return true;
    } catch (error) {
      this.logger.error(`${alert} for pack ${skuId} not queued: ${describeErrorForLog(error)}`);
      return false;
    }
  }
}
