import { LAUNCH_PRODUCTS } from '../landing/coming-soon';
import type { LandingTile } from '../landing/landing-products';
import { SEO_GAMES } from './seo-games';
import { RELATED_LIMIT, type SeoProduct } from './seo-products';

/**
 * The "other products" of a page. Stars and Premium show the landing's first tiles, without
 * themselves. A game shows Stars and Premium (always on sale), then the games after it in the
 * registry, the last followed by the first: so every game is linked from the pages of two others,
 * not only the first ones of the list from everywhere.
 */
export function relatedTiles(tiles: readonly LandingTile[], seo: SeoProduct): LandingTile[] {
  const others = tiles.filter((tile) => tile.slug !== seo.slug);
  const at = SEO_GAMES.findIndex((game) => game.slug === seo.slug);
  if (at === -1) return others.slice(0, RELATED_LIMIT);

  const wanted = [...LAUNCH_PRODUCTS, ...SEO_GAMES.slice(at + 1), ...SEO_GAMES.slice(0, at)].map(
    ({ slug }) => slug,
  );
  const rank = (tile: LandingTile) => {
    const index = wanted.indexOf(tile.slug);
    return index === -1 ? wanted.length : index;
  };
  return others.sort((a, b) => rank(a) - rank(b)).slice(0, RELATED_LIMIT);
}
