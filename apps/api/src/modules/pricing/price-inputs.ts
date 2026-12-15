import type { CostSnapshot, FxRate } from '@repo/db';
import {
  COST_CURRENCIES,
  COST_MAX_AGE_MS,
  FX_MAX_AGE_MS,
  costMatchesSupplierSku,
  costSnapshotSimulated,
  costSnapshotTrusted,
  derivedFxParentIds,
  derivedFxProblem,
  fxRateSimulated,
  fxRateTrusted,
  type CostCurrency,
} from '@repo/shared';
import { isFresh, latestAcceptedAt } from './price-sources';
import type { PricingRepository } from './pricing.repository';

export type Checked<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

function costCurrencyOf(snapshot: CostSnapshot): CostCurrency | null {
  return COST_CURRENCIES.find((currency) => currency === snapshot.currency) ?? null;
}

export function scopeOf(snapshot: CostSnapshot): 'sku' | 'product' {
  return snapshot.skuId === null ? 'product' : 'sku';
}

/**
 * The stored inputs of a price (PriceBookService): the cost snapshot that prices a selection and
 * the FX rate of its currency, each checked fresh and (unless simulated prices are allowed)
 * not simulated. Read-only; every refusal comes back as a reason, never a guess.
 */
export class PriceInputs {
  constructor(
    private readonly repository: PricingRepository,
    private readonly allowSimulated: boolean,
  ) {}

  // Fixed-pack product (allowCustomQty=false, Premium): ONLY its pack-level row prices it. The
  // worker never writes a product-level row for such a product, so asking for one would scan the
  // whole history to find nothing, and a stray one must not stand in for a stale pack row. A
  // stale pack row is returned as is, so the refusal says "stale", not "missing".
  //
  // Custom-quantity product (Stars): a FRESH pack-level snapshot wins; otherwise the
  // product-level one is scaled. A stale pack-level row falls back exactly as displayPrices does
  // (it only loads rows inside the freshness window), so the catalog never shows a price the
  // quote then refuses. Falling back cannot sell at a loss: fulfillment re-checks the real cost
  // against maxCost.
  async snapshotFor(
    product: { readonly id: string; readonly allowCustomQty: boolean },
    skuId: string | null,
    now: Date,
  ): Promise<CostSnapshot | null> {
    const notAfter = latestAcceptedAt(now);
    if (!product.allowCustomQty) {
      return skuId === null
        ? null
        : this.repository.latestCostSnapshot(product.id, skuId, notAfter);
    }
    if (skuId !== null) {
      const own = await this.repository.latestCostSnapshot(product.id, skuId, notAfter);
      if (own !== null && isFresh(own.createdAt, now, COST_MAX_AGE_MS)) return own;
    }
    return this.repository.latestCostSnapshot(product.id, null, notAfter);
  }

  /** `supplierSku`: the code of the pack being priced, as it is now (D-108). */
  checkSnapshot(
    snapshot: CostSnapshot,
    supplierSku: string | null,
    now: Date,
  ): Checked<CostCurrency> {
    const currency = costCurrencyOf(snapshot);
    if (currency === null) return { ok: false, reason: 'cost snapshot has an unknown currency' };
    if (!isFresh(snapshot.createdAt, now, COST_MAX_AGE_MS)) {
      return { ok: false, reason: 'cost snapshot is stale' };
    }
    // No fallback to an older row: after a code change there is no price until the next price sync.
    if (!costMatchesSupplierSku(snapshot, supplierSku)) {
      return { ok: false, reason: 'cost snapshot is for another supplier code' };
    }
    if (!this.allowSimulated && costSnapshotSimulated(snapshot)) {
      return {
        ok: false,
        reason: 'simulated cost snapshot refused (simulated prices not allowed)',
      };
    }
    // SA L1 (K2): a Fragment cost must be a live row (shared costSnapshotTrusted).
    if (!this.allowSimulated && !costSnapshotTrusted(snapshot)) {
      return { ok: false, reason: 'cost snapshot from an untrusted source refused' };
    }
    return { ok: true, value: currency };
  }

  async usableFx(pair: string, now: Date): Promise<Checked<FxRate>> {
    const fx = await this.repository.latestFxRate(pair, latestAcceptedAt(now));
    if (fx === null) return { ok: false, reason: `no ${pair} rate` };
    if (!isFresh(fx.createdAt, now, FX_MAX_AGE_MS)) {
      return { ok: false, reason: `${pair} rate is stale` };
    }
    if (!this.allowSimulated) {
      const refusal = await this.refusal(fx, now);
      if (refusal !== null) return { ok: false, reason: refusal };
    }
    return { ok: true, value: fx };
  }

  /**
   * Why a rate may not price anything where simulated prices are not allowed, or null: it is, or
   * may have been built from, simulator data (shared `fxRateSimulated`, the rule of the worker's
   * fixed-price watch too); or it is a derived TON_UZS that does not recompute from its parents or
   * whose parents are stale (shared `derivedFxProblem`, D-35 (h)); or its class is not trusted
   * (shared `fxRateTrusted`: manual, live, or derived from those, SA L1).
   */
  private async refusal(fx: FxRate, now: Date): Promise<string | null> {
    const parentIds = derivedFxParentIds(fx);
    const parents = parentIds.length === 0 ? [] : await this.repository.fxRatesByIds(parentIds);
    if (fxRateSimulated(fx, parents)) {
      return `simulated ${fx.pair} rate refused (simulated prices not allowed)`;
    }
    // SA L1 (K1): only the owner's, the live and their derived rows are trusted.
    if (!fxRateTrusted(fx, parents)) return `${fx.pair} rate refused: untrusted source`;
    const problem = derivedFxProblem(fx, parents, now);
    return problem === null ? null : `${fx.pair} rate refused: ${problem}`;
  }
}
