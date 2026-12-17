import type { Locale } from '@repo/shared';
import { Badge, Icon } from '@repo/ui';
import { Clock, Globe } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { loadProduct } from './product-data';
import { buildProductView } from './product-view';
import type { SeoProduct } from './seo-products';

/**
 * The chips above the title: how it is delivered (`isAuto`) and the region (`regionBadge`), or
 * "Tez orada" for a game that is not on sale yet. The row is drawn here, not by the hero, so a
 * product with no chip (the catalog does not know it) leaves no empty row and gap behind.
 */
export async function ProductBadges({ locale, seo }: { locale: Locale; seo: SeoProduct }) {
  const [t, products, lookup] = await Promise.all([
    getTranslations({ locale, namespace: 'store.catalog' }),
    getTranslations({ locale, namespace: 'site.products' }),
    loadProduct(seo.slug, locale),
  ]);
  const view = buildProductView(lookup, seo);
  if (view.state === 'soon') {
    return (
      <div className="flex min-h-6 flex-wrap gap-1.5">
        <Badge className="bg-info-soft text-info-text" icon={<Icon icon={Clock} size={12} />}>
          {products('soon')}
        </Badge>
      </div>
    );
  }
  if (!view.auto && view.regionBadge === null) return null;

  return (
    <div className="flex min-h-6 flex-wrap gap-1.5">
      {view.auto ? (
        <Badge variant="auto">
          <span aria-hidden="true">⚡</span>
          {t('badge.auto')}
        </Badge>
      ) : null}
      {view.regionBadge === null ? null : (
        <Badge variant="region" icon={<Icon icon={Globe} size={12} />}>
          {view.regionBadge}
        </Badge>
      )}
    </div>
  );
}
