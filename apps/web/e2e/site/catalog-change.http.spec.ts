import { expect, test, type APIRequestContext } from '@playwright/test';
import { E2E_CHANGING_CATALOG_ORIGIN, E2E_CHANGING_SITE_URL } from '../support/app-env';
import { PRODUCT_LANGS } from './product-support';

// What the site shows after the catalog has changed under a running server. The old way (the data
// cache of Next.js) replaced a kept 200 only with another 200: a game that was switched off kept its
// price and its buy button for ever. An answer now lives 60 s and a 404 45 s, and this test waits
// them out on a real `next start`: nothing here is mocked or sped up. One test, one story.

test.use({ baseURL: E2E_CHANGING_SITE_URL });
// A second try would start from what the site still keeps from the first one.
test.describe.configure({ retries: 0 });

const ANSWER_MS = 61_000;
const NOT_FOUND_MS = 46_000;
// The fixture's prices of the first UC pack and of one star. (The skeleton's width comes from a
// "1 ⭐ = 000 so‘m" of its own, so a price is matched by its value.)
const PUBG_PRICE = /12\s150/;
const STAR_PRICE = /1 ⭐ = 220/;
const BUY_PUBG = 'href="/store/products/pubg-mobile"';
const { site } = PRODUCT_LANGS.uz;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function html(request: APIRequestContext, path: string): Promise<string> {
  const response = await request.get(path);
  expect(response.status(), path).toBe(200);
  // What a visitor reads: the scripts carry every message of the page, shown or not.
  return (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
}

async function control(request: APIRequestContext, path: string, data: object = {}) {
  const url = `${E2E_CHANGING_CATALOG_ORIGIN}/__fixture/${path}`;
  expect((await request.post(url, { data })).status()).toBe(200);
}

test.afterAll(async ({ request }) => control(request, 'reset'));

test('a game switched off loses its price and its button within a minute, and gets them back', async ({
  request,
}) => {
  test.setTimeout(240_000);
  await control(request, 'reset');

  const onSale = async () => {
    const page = await html(request, '/pubg-mobile-uc');
    expect(page).toMatch(PUBG_PRICE);
    expect(page).toContain(BUY_PUBG);
    expect(page).not.toContain(site.product.game.soon);
  };
  await onSale();
  expect(await html(request, '/telegram-stars')).toMatch(STAR_PRICE);

  // Off. Within the minute the page may still be the old one; after it, it must not.
  await control(request, 'off', { slugs: ['pubg-mobile'] });
  await onSale();
  await wait(ANSWER_MS);
  const off = await html(request, '/pubg-mobile-uc');
  expect(off).toContain(site.product.game.soon);
  expect(off).not.toContain(BUY_PUBG);
  expect(off).not.toMatch(PUBG_PRICE);

  // On again.
  await control(request, 'off', { slugs: [] });
  await wait(NOT_FOUND_MS);
  await onSale();

  // The API fails: Stars, last read more than a minute ago, has no old price to show.
  await control(request, 'mode', { mode: 'error' });
  const stars = await html(request, '/telegram-stars');
  expect(stars).toContain(site.product.common.packages.noPrices);
  expect(stars).not.toMatch(STAR_PRICE);
  expect(stars).toContain('href="/store/products/telegram-stars"');
});
