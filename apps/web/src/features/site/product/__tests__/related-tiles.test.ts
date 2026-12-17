import { describe, expect, it } from 'vitest';
import { buildLandingProducts } from '../../landing/landing-products';
import { relatedTiles } from '../related-tiles';
import { SEO_GAMES } from '../seo-games';
import { RELATED_LIMIT, seoProduct, type SeoProductSlug } from '../seo-products';

const { tiles } = buildLandingProducts(null);
const related = (slug: SeoProductSlug) =>
  relatedTiles(tiles, seoProduct(slug)).map((tile) => tile.slug);

describe('relatedTiles', () => {
  it('a game shows Stars, Premium and the next two games, the last one the first two', () => {
    expect(related('pubg-mobile')).toEqual([
      'telegram-stars',
      'telegram-premium',
      'mobile-legends',
      'free-fire',
    ]);
    expect(related('delta-force').slice(2)).toEqual(['pubg-mobile', 'mobile-legends']);
  });

  it('Stars and Premium show the first tiles of the landing without themselves', () => {
    expect(related('telegram-stars')).toEqual([
      'telegram-premium',
      'pubg-mobile',
      'mobile-legends',
      'free-fire',
    ]);
  });

  it('links every game from the page of another, and never a page from itself', () => {
    const linked = new Set(SEO_GAMES.flatMap(({ slug }) => related(slug)));
    for (const { slug } of SEO_GAMES) {
      expect(linked.has(slug), slug).toBe(true);
      expect(related(slug)).not.toContain(slug);
      expect(related(slug)).toHaveLength(RELATED_LIMIT);
    }
  });
});
