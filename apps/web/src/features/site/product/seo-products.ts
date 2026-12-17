import type { ProductNameKey } from '../landing/coming-soon';
import { SEO_GAMES, type SeoGameSlug } from './seo-games';

// The products that have a page of their own for search (phase 8 S3): one registry entry (a game's
// is in seo-games.ts), one folder under `app/[locale]/(marketing)/<path>/page.tsx`, the texts under
// `site.product.<contentKey>`, and an entry in the site registry (`site-pages.ts`).
//
// Why the folders are explicit and not one `[product]` segment: a dynamic segment would compete
// with the `[...rest]` 404 catch-all and answer 200 for any word.

/** What the small cards under the picture can say; the page draws those it has data for. */
export type FactKind =
  'unitPrice' | 'min' | 'plans' | 'delivery' | 'recipient' | 'currency' | 'packs' | 'gameId';

export type SeoGlyph =
  | 'star'
  | 'crown'
  | 'crosshair'
  | 'gem'
  | 'flame'
  | 'coins'
  | 'knight'
  | 'swords'
  | 'zap'
  | 'ticket'
  | 'shield';

/** Games name their product and their copy with one key. */
export type GameContentKey = Exclude<ProductNameKey, 'stars' | 'premium' | 'steam' | 'roblox'>;

export interface SeoProduct {
  /** The catalog slug. */
  slug: string;
  /** The page's path: the slug, and for a game its currency after it (seo-games.ts). */
  path: `/${string}`;
  /** Key of `site.product.<contentKey>`: the page's own copy. */
  contentKey: 'stars' | 'premium' | GameContentKey;
  /** Key of `site.products.names`: the product's name (a brand, not translated). */
  nameKey: ProductNameKey;
  /** The picture of the design is not there yet: the page draws this glyph on the product's tint. */
  glyph: SeoGlyph;
  /** The cards under the picture, in order. */
  facts: readonly FactKind[];
  /**
   * How many packages the catalog usually lists for the product: as many as the seed creates
   * (packages/db/prisma/seed/catalog-data.ts: 6 Stars packs, 3 Premium plans) and the e2e catalog
   * lists. Only the placeholder of the list uses it, to take the list's room while the catalog is
   * read. Kept by hand: once the admin adds or removes packages, the placeholder no longer matches
   * the list and the page moves again when the answer arrives (layout shift), until this follows.
   */
  packages: number;
  /** How many questions `site.product.<contentKey>.faq.items` holds (q1..qN). */
  faqCount: number;
  /**
   * The product is delivered by the system (CLAUDE.md section 1). It decides what the page may say
   * when the catalog cannot be read; with an answer, the API's `isAuto` decides.
   */
  autoDelivery: boolean;
  /** A game's packs, shown until it is on sale (seo-games.ts); absent for Stars and Premium. */
  packs?: readonly number[];
}

const TELEGRAM_PRODUCTS = [
  {
    slug: 'telegram-stars',
    path: '/telegram-stars',
    contentKey: 'stars',
    nameKey: 'stars',
    glyph: 'star',
    facts: ['unitPrice', 'min', 'delivery'],
    packages: 6,
    faqCount: 4,
    autoDelivery: true,
  },
  {
    slug: 'telegram-premium',
    path: '/telegram-premium',
    contentKey: 'premium',
    nameKey: 'premium',
    glyph: 'crown',
    facts: ['plans', 'delivery', 'recipient'],
    packages: 3,
    faqCount: 4,
    autoDelivery: true,
  },
] as const satisfies readonly SeoProduct[];

export const SEO_PRODUCTS: readonly SeoProduct[] = [...TELEGRAM_PRODUCTS, ...SEO_GAMES];

/** Every slug with a page: a typo in a page's file does not compile. */
export type SeoProductSlug = (typeof TELEGRAM_PRODUCTS)[number]['slug'] | SeoGameSlug;

export function seoProduct(slug: SeoProductSlug): SeoProduct {
  const found = SEO_PRODUCTS.find((product) => product.slug === slug);
  if (found === undefined) throw new Error(`no SEO product ${slug}`);
  return found;
}

/** How many "other products" the page shows at the foot (the design shows four). */
export const RELATED_LIMIT = 4;
