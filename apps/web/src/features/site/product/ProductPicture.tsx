import type { Locale } from '@repo/shared';
import { ProductImage } from '../../catalog/ProductImage';
import { loadProduct } from './product-data';
import type { SeoProduct } from './seo-products';

// The frame is half of the 1200 px column on a desktop and the whole column below it.
const SIZES = '(min-width: 1080px) 600px, 100vw';

/**
 * The uploaded picture of the product (D-105) over the hero's glyph. Nothing is drawn while there
 * is none (a game that is not on sale, a catalog that cannot be read) or when it fails to load: the
 * glyph behind it shows. It is the largest thing on the first screen, so it is asked for first.
 */
export async function ProductPicture({ locale, seo }: { locale: Locale; seo: SeoProduct }) {
  const lookup = await loadProduct(seo.slug, locale);
  if (lookup.status !== 'ok') return null;
  return (
    <ProductImage
      src={lookup.product.imageUrl}
      alt={lookup.product.name}
      sizes={SIZES}
      fallback="none"
      priority
    />
  );
}
