import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GAME_PRODUCTS } from '../../../../../../api/src/modules/catalog/games/games-catalog';
import { MESSAGES } from '../../../../i18n/messages';
import { SITE_PAGES } from '../../seo/site-pages';
import { productMetadata } from '../product-metadata';
import { SEO_GAMES } from '../seo-games';
import { SEO_PRODUCTS } from '../seo-products';

vi.mock(
  'next-intl/server',
  async () => (await import('../../shell/__tests__/intl-server-mock')).intlServerMock,
);

const ROUTES = join(__dirname, '../../../../app/[locale]/(marketing)');

describe('the game pages', () => {
  it('are the games of the catalog import, with the very packs it creates', () => {
    const catalog = GAME_PRODUCTS.map((game) => ({
      slug: game.slug,
      packs: game.lists.flatMap((list) => list.packs.map((pack) => pack.quantity)),
    }));
    const pages = SEO_GAMES.map(({ slug, packs }) => ({ slug, packs: [...packs] }));
    const bySlug = (a: { slug: string }, b: { slug: string }) => a.slug.localeCompare(b.slug);
    expect(pages.sort(bySlug)).toEqual(catalog.sort(bySlug));
  });

  it('each has its route, and the route asks for that game', () => {
    for (const { slug, path } of SEO_GAMES) {
      const file = join(ROUTES, path, 'page.tsx');
      expect(existsSync(file), path).toBe(true);
      expect(readFileSync(file, 'utf8')).toContain(`seoProduct('${slug}')`);
    }
  });

  it('no two products share a title, a description, a lead or a block heading, no two games an answer', () => {
    for (const locale of ['uz', 'ru'] as const) {
      const blocks = SEO_PRODUCTS.map(
        ({ contentKey }) => MESSAGES[locale].site.product[contentKey],
      );
      const uniques = [
        blocks.map((copy) => copy.meta.title),
        blocks.map((copy) => copy.meta.description),
        blocks.map((copy) => copy.heading),
        blocks.map((copy) => copy.lead),
        blocks.map((copy) => copy.how.title),
        blocks.map((copy) => copy.faq.title),
        SEO_GAMES.flatMap(({ contentKey }) =>
          Object.values(MESSAGES[locale].site.product[contentKey].faq.items),
        ),
      ];
      for (const values of uniques) expect(new Set(values).size).toBe(values.length);
    }
  });

  it('a title with the brand fits a search result (60), a description 155', async () => {
    for (const locale of ['uz', 'ru'] as const) {
      for (const seo of SEO_PRODUCTS) {
        const { title, description } = await productMetadata(locale, seo);
        expect(
          `${typeof title === 'string' ? title : '?'.repeat(99)} — ggpin`.length,
          seo.path,
        ).toBeLessThanOrEqual(60);
        expect(description?.length ?? 999, seo.path).toBeLessThanOrEqual(155);
        expect(description).not.toContain('\u2060');
      }
    }
  });

  it('is in the site registry under its catalog slug', () => {
    for (const { slug, path } of SEO_GAMES) {
      expect(SITE_PAGES.find((page) => page.slug === slug)?.path).toBe(path);
    }
  });
});
