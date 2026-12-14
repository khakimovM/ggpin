import { expect, test, type Page } from '@playwright/test';
import { motionReady } from '../support/motion-ready';
import { account, openAccount } from './account-support';
import { axeViolations } from './support';

// The Mini App tab bar (owner's fix of 2026-12-14): the active pill covers the whole tab, and when
// another tab is chosen it glides there (a shared layout animation); reduced motion: no glide.

const PILL = '[data-tab-pill]';

const navOf = (page: Page) => page.getByRole('navigation', { name: account('uz').nav.main });

/** Starts recording the pill's left edge on every frame, for `ms` milliseconds. */
async function recordPill(page: Page, ms: number) {
  await page.evaluate(
    ([selector, duration]) => {
      const samples: number[] = [];
      Reflect.set(window, '__pillSamples', samples);
      const end = performance.now() + duration;
      const tick = () => {
        const pill = document.querySelector(selector);
        if (pill !== null) samples.push(Math.round(pill.getBoundingClientRect().left));
        if (performance.now() < end) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [PILL, ms] as const,
  );
}

const pillSamples = (page: Page) =>
  page.evaluate(() => {
    const samples: unknown = Reflect.get(window, '__pillSamples');
    return Array.isArray(samples) ? samples.map(Number) : [];
  });

async function leftOf(page: Page, name: string) {
  const box = await navOf(page).getByRole('link', { name }).boundingBox();
  return Math.round(box?.x ?? Number.NaN);
}

test.describe('Mini App tab bar', () => {
  test('the pill covers the whole current tab', async ({ page }) => {
    await openAccount(page, '/tg/history');
    const t = account('uz').nav;
    const link = navOf(page).getByRole('link', { name: t.history });
    await expect(link).toHaveAttribute('aria-current', 'page');
    const pill = link.locator(PILL);
    await expect(pill).toHaveCount(1);
    const [pillBox, linkBox] = await Promise.all([pill.boundingBox(), link.boundingBox()]);
    expect(pillBox).not.toBeNull();
    expect(pillBox?.width).toBeCloseTo(linkBox?.width ?? 0, 0);
    expect(pillBox?.height).toBeCloseTo(linkBox?.height ?? 0, 0);
    await expect(navOf(page).locator(PILL)).toHaveCount(1);
    expect(await axeViolations(page)).toEqual([]);
  });

  test('the pill glides from the old tab to the new one', async ({ page }) => {
    await openAccount(page, '/tg/history');
    const t = account('uz').nav;
    await motionReady(page);
    const from = await leftOf(page, t.history);
    const to = await leftOf(page, t.profile);
    await recordPill(page, 1200);
    await navOf(page).getByRole('link', { name: t.profile }).click();
    await expect(page).toHaveURL(/\/tg\/profile$/);
    await expect(navOf(page).getByRole('link', { name: t.profile }).locator(PILL)).toHaveCount(1);
    await page.waitForTimeout(1300);
    const samples = await pillSamples(page);
    const between = samples.filter((x) => x > from + 2 && x < to - 2);
    expect(between.length, `pill positions: ${samples.join(',')}`).toBeGreaterThan(0);
    expect(samples.at(-1)).toBe(to);
  });

  test.describe('reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });

    test('the pill swaps without a glide', async ({ page }) => {
      await openAccount(page, '/tg/history');
      const t = account('uz').nav;
      await motionReady(page);
      const from = await leftOf(page, t.history);
      const to = await leftOf(page, t.profile);
      await recordPill(page, 1200);
      await navOf(page).getByRole('link', { name: t.profile }).click();
      await expect(page).toHaveURL(/\/tg\/profile$/);
      await page.waitForTimeout(1300);
      const samples = await pillSamples(page);
      expect(samples.filter((x) => x > from + 2 && x < to - 2)).toEqual([]);
      expect(samples.at(-1)).toBe(to);
    });
  });
});
