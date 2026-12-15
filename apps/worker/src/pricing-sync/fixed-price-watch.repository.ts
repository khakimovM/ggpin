import { Injectable } from '@nestjs/common';
import { freshCostSnapshotWindow, latestCostSnapshotsBetween, type CostSnapshot } from '@repo/db';
import { FX_MAX_AGE_MS, MAX_CLOCK_SKEW_MS, type FxPair } from '@repo/shared';
import { PrismaService } from '../infra/prisma/prisma.service';

/** An active pack of an active product with the owner's fixed price (D-87). */
export interface FixedPriceSku {
  readonly id: string;
  readonly productId: string;
  /** Stars-like product: its packs are priced from the product-level cost row. */
  readonly allowCustomQty: boolean;
  readonly quantity: number;
  readonly markupBps: number;
  readonly minMarginTiyin: bigint;
  readonly fixedPriceTiyin: bigint;
  readonly supplierSku: string | null;
}

/** The FX rate a price is converted with, with what the simulated-data rule reads. */
export interface FixedPriceFx {
  readonly id: string;
  readonly pair: string;
  readonly rate: string;
  readonly source: string;
  readonly createdAt: Date;
}

/**
 * A parent row of a derived FX rate (shared `fxRateSimulated` and `derivedFxProblem` judge it).
 */
export interface FxParentRow {
  readonly id: string;
  readonly pair: string;
  readonly rate: string;
  readonly source: string;
  readonly createdAt: Date;
}

// The reads of the fixed-price watch (D-87 (5)). Read-only, and the same rows the api prices from:
// the cost rows are @repo/db's `latestCostSnapshotsBetween` over `freshCostSnapshotWindow` (the
// api's catalog read), the FX rate the newest one inside FX_MAX_AGE_MS (the api's `usableFx`: the
// newest row not stamped beyond the clock skew, and only if it is fresh).
@Injectable()
export class FixedPriceWatchRepository {
  constructor(private readonly prisma: PrismaService) {}

  async fixedPriceSkus(): Promise<FixedPriceSku[]> {
    const rows = await this.prisma.client.sku.findMany({
      where: { fixedPriceTiyin: { not: null }, isActive: true, product: { isActive: true } },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        productId: true,
        quantity: true,
        markupBps: true,
        minMarginTiyin: true,
        fixedPriceTiyin: true,
        supplierSku: true,
        product: { select: { allowCustomQty: true } },
      },
    });
    return rows.flatMap(({ fixedPriceTiyin, product, ...sku }) =>
      fixedPriceTiyin === null
        ? []
        : [{ ...sku, fixedPriceTiyin, allowCustomQty: product.allowCustomQty }],
    );
  }

  freshSnapshots(
    productIds: readonly string[],
    now: Date,
  ): Promise<ReadonlyMap<string, CostSnapshot>> {
    const { since, until } = freshCostSnapshotWindow(now);
    return latestCostSnapshotsBetween(this.prisma.client, productIds, since, until);
  }

  freshFxRate(pair: FxPair, now: Date): Promise<FixedPriceFx | null> {
    return this.prisma.client.fxRate.findFirst({
      where: {
        pair,
        createdAt: {
          gte: new Date(now.getTime() - FX_MAX_AGE_MS),
          lte: new Date(now.getTime() + MAX_CLOCK_SKEW_MS),
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, pair: true, rate: true, source: true, createdAt: true },
    });
  }

  fxRatesByIds(ids: readonly string[]): Promise<FxParentRow[]> {
    return this.prisma.client.fxRate.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, pair: true, rate: true, source: true, createdAt: true },
    });
  }
}

/** What the watch reads; unit tests pass a plain fake. */
export type FixedPriceReads = Pick<
  FixedPriceWatchRepository,
  'fixedPriceSkus' | 'freshSnapshots' | 'freshFxRate' | 'fxRatesByIds'
>;
