import { Inject, Injectable, Logger } from '@nestjs/common';
import { freshCostSnapshotWindow, type CostSnapshot, type FxRate } from '@repo/db';
import {
  COST_FX_PAIR,
  MoneyError,
  costForQuantity,
  fixedPriceReserveTiyin,
  maxCostFor,
  quoteCostWithinTonLimit,
  resolveSkuPrice,
  unitDisplayPrice,
  type CostCurrency,
} from '@repo/shared';
import { AppError } from '../../common/exceptions/app-error';
import { APP_CONFIG, type AppConfig } from '../../config/config.module';
import type {
  DisplayProduct,
  PriceEvaluation,
  PriceRequest,
  PriceResult,
  PricingSku,
  ProductDisplayPrices,
} from './price-book.types';
import { PriceInputs, scopeOf } from './price-inputs';
import { PricingRepository, costSnapshotKey } from './pricing.repository';

// The single place that turns stored FX rates and supplier costs into a customer price. It is
// read-only (the worker writes the inputs) and fails closed: anything missing, stale or
// simulated (unless PRICING_ALLOW_SIMULATED in a non-production env) is PRICE_UNAVAILABLE,
// never a guess. The price itself is `resolveSkuPrice` (money-pricing.ts): the owner's fixed
// price when the pack has one (D-87), else the cost formula. A fixed price below its floor (cost +
// worst-case rewards + network fee + minimum margin, SA M-1) is never sold: the quote refuses it
// and the catalog shows no price, recomputed on every read (nothing is written). The same holds
// for a pack whose TON cost is above CHECKOUT_MAX_TON_NANO (K7): the worker would HOLD it.
@Injectable()
export class PriceBookService {
  private readonly logger = new Logger(PriceBookService.name);
  private readonly inputs: PriceInputs;
  private readonly toleranceBps: number;
  private readonly checkoutMaxTonNano: bigint;

  constructor(
    private readonly repository: PricingRepository,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    // Belt and braces: loadEnv already refuses the flag in production, but a config object built
    // another way must not be able to switch simulated prices on there either.
    const allowSimulated = config.PRICING_ALLOW_SIMULATED && config.NODE_ENV !== 'production';
    this.inputs = new PriceInputs(repository, allowSimulated);
    this.toleranceBps = config.PRICE_TOLERANCE_BPS;
    this.checkoutMaxTonNano = config.CHECKOUT_MAX_TON_NANO;
  }

  /** The price and the cost ceiling of one order, or `PRICE_UNAVAILABLE`. */
  async price(request: PriceRequest): Promise<PriceResult> {
    const { input, resolved, fx, costSnapshotId } = await this.evaluateUnchecked(request);
    if (resolved.belowFloor) {
      throw this.unavailable(
        request,
        'fixed price is below its floor (cost + rewards + network fee + minimum margin)',
      );
    }
    if (!this.withinCheckoutTonLimit(input)) {
      throw this.unavailable(request, 'TON cost is above CHECKOUT_MAX_TON_NANO');
    }
    try {
      const maxCostMinor = maxCostFor({
        costMinor: input.costMinor,
        costCurrency: input.costCurrency,
        rate: fx.rate,
        priceTiyin: resolved.priceTiyin,
        discountTiyin: request.discountTiyin ?? 0n,
        minMarginTiyin: input.minMarginTiyin,
        toleranceBps: this.toleranceBps,
        // SA L-4: a fixed price keeps its rewards and TON fee covered up to the ceiling too.
        reserveTiyin:
          resolved.source === 'FIXED'
            ? fixedPriceReserveTiyin(resolved.priceTiyin, input.costCurrency, fx.rate)
            : 0n,
      });
      return {
        costCurrency: input.costCurrency,
        costMinor: input.costMinor,
        costSnapshotId,
        fxRateId: fx.id,
        priceTiyin: resolved.priceTiyin,
        maxCostMinor,
      };
    } catch (error) {
      // A price that cannot cover its own cost must never become a quote.
      if (error instanceof MoneyError) throw this.unavailable(request, error.message);
      throw error;
    }
  }

  /**
   * K7: false when the cost is a TON payout above CHECKOUT_MAX_TON_NANO. The quote refuses such a
   * selection and the catalog shows it without a price; the admin preview shows its numbers with
   * `available: false`, like a fixed price below its floor.
   */
  withinCheckoutTonLimit(cost: {
    readonly costCurrency: string;
    readonly costMinor: bigint;
  }): boolean {
    return quoteCostWithinTonLimit(cost, this.checkoutMaxTonNano);
  }

  /**
   * The stored inputs and the resolved price of one selection, WITHOUT the loss refusal and the
   * checkout TON limit (the admin preview shows such a selection as `available: false`). Missing,
   * stale or inconsistent inputs are still PRICE_UNAVAILABLE.
   */
  async evaluateUnchecked(request: PriceRequest): Promise<PriceEvaluation> {
    const { product, pricingSku, sku, quantity, now } = request;
    const snapshot = await this.inputs.snapshotFor(product, sku?.id ?? null, now);
    if (snapshot === null) throw this.unavailable(request, 'no cost snapshot');
    const checkedSnapshot = this.inputs.checkSnapshot(snapshot, pricingSku.supplierSku, now);
    if (!checkedSnapshot.ok) throw this.unavailable(request, checkedSnapshot.reason);
    const currency = checkedSnapshot.value;
    const fx = await this.inputs.usableFx(COST_FX_PAIR[currency], now);
    if (!fx.ok) throw this.unavailable(request, fx.reason);

    try {
      // Inconsistent data (a pack snapshot for another quantity, a malformed fixed price) must
      // never become a price.
      const input = this.priceInput(snapshot, currency, fx.value, pricingSku, quantity);
      return { costSnapshotId: snapshot.id, fx: fx.value, input, resolved: resolveSkuPrice(input) };
    } catch (error) {
      if (error instanceof MoneyError) throw this.unavailable(request, error.message);
      throw error;
    }
  }

  /**
   * Display prices for the catalog, in as few queries as possible. A pack without a fresh,
   * allowed cost or FX rate, or whose fixed price is below its floor, is simply absent (the
   * client shows no price), never an error: the same answer the quote gives.
   */
  async displayPrices(
    products: readonly DisplayProduct[],
    now: Date,
  ): Promise<ReadonlyMap<string, ProductDisplayPrices>> {
    const result = new Map<string, ProductDisplayPrices>();
    if (products.length === 0) return result;
    // The fresh window (@repo/db): the same rows the worker's recipient check selects from.
    const { since, until } = freshCostSnapshotWindow(now);
    const snapshots = await this.repository.latestCostSnapshotsBetween(
      products.map((product) => product.id),
      since,
      until,
    );
    const fxByCurrency = new Map<CostCurrency, FxRate | null>();
    const fxFor = async (currency: CostCurrency): Promise<FxRate | null> => {
      if (!fxByCurrency.has(currency)) {
        const checked = await this.inputs.usableFx(COST_FX_PAIR[currency], now);
        fxByCurrency.set(currency, checked.ok ? checked.value : null);
      }
      return fxByCurrency.get(currency) ?? null;
    };

    for (const product of products) {
      const prices = new Map<string, bigint>();
      for (const sku of product.skus) {
        // Same rule as snapshotFor: a fixed-pack product never takes a product-level row.
        const snapshot =
          snapshots.get(costSnapshotKey(product.id, sku.id)) ??
          (product.allowCustomQty ? snapshots.get(costSnapshotKey(product.id, null)) : undefined);
        if (snapshot === undefined) continue;
        const checked = this.inputs.checkSnapshot(snapshot, sku.supplierSku, now);
        if (!checked.ok) continue;
        const fx = await fxFor(checked.value);
        if (fx === null) continue;
        const priced = this.displayPrice(snapshot, checked.value, fx, sku);
        if (priced !== null) prices.set(sku.id, priced);
      }
      result.set(product.id, this.summarise(product.skus, prices));
    }
    return result;
  }

  private priceInput(
    snapshot: CostSnapshot,
    currency: CostCurrency,
    fx: FxRate,
    pricingSku: PricingSku,
    quantity: number,
  ): PriceEvaluation['input'] {
    const costMinor = costForQuantity({
      snapshotCostMinor: snapshot.costMinor,
      basisQuantity: snapshot.basisQuantity,
      quantity,
      scope: scopeOf(snapshot),
    });
    return {
      costMinor,
      costCurrency: currency,
      rate: fx.rate,
      markupBps: pricingSku.markupBps,
      minMarginTiyin: pricingSku.minMarginTiyin,
      fixedPriceTiyin: pricingSku.fixedPriceTiyin,
      packQuantity: pricingSku.quantity,
      quantity,
    };
  }

  private displayPrice(
    snapshot: CostSnapshot,
    currency: CostCurrency,
    fx: FxRate,
    sku: PricingSku,
  ): bigint | null {
    try {
      const input = this.priceInput(snapshot, currency, fx, sku, sku.quantity);
      const resolved = resolveSkuPrice(input);
      if (resolved.belowFloor) return null;
      // The quote refuses it too (K7): the catalog never shows a price it cannot sell.
      return this.withinCheckoutTonLimit(input) ? resolved.priceTiyin : null;
    } catch (error) {
      if (error instanceof MoneyError) return null;
      throw error;
    }
  }

  // "From" price: the cheapest pack that has a price (fixed prices included). The unit hint is
  // the smallest pack's price (fixed or formula) per unit; none when that pack has no price.
  private summarise(
    skus: readonly PricingSku[],
    prices: ReadonlyMap<string, bigint>,
  ): ProductDisplayPrices {
    let cheapest: bigint | null = null;
    for (const price of prices.values()) {
      if (cheapest === null || price < cheapest) cheapest = price;
    }
    let smallest: PricingSku | null = null;
    for (const sku of skus) {
      if (smallest === null || sku.quantity < smallest.quantity) smallest = sku;
    }
    const smallestPrice = smallest === null ? undefined : prices.get(smallest.id);
    return {
      fromPriceTiyin: cheapest,
      unitPriceTiyin:
        smallest === null || smallestPrice === undefined
          ? null
          : unitDisplayPrice(smallestPrice, smallest.quantity),
      skuPriceTiyin: prices,
    };
  }

  private unavailable(request: PriceRequest, reason: string): AppError {
    this.logger.warn(`price unavailable for product ${request.product.id}: ${reason}`);
    return new AppError('PRICE_UNAVAILABLE');
  }
}
