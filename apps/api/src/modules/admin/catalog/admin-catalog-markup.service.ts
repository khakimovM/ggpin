import { Inject, Injectable } from '@nestjs/common';
import type { AdminProductMarkupBody, AdminProductMarkupResponse } from '@repo/shared';
import type { AdminActor } from '../../../common/admin/audit-actor';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import { ReviewEffects } from '../../payments/review-effects';
import { AdminCatalogMarkupRepository, type MarkupStore } from './admin-catalog-markup.repository';
import { seenFormulaPackages } from './admin-catalog-markup.step-up';
import * as skuCode from './admin-catalog-sku-step-up';
import {
  runCatalogWrite,
  type CatalogAlerts,
  type CatalogWriteFrame,
} from './admin-catalog-write.frame';
import {
  AdminCatalogWriteRepository,
  type AdminSkuSource,
  type CatalogWriteStore,
} from './admin-catalog-write.repository';
import { CatalogResultBuilder } from './admin-catalog-write.results';
import { checkPricingFields } from './admin-catalog-write.rules';

const auditMarkup = (sku: AdminSkuSource, markupBps: number) => ({
  id: sku.id,
  labelUz: sku.labelUz,
  markupBps,
});

/**
 * One markup for every formula package of a product (docs/04 «Katalog» — «Ustamani hammaga
 * qo‘llash»), OWNER only, always with the step-up code. One transaction under the Product lock that
 * every package write takes: the packages must be exactly the ones the admin saw (`409
 * CATALOG_CHANGED`), then one UPDATE and one audit row with each changed package's old and new
 * markup. Packages with a fixed price are left alone (their price does not use the markup), and so
 * are the minimum margin and every locked quote. All packages already at the asked markup: nothing
 * is written (`auditId: null`, `applied: false`).
 */
@Injectable()
export class AdminCatalogMarkupService {
  private readonly results: CatalogResultBuilder;
  private readonly frame: CatalogWriteFrame;

  constructor(
    @Inject(AdminCatalogWriteRepository) private readonly repo: CatalogWriteStore,
    @Inject(AdminCatalogMarkupRepository) private readonly markups: MarkupStore,
    @Inject(ReviewEffects) alerts: CatalogAlerts,
    @Inject(CLOCK) clock: Clock,
  ) {
    this.results = new CatalogResultBuilder(repo);
    this.frame = { repo, alerts, clock };
  }

  async apply(
    actor: AdminActor,
    productId: string,
    body: AdminProductMarkupBody,
  ): Promise<AdminProductMarkupResponse> {
    const { markupBps } = body;
    checkPricingFields({ markupBps });
    const otpVerified = await skuCode.verifySkuCode(actor);
    return runCatalogWrite(this.frame, actor, body.reason, async (tx, audit) => {
      // An unknown product is 404 before the code is asked for (as a new package's).
      if ((await this.repo.lockProduct(tx, productId)) === null) throw new AppError('NOT_FOUND');
      skuCode.requireSkuCode(actor, true, otpVerified);
      const { skus, nameUz } = await this.results.productSource(tx, productId);
      const formula = seenFormulaPackages(skus, body.packages);
      const changing = formula.filter((sku) => sku.markupBps !== markupBps);
      const counts = {
        unchangedCount: formula.length - changing.length,
        fixedPriceCount: skus.length - formula.length,
      };
      const applied = changing.length > 0;
      if (applied) {
        const ids = changing.map((sku) => sku.id);
        const written = await this.markups.setMarkup(tx, productId, ids, markupBps);
        // Under the lock every row is there; anything else must not commit half a price change.
        if (written !== ids.length) throw new AppError('INTERNAL_ERROR');
        await audit(
          {
            before: { nameUz, markups: changing.map((sku) => auditMarkup(sku, sku.markupBps)) },
            // The name is for the owners' alert and the audit list: both sides, it did not change.
            after: {
              nameUz,
              markupBps,
              markups: changing.map((sku) => auditMarkup(sku, markupBps)),
              ...counts,
              ...skuCode.otpAudit(otpVerified),
            },
          },
          { action: 'PRODUCT_MARKUP', targetType: 'Product', targetId: productId },
        );
      }
      return {
        product: await this.results.product(tx, productId),
        changedCount: changing.length,
        ...counts,
        auditId: applied ? actor.request.auditId : null,
        applied,
      };
    });
  }
}
