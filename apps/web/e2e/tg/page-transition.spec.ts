import { expect, test } from '@playwright/test';
import { tgPressBack, tgPressMain } from '../fixtures/telegram';
import { motionReady } from '../support/motion-ready';
import { settle } from '../support/settle';
import { installTransitionProbe, takeSamples, translateXOf } from '../support/transition-probe';
import { openAccount } from './account-support';
import { install, reachConfirm } from './checkout-support';
import { card } from './home-support';

// The page enter of the Mini App (Design System «Patterns & springs»: x 16 → 0 + fade, 220 ms;
// reduced motion: the fade alone). Only navigations inside the app animate, never the first screen.

const STARS = /\/tg\/products\/telegram-stars$/;

test.describe('page enter in the Mini App', () => {
  test('home → product → Telegram Back: the first screen is still, each later one slides in', async ({
    page,
  }) => {
    await installTransitionProbe(page);
    await install(page, {});
    await page.goto('/tg');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await motionReady(page);
    await settle(page);
    expect(await takeSamples(page), 'the landing screen does not animate').toEqual([]);

    await card(page, 'Telegram Stars').first().click();
    await expect(page).toHaveURL(STARS);
    await settle(page);
    const forward = await takeSamples(page);
    expect(forward.some((s) => translateXOf(s.transform) > 0)).toBe(true);
    expect(Math.max(...forward.map((s) => translateXOf(s.transform)))).toBeLessThanOrEqual(16);
    await expect(page.locator('[data-page-transition]')).toHaveCSS('transform', 'none');
    await expect(page.locator('[data-page-transition]')).toHaveCSS('opacity', '1');

    await tgPressBack(page);
    await expect(page).toHaveURL(/\/tg$/);
    await settle(page);
    const back = await takeSamples(page);
    expect(
      back.some((s) => translateXOf(s.transform) > 0),
      'Back plays the same enter',
    ).toBe(true);
  });

  test('a tap in the middle of the enter goes through', async ({ page }) => {
    await install(page, {});
    await page.goto('/tg');
    await motionReady(page);
    await card(page, 'Telegram Stars').first().click();
    await expect(page).toHaveURL(STARS);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await tgPressBack(page);
    // The home comes back from the cache at once. In ONE evaluate: wait for a frame in which the
    // page box is still moving, take the element on top at the card's centre (nothing covers it)
    // and click it there and then, so the tap provably lands mid-enter.
    const tap = await page.evaluate(async () => {
      const deadline = performance.now() + 3000;
      while (performance.now() < deadline) {
        const box = document.querySelector('[data-page-transition]');
        const card = Array.from(document.querySelectorAll('a')).find((link) =>
          (link.textContent ?? '').includes('Telegram Stars'),
        );
        const transform = box === null ? 'none' : getComputedStyle(box).transform;
        if (location.pathname === '/tg' && card !== undefined && transform !== 'none') {
          const rect = card.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          const onCard = hit !== null && card.contains(hit);
          if (hit instanceof HTMLElement) hit.click();
          return { transform, onCard };
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return null;
    });
    expect(tap, 'the home was still entering when the tap was made').not.toBeNull();
    expect(tap?.transform).not.toBe('none');
    expect(tap?.onCard, 'nothing covers the card mid-enter').toBe(true);
    await expect(page).toHaveURL(STARS);
  });

  test('the tab bar stays pinned to the bottom while the page enters', async ({ page }) => {
    await openAccount(page, '/tg/history');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await motionReady(page);
    const nav = page.getByRole('navigation', { name: 'Asosiy' });
    await nav.getByRole('link', { name: 'Bosh sahifa' }).click();
    // Measured in the page on the first frame in which the new page is still moving.
    const mid = await page.evaluate(async () => {
      const deadline = performance.now() + 3000;
      while (performance.now() < deadline) {
        const moving = document.querySelector('[data-page-transition]');
        const bar = document.querySelector('nav[aria-label="Asosiy"]');
        if (moving !== null && bar !== null && getComputedStyle(moving).transform !== 'none') {
          return {
            bottom: Math.round(bar.getBoundingClientRect().bottom),
            viewport: window.innerHeight,
            outsideMovingBox: bar.closest('[data-page-transition]') === null,
          };
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return null;
    });
    expect(mid, 'the home page entered with a transform').not.toBeNull();
    expect(mid?.bottom).toBe(mid?.viewport);
    expect(mid?.outsideMovingBox).toBe(true);
    await expect(page).toHaveURL(/\/tg$/);
  });

  test.describe('reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });

    test('home → product → order: a fade at most, never a transform', async ({ page }) => {
      await installTransitionProbe(page);
      await install(page, {});
      await page.goto('/tg');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await motionReady(page);
      await card(page, 'Telegram Stars').first().click();
      await expect(page).toHaveURL(STARS);
      await reachConfirm(page);
      await tgPressMain(page); // pay (the first press opened the sheet)
      await expect(page).toHaveURL(/\/tg\/orders\/order_1$/);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await settle(page);
      const samples = await takeSamples(page);
      expect(samples.filter((s) => s.transform !== 'none')).toEqual([]);
    });
  });
});
