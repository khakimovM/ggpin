import type { Locale } from '@repo/shared';
import type { SeoProduct } from '../product/seo-products';

// The address of a share picture (og:image). Its own file, with no rendering code in it: every
// page's metadata imports this, only the route that draws the pictures imports the rest.

/** What every network asks for a large preview. */
export const OG_SIZE = { width: 1200, height: 630 } as const;

/** The site's own picture, or a product's (named by the key of its copy). */
export type OgCardName = 'home' | SeoProduct['contentKey'];

export const ogCardFile = (name: OgCardName, locale: Locale) => `${name}-${locale}.png`;
export const ogCardPath = (name: OgCardName, locale: Locale) => `/og/${ogCardFile(name, locale)}`;
