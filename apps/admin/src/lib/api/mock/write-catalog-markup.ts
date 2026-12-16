// `POST /admin/products/:id/markup` of the dev mock (docs/04 «Katalog»): one markup for every
// formula package. Like the API: OWNER only, always the code bound to the product, the percent and
// the packages seen; a stale list is 409 CATALOG_CHANGED; nothing to change writes no audit row.
import {
  AdminProductMarkupBodySchema,
  AdminProductMarkupResponseSchema,
  formulaPackages,
  sameMarkups,
} from '@repo/shared';
import { productDetailView } from './catalog-views';
import { fail, ok, type MockRoute } from './router';
import { checkCode, writeRoute } from './write-kit';

export const catalogMarkupWriteRoutes: readonly MockRoute[] = [
  writeRoute({
    pattern: '/admin/products/:id/markup',
    permission: 'catalog.productMarkup',
    body: AdminProductMarkupBodySchema,
    response: AdminProductMarkupResponseSchema,
    run: (context) => {
      const targetId = context.params.id ?? '';
      const { markupBps, packages, reason } = context.body;
      const product = productDetailView(targetId, context.journal);
      if (product === undefined) return fail('NOT_FOUND');
      const refused = checkCode(context, {
        required: true,
        confirmation: { action: 'catalog.productMarkup', targetId, markupBps, packages },
      });
      if (refused !== null) return refused;
      const formula = formulaPackages(product.skus);
      if (!sameMarkups(formula, packages)) return fail('CATALOG_CHANGED');
      const changing = formula.filter((sku) => sku.markupBps !== markupBps);
      const { skus } = context.journal.catalog;
      for (const { id } of changing) skus[id] = { ...skus[id], markupBps };
      const applied = changing.length > 0;
      if (applied) {
        const row = { action: 'PRODUCT_MARKUP', targetType: 'Product', targetId, reason };
        context.audit(row);
      }
      return ok({
        product: productDetailView(targetId, context.journal),
        changedCount: changing.length,
        unchangedCount: formula.length - changing.length,
        fixedPriceCount: product.skus.length - formula.length,
        auditId: applied ? context.auditId : null,
        applied,
      });
    },
  }),
];
