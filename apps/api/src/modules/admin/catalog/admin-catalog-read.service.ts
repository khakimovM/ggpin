import { Inject, Injectable } from '@nestjs/common';
import {
  isValidFixedPriceTiyin,
  skuPricePreview,
  type AdminCategoryListResponse,
  type AdminPricePreviewQuery,
  type AdminPricePreviewResponse,
  type AdminProductDetailResponse,
  type AdminProductListResponse,
} from '@repo/shared';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import { PriceBookService } from '../../pricing/price-book.service';
import type { PricingSku } from '../../pricing/price-book.types';
import { customQtyRange, pickPricingSku } from '../../pricing/pricing-sku';
import { AdapterHealthReader } from './adapter-health.reader';
import { toAdminCategory, toAdminProductDetail, toAdminProductRow } from './admin-catalog.mapper';
import {
  AdminCatalogReadRepository,
  type AdminProductDetailSource,
} from './admin-catalog-read.repository';

interface Selection {
  readonly pricingSku: PricingSku;
  readonly sku: { readonly id: string } | null;
  readonly quantity: number;
}

const toPricingSku = (sku: AdminProductDetailSource['skus'][number]): PricingSku => ({
  id: sku.id,
  quantity: sku.quantity,
  markupBps: sku.markupBps,
  minMarginTiyin: sku.minMarginTiyin,
  fixedPriceTiyin: sku.fixedPriceTiyin,
  supplierSku: sku.supplierSku,
});

/**
 * An admin route refuses a domain value as `400 VALIDATION_ERROR` + `fields[{ path, code }]`
 * (docs/04 «Xatolar (admin)»), not the store's `422 QTY_OUT_OF_RANGE` (CR m3).
 */
export function qtyOutOfRange(): AppError {
  return new AppError('VALIDATION_ERROR', {
    fields: [{ path: 'quantity', code: 'QTY_OUT_OF_RANGE' }],
  });
}

/** The catalog for OWNER and OPERATOR (docs/04 «Katalog»), and the price a quote would lock now. */
@Injectable()
export class AdminCatalogReadService {
  constructor(
    private readonly repo: AdminCatalogReadRepository,
    private readonly priceBook: PriceBookService,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly adapterHealth: AdapterHealthReader,
  ) {}

  async categories(): Promise<AdminCategoryListResponse> {
    return (await this.repo.categories()).map(toAdminCategory);
  }

  async products(): Promise<AdminProductListResponse> {
    return (await this.repo.products()).map(toAdminProductRow);
  }

  async product(id: string): Promise<AdminProductDetailResponse> {
    // The routes' health as the worker last published it; UNKNOWN when it cannot be read.
    const [product, health] = await Promise.all([this.mustFind(id), this.adapterHealth.snapshot()]);
    return toAdminProductDetail(product, health);
  }

  /**
   * The quote's own pricing path (PriceBookService: fresh cost snapshot and FX rate, simulated
   * data refused in production), with the proposed markup / minimum margin / fixed price in place
   * of the stored ones. The numbers are money-pricing.ts `skuPricePreview` on the exact input the
   * quote prices with (`evaluateUnchecked().input`), so they are the quote's own. A fixed price below its floor (cost +
   * worst-case rewards + network fee + minimum margin) is NOT refused here (D-87 (6)): the numbers
   * come back with `available: false`, the answer a quote would give is 503 PRICE_UNAVAILABLE.
   * The same holds for a TON cost above CHECKOUT_MAX_TON_NANO (K7): the store shows no price for
   * it and the quote refuses it, so the preview says `available: false` too, whatever the price.
   * The panel tells the two apart by the numbers: only a FIXED price below `floorTiyin` is the
   * floor's reason (docs/04 «Preview’da qat’iy narx»).
   */
  async pricePreview(
    productId: string,
    query: AdminPricePreviewQuery,
  ): Promise<AdminPricePreviewResponse> {
    const proposedFixed =
      query.fixedPriceTiyin === undefined ? undefined : BigInt(query.fixedPriceTiyin);
    // The write's bounds (D-87): a fixed price the owner could not save is not previewed either.
    if (proposedFixed !== undefined && !isValidFixedPriceTiyin(proposedFixed)) {
      throw new AppError('VALIDATION_ERROR', {
        fields: [{ path: 'fixedPriceTiyin', code: 'INVALID' }],
      });
    }
    const product = await this.mustFind(productId);
    const chosen = this.select(product, query);
    const pricingSku: PricingSku = {
      ...chosen.pricingSku,
      markupBps: query.markupBps ?? chosen.pricingSku.markupBps,
      minMarginTiyin:
        query.minMarginTiyin === undefined
          ? chosen.pricingSku.minMarginTiyin
          : BigInt(query.minMarginTiyin),
      fixedPriceTiyin: proposedFixed ?? chosen.pricingSku.fixedPriceTiyin,
    };
    const { input, fx } = await this.priceBook.evaluateUnchecked({
      product: { id: product.id, allowCustomQty: product.allowCustomQty },
      pricingSku,
      sku: chosen.sku,
      quantity: chosen.quantity,
      now: this.clock.now(),
    });
    // The same pure function on the same input as evaluateUnchecked's `resolved`, plus the margin.
    const preview = skuPricePreview(input);
    return {
      costCurrency: input.costCurrency,
      costMinor: input.costMinor.toString(),
      fxRate: { id: fx.id, pair: fx.pair, rate: fx.rate },
      markupBps: pricingSku.markupBps,
      minMarginTiyin: pricingSku.minMarginTiyin.toString(),
      priceTiyin: preview.priceTiyin.toString(),
      marginTiyin: preview.marginTiyin.toString(),
      belowMinMargin: preview.belowMinMargin,
      fixedPriceTiyin: input.fixedPriceTiyin === null ? null : input.fixedPriceTiyin.toString(),
      formulaPriceTiyin: preview.formulaPriceTiyin.toString(),
      floorTiyin: preview.floorTiyin.toString(),
      priceSource: preview.source,
      available: !preview.belowFloor && this.priceBook.withinCheckoutTonLimit(input),
    };
  }

  private async mustFind(id: string): Promise<AdminProductDetailSource> {
    const product = await this.repo.product(id);
    if (product === null) throw new AppError('NOT_FOUND');
    return product;
  }

  // Like the quote: a package of this product (an inactive one too: the owner previews before
  // switching it on), or a typed quantity inside the range the store would accept.
  private select(product: AdminProductDetailSource, query: AdminPricePreviewQuery): Selection {
    if (query.skuId !== undefined) {
      const sku = product.skus.find((candidate) => candidate.id === query.skuId);
      if (sku === undefined) throw new AppError('NOT_FOUND');
      return { pricingSku: toPricingSku(sku), sku: { id: sku.id }, quantity: sku.quantity };
    }
    const quantity = query.quantity ?? 0;
    const active = product.skus.filter((sku) => sku.isActive).map(toPricingSku);
    const range = customQtyRange(product, active);
    if (range === null || quantity < range.min || quantity > range.max) {
      throw qtyOutOfRange();
    }
    const exact = active.find((sku) => sku.quantity === quantity);
    if (exact !== undefined) return { pricingSku: exact, sku: { id: exact.id }, quantity };
    const pricingSku = pickPricingSku(active, quantity);
    if (pricingSku === null) throw qtyOutOfRange();
    return { pricingSku, sku: null, quantity };
  }
}
