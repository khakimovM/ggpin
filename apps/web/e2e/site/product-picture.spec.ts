import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { E2E_SPARSE_SITE_URL } from '../support/app-env';
import { FIXTURE_PICTURE } from '../support/catalog-server-data';
import { saveShot } from '../store/shot-file';
import { openGame } from './product-support';
import { openLanding } from './landing-support';

// The uploaded picture of a product (D-105) on its public page and on the tiles. The thin catalog
// gives PUBG Mobile one; its file is answered here. With SHOTS_DIR and PICTURE (a file) set, the same
// pages are photographed with a real picture.

test.use({ baseURL: E2E_SPARSE_SITE_URL });

const DIR = process.env.SHOTS_DIR ?? '';
const FILE = process.env.PICTURE ?? '';
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="navy"/></svg>';

const answer = (page: Page) =>
  page.route(`**${FIXTURE_PICTURE}`, (route) =>
    route.fulfill(
      FILE === ''
        ? { contentType: 'image/svg+xml', body: SVG }
        : { contentType: 'image/jpeg', body: readFileSync(FILE) },
    ),
  );
const heroOf = (page: Page) => page.locator('section[aria-labelledby="product-title"]');
const frameOf = (page: Page) => heroOf(page).locator('svg').first().locator('xpath=..');

test('the page shows the picture over the whole frame, asked for first', async ({ page }) => {
  await answer(page);
  await openGame(page, 'pubg-mobile', 'uz');
  const image = heroOf(page).getByRole('img', { name: 'PUBG Mobile' });
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('fetchpriority', 'high');
  await expect
    .poll(() => image.evaluate((node) => node instanceof HTMLImageElement && node.naturalWidth))
    .toBe(1024);
  const [picture, frame] = [await image.boundingBox(), await frameOf(page).boundingBox()];
  expect(Math.abs((picture?.width ?? 0) - (frame?.width ?? 999))).toBeLessThanOrEqual(2);
  expect((frame?.width ?? 0) / (frame?.height ?? 1)).toBeCloseTo(4 / 3, 1);
});

// A picture with a transparent background must not show the glyph through it.
test('once the picture has loaded the glyph behind it is hidden, on the page and on a tile', async ({
  page,
}) => {
  await answer(page);
  await openGame(page, 'pubg-mobile', 'uz');
  await expect(heroOf(page).getByRole('img', { name: 'PUBG Mobile' })).toHaveAttribute(
    'data-loaded',
    '',
  );
  await expect(heroOf(page).locator('svg[data-picture-backdrop]')).toBeHidden();
  await openLanding(page, 'uz');
  const tile = page.locator('a[href="/pubg-mobile-uc"]');
  await expect(tile.locator(`img[src*="${FIXTURE_PICTURE}"]`)).toHaveAttribute('data-loaded', '');
  await expect(tile.locator('svg[data-picture-backdrop]')).toBeHidden();
});

test('a picture that does not load leaves the glyph, in a frame of the same size', async ({
  page,
}) => {
  await answer(page);
  await openGame(page, 'pubg-mobile', 'uz');
  const before = await frameOf(page).boundingBox();
  await page.unroute(`**${FIXTURE_PICTURE}`);
  await page.route(`**${FIXTURE_PICTURE}`, (route) => route.fulfill({ status: 404 }));
  await openGame(page, 'pubg-mobile', 'uz');
  await expect(heroOf(page).getByRole('img')).toHaveCount(0);
  await expect(heroOf(page).locator('svg').first()).toBeVisible();
  expect(await frameOf(page).boundingBox()).toEqual(before);
});

test('the tiles show it too: the landing and "other products"', async ({ page }) => {
  await answer(page);
  const tile = page.locator(`a[href="/pubg-mobile-uc"] img[src*="${FIXTURE_PICTURE}"]`);
  await openLanding(page, 'uz');
  await expect(tile).toHaveCount(1);
  await page.goto('/telegram-stars');
  await expect(tile).toHaveCount(1);
});

if (DIR !== '') {
  for (const scheme of ['light', 'dark'] as const) {
    test(`shot: ${scheme}`, async ({ page }) => {
      await answer(page);
      await page.emulateMedia({ colorScheme: scheme });
      await openGame(page, 'pubg-mobile', 'uz');
      await saveShot(page, DIR, `picture-${scheme}`, { fullPage: false });
    });
  }
}
