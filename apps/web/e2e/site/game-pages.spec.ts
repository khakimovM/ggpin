import { expect, test } from '@playwright/test';
import { SEO_GAMES } from '../../src/features/site/product/seo-games';
import { E2E_BOT_URL, E2E_DEGRADED_SITE_URL } from '../support/app-env';
import { overflow } from '../tg/support';
import { jsonLdBlocks } from './landing-support';
import { openGame, PRODUCT_LANGS, type ProductLang } from './product-support';
import { seriousViolations } from './shell-support';

// The games' pages. One page serves both lives of a game, and the catalog alone decides which: the
// fixture sells PUBG Mobile and does not know Standoff 2 (a game the owner has not switched on).

const PRICE = /\d\s(?:so‘m|сум)/;

for (const lang of ['uz', 'ru'] as const satisfies ProductLang[]) {
  const { site, prefix, store } = PRODUCT_LANGS[lang];
  const { common, game } = site.product;

  test.describe(`${lang}: a game that is not on sale`, () => {
    test('a whole page: "Tez orada", the packs without a price, no way to buy', async ({
      page,
    }) => {
      const own = site.product.standoff2;
      await openGame(page, 'standoff-2', lang);
      const main = page.getByRole('main');
      const hero = page.locator('section[aria-labelledby="product-title"]');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(own.heading);
      await expect(hero.getByText(site.products.soon, { exact: true })).toBeVisible();
      await expect(main.getByText(game.soon)).toBeVisible();
      const packs = main.getByRole('list', { name: own.packages.label }).getByRole('listitem');
      await expect(packs).toHaveCount(4);
      await expect(packs.first()).toHaveText('100 Gold');
      expect(await hero.innerText()).not.toMatch(PRICE);
      await expect(main.locator(`a[href*="/store/products/standoff-2"]`)).toHaveCount(0);
      await expect(main.getByRole('button', { name: common.buy.label })).toHaveCount(0);
      await expect(hero.getByRole('link', { name: common.telegram })).toHaveAttribute(
        'href',
        E2E_BOT_URL,
      );
      expect(await page.getByRole('heading', { level: 2 }).allTextContents()).toEqual([
        own.how.title,
        own.id.title,
        own.faq.title,
        common.related.title,
      ]);
      const blocks = await jsonLdBlocks(page);
      expect(blocks.map((block) => block.data['@type'])).toEqual(['BreadcrumbList', 'FAQPage']);
      expect(JSON.stringify(blocks)).not.toMatch(/"Product"|"Offer"|"price"/);
    });

    test('the other products lead to other pages of the site', async ({ page }) => {
      await openGame(page, 'standoff-2', lang);
      const related = page
        .getByRole('heading', { level: 2, name: common.related.title })
        .locator('xpath=ancestor::section[1]');
      const hrefs = await related
        .locator('a')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
      expect(hrefs).toEqual(
        [
          '/telegram-stars',
          '/telegram-premium',
          '/magic-chess-go-go-diamonds',
          '/honor-of-kings-tokens',
        ].map((path) => `${prefix}${path}`),
      );
    });

    test('every game fits its screen, the longest names and lists too', async ({ page }) => {
      for (const { slug } of SEO_GAMES) {
        await openGame(page, slug, lang);
        expect(await overflow(page), slug).toBeLessThanOrEqual(0);
      }
    });

    for (const scheme of ['light', 'dark'] as const) {
      test(`${scheme}: axe finds nothing serious, off and on sale`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        for (const slug of ['standoff-2', 'pubg-mobile'] as const) {
          await openGame(page, slug, lang);
          expect(await seriousViolations(page), slug).toEqual([]);
        }
      });
    }
  });

  test.describe(`${lang}: the same page with the game on sale`, () => {
    test('the prices of the catalog, the buy button into the store, no "Tez orada"', async ({
      page,
    }) => {
      const own = site.product.pubg;
      await openGame(page, 'pubg-mobile', lang);
      const main = page.getByRole('main');
      const rows = main.getByRole('radiogroup', { name: own.packages.label }).getByRole('radio');
      await expect(rows).toHaveCount(4);
      await expect(rows.first()).toContainText(/60 UC\s*12\s150\s(?:so‘m|сум)/);
      const buy = main.getByRole('link', { name: new RegExp(`^${common.buy.label}`) });
      await expect(buy).toHaveAttribute('href', `${store}/products/pubg-mobile`);
      await rows.nth(1).click();
      await expect(buy).toContainText(/61\s000/);
      await expect(main.getByText(game.soon)).toHaveCount(0);
    });
  });

  test.describe(`${lang}: a game that is on but has no pack to sell`, () => {
    test('says so, and has no way to buy', async ({ page }) => {
      await openGame(page, 'mobile-legends', lang);
      const main = page.getByRole('main');
      await expect(main.getByText(game.noPackages)).toBeVisible();
      await expect(main.getByText(game.soon)).toHaveCount(0);
      await expect(main.locator('a[href*="/store/products/"]')).toHaveCount(0);
      await expect(main.getByRole('button', { name: common.buy.label })).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  });

  test.describe(`${lang}: a game with the catalog down`, () => {
    test.use({ baseURL: E2E_DEGRADED_SITE_URL });

    test('says the prices cannot be shown, and has no link that might be dead', async ({
      page,
    }) => {
      await openGame(page, 'pubg-mobile', lang);
      const hero = page.locator('section[aria-labelledby="product-title"]');
      await expect(hero.getByText(game.unknown)).toBeVisible();
      await expect(hero.locator('a[href*="/store"]')).toHaveCount(0);
      await expect(hero.getByRole('link', { name: common.telegram })).toBeVisible();
    });
  });
}
