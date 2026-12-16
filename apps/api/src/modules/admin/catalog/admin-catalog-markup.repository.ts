import { Injectable } from '@nestjs/common';
import type { Db } from '../../../infra/prisma/db';

/** The one bulk write of the catalog (the caller holds the Product lock, like every Sku write). */
@Injectable()
export class AdminCatalogMarkupRepository {
  /**
   * Sets the markup of these packages of the product; returns how many rows it changed. A package
   * with a fixed price never matches, whatever the caller passes.
   */
  async setMarkup(
    tx: Db,
    productId: string,
    skuIds: readonly string[],
    markupBps: number,
  ): Promise<number> {
    const { count } = await tx.sku.updateMany({
      where: { productId, id: { in: [...skuIds] }, fixedPriceTiyin: null },
      data: { markupBps },
    });
    return count;
  }
}

/** What the markup service uses (unit tests pass a plain fake). */
export type MarkupStore = Pick<AdminCatalogMarkupRepository, 'setMarkup'>;
