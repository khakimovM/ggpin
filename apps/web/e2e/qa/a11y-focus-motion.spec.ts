import { expect, test, type Page } from '@playwright/test';
import { tgPressBack } from '../fixtures/telegram';
import { card as storeCard } from '../store/catalog-support';
import { openProductPage } from '../store/product-support';
import { install as installTg } from '../tg/checkout-support';
import { card as homeCard } from '../tg/home-support';
import { settle } from '../support/settle';
import { focusIsVisible } from './qa-support';
import { MINI } from './screens-mini';
import { WEB } from './screens-web';

// Phase 7 S11, check 3 (continued), on every screen of the matrix. These two sweeps are slow (one
// full page load per screen), so they run only with the QA config (README.md), not in the ordinary
// suite:
//  - prefers-reduced-motion: nothing loops (a finite fade is allowed), whatever the screen;
//  - keyboard focus is visible on every Tab stop.

test.describe('prefers-reduced-motion: nothing loops', () => {
  test.use({ reducedMotion: 'reduce' });
  for (const screen of [...MINI, ...WEB]) {
    test(`${screen.name}`, async ({ page }) => {
      await screen.open({ page, lang: 'uz', scheme: 'light' });
      await settle(page);
      expect(
        await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
      ).toBe(true);
      const looping = await page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations === Infinity)
          .map((a) => (a instanceof CSSAnimation ? a.animationName : a.id || 'animation')),
      );
      expect(looping).toEqual([]);
    });
  }
});

test.describe('keyboard focus is visible on every Tab stop', () => {
  for (const screen of [...MINI, ...WEB]) {
    test(`${screen.name} uz/light`, async ({ page }) => {
      await screen.open({ page, lang: 'uz', scheme: 'light' });
      await settle(page);
      const unseen: string[] = [];
      for (let step = 0; step < 40; step += 1) {
        await page.keyboard.press('Tab');
        const miss = await focusIsVisible(page);
        if (miss !== null) unseen.push(miss);
      }
      expect(unseen, 'focus stops without an outline or ring').toEqual([]);
    });
  }
});

// The same two checks across a navigation inside the app (the page enter, PageTransition): under
// reduced motion the new page never moves and nothing loops, the enter takes no focus, and every
// Tab stop of the new page shows where it is.
const NAVIGATIONS: {
  name: string;
  run: (page: Page) => Promise<void>;
}[] = [
  {
    name: 'tg home → product → Telegram Back',
    run: async (page) => {
      await installTg(page, {});
      await page.goto('/tg');
      await homeCard(page, 'Telegram Stars').first().click();
      await expect(page).toHaveURL(/\/tg\/products\/telegram-stars$/);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await tgPressBack(page);
      await expect(page).toHaveURL(/\/tg$/);
    },
  },
  {
    name: 'store catalog → product',
    run: async (page) => {
      await openProductPage(page, 'telegram-stars');
      await page.goto('/store');
      await storeCard(page, 'Telegram Stars').first().click();
      await expect(page).toHaveURL(/\/store\/products\/telegram-stars$/);
    },
  },
];

test.describe('navigation: reduced motion, focus', () => {
  test.use({ reducedMotion: 'reduce' });
  for (const navigation of NAVIGATIONS) {
    test(navigation.name, async ({ page }) => {
      await navigation.run(page);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await settle(page);
      const moving = page.locator('[data-page-transition]');
      await expect(moving).toHaveCSS('transform', 'none');
      expect(
        await page.evaluate(
          () =>
            document
              .getAnimations()
              .filter((a) => a.effect?.getComputedTiming().iterations === Infinity).length,
        ),
      ).toBe(0);
      // The enter does not move focus into the page or onto its box.
      expect(
        await page.evaluate(
          () => document.activeElement?.closest('[data-page-transition]') ?? null,
        ),
      ).toBeNull();
      const unseen: string[] = [];
      for (let step = 0; step < 20; step += 1) {
        await page.keyboard.press('Tab');
        const miss = await focusIsVisible(page);
        if (miss !== null) unseen.push(miss);
      }
      expect(unseen, 'focus stops without an outline or ring').toEqual([]);
    });
  }
});
