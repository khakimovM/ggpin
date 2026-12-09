import { expect, test } from '@playwright/test';
import { installCatalogApi } from '../fixtures/catalog';
import { installProductApi } from '../fixtures/product';
import { installFakeApi } from '../support/fake-api';
import { motionReady } from '../support/motion-ready';
import { settle } from '../support/settle';
import { installTransitionProbe, takeSamples, translateXOf } from '../support/transition-probe';
import { card, searchbox } from './catalog-support';

// The page enter of the web store: below the store header, which never moves; only a change of
// page plays it, never a change of the search parameters (?q=, use-search-url-sync).

test.describe('page enter in the web store', () => {
  test.beforeEach(async ({ page }) => {
    await installTransitionProbe(page);
    await installFakeApi(page, { signedIn: true });
    await installCatalogApi(page);
    await installProductApi(page);
  });

  test('landing is still, ?q= does not replay it, a product page slides in', async ({ page }) => {
    await page.goto('/store');
    await expect(card(page, 'Steam')).toBeVisible();
    await motionReady(page);
    await settle(page);
    expect(await takeSamples(page), 'the landing page does not animate').toEqual([]);

    await searchbox(page).pressSequentially('stars', { delay: 40 });
    await expect(page).toHaveURL(/[?&]q=stars$/);
    await expect(card(page, 'Telegram Stars')).toBeVisible();
    await settle(page);
    expect(await takeSamples(page), 'a search parameter is not a new page').toEqual([]);

    await card(page, 'Telegram Stars').first().click();
    await expect(page).toHaveURL(/\/store\/products\/telegram-stars$/);
    await settle(page);
    const samples = await takeSamples(page);
    expect(samples.some((s) => translateXOf(s.transform) > 0)).toBe(true);

    // The header and the footer are outside the moving box.
    const moving = page.locator('[data-page-transition]');
    await expect(moving).toHaveCount(1);
    await expect(moving.locator('header')).toHaveCount(0);
    await expect(moving.locator('footer')).toHaveCount(0);
    await expect(moving).toHaveCSS('transform', 'none');
  });

  test.describe('reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });

    test('catalog → product → back: a fade at most, never a transform', async ({ page }) => {
      await page.goto('/store');
      await motionReady(page);
      await card(page, 'Telegram Stars').first().click();
      await expect(page).toHaveURL(/\/store\/products\/telegram-stars$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/store$/);
      await expect(card(page, 'Steam')).toBeVisible();
      await settle(page);
      const samples = await takeSamples(page);
      expect(samples.filter((s) => s.transform !== 'none')).toEqual([]);
    });
  });
});
