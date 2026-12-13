import { expect, test, type Page } from '@playwright/test';
import uz from '@repo/i18n/uz.json';
import { settle } from '../support/settle';
import { openLanding } from './landing-support';

// The landing's motion (feat/web-motion-2): the header's anchors glide to their section and stop
// below the sticky header, the FAQ answers open by height, the blocks below the fold reveal on
// scroll; and once everything has played, nothing is left hidden or half transparent. Under
// reduced motion: a jump, and no movement.

const nav = uz.site.nav;

declare global {
  interface Window {
    __scrollSamples?: number[];
  }
}

/** Records window.scrollY on every frame from now on. */
async function sampleScroll(page: Page) {
  await page.evaluate(() => {
    window.__scrollSamples = [];
    const tick = () => {
      window.__scrollSamples?.push(Math.round(window.scrollY));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** The distinct scroll positions seen between the start and the resting point. */
async function inBetween(page: Page, start: number, end: number): Promise<number[]> {
  const samples = await page.evaluate(() => window.__scrollSamples ?? []);
  return [...new Set(samples)].filter((y) => y !== start && y !== end);
}

/** Opens the mobile menu when the header shows it (375, 768) instead of the full navigation. */
async function headerLink(page: Page, name: string) {
  const menu = page.getByRole('button', { name: nav.menu });
  if (await menu.isVisible()) await menu.click();
  return page.locator('header').getByRole('link', { name, exact: true }).locator('visible=true');
}

/** Where the section's top sits in the window, and where it should (its scroll-margin-top). */
function sectionTop(page: Page, id: string) {
  return page.evaluate((target) => {
    const node = document.getElementById(target);
    if (node === null) return { top: Number.NaN, margin: Number.NaN };
    return {
      top: Math.round(node.getBoundingClientRect().top),
      margin: Math.round(Number.parseFloat(getComputedStyle(node).scrollMarginTop)),
    };
  }, id);
}

test.describe('landing motion', () => {
  test('a header anchor glides to the section, below the header, and writes the hash', async ({
    page,
  }) => {
    await openLanding(page, 'uz');
    const link = await headerLink(page, nav.how);
    await sampleScroll(page);
    await link.click();
    await expect(page).toHaveURL(/#how-it-works$/);
    await expect
      .poll(async () => {
        const { top, margin } = await sectionTop(page, 'how-it-works');
        return Math.abs(top - margin);
      })
      .toBeLessThanOrEqual(2);
    // The mobile menu the click came from is closed.
    await expect(page.locator('header nav[aria-label="' + nav.menu + '"]')).toBeHidden();
    const end = await page.evaluate(() => Math.round(window.scrollY));
    expect(await inBetween(page, 0, end), 'a glide passes through positions').not.toEqual([]);
    // Back returns to the top entry, the page is not reloaded.
    await page.goBack();
    await expect(page).not.toHaveURL(/#how-it-works$/);
  });

  test('the FAQ answer opens by height, and the keyboard still toggles it', async ({ page }) => {
    await openLanding(page, 'uz');
    const item = page.locator('#faq details').nth(1);
    await item.scrollIntoViewIfNeeded();
    await settle(page);
    const closed = await item.evaluate((node) => node.getBoundingClientRect().height);
    await page.evaluate(() => {
      window.__scrollSamples = [];
      const node = document.querySelectorAll('#faq details')[1];
      const tick = () => {
        if (node !== undefined) window.__scrollSamples?.push(node.getBoundingClientRect().height);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await item.locator('summary').click();
    await expect(item).toHaveAttribute('open', '');
    await settle(page);
    const open = await item.evaluate((node) => node.getBoundingClientRect().height);
    expect(open).toBeGreaterThan(closed + 20);
    const heights = await page.evaluate(() => window.__scrollSamples ?? []);
    expect(
      heights.filter((h) => h > closed + 1 && h < open - 1),
      'the item grows through heights in between',
    ).not.toEqual([]);
    const answer = item.locator('p');
    await expect(answer).toBeVisible();
    await expect(answer).toHaveCSS('opacity', '1');

    await item.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(item).not.toHaveAttribute('open', '');
    await page.keyboard.press('Space');
    await expect(item).toHaveAttribute('open', '');
  });

  test('blocks below the fold reveal on scroll, and nothing is left hidden after', async ({
    page,
  }) => {
    await openLanding(page, 'uz');
    // The product tiles are below the hero (it fills the first screen): they wait hidden.
    await expect(page.locator('#products [data-reveal-group]')).toHaveAttribute(
      'data-reveal-group',
      'hidden',
    );
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += 300) {
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(40);
    }
    await settle(page);
    await expect(page.locator('[data-reveal-group="hidden"]')).toHaveCount(0);
    expect(await page.locator('[data-reveal-group="in"]').count()).toBeGreaterThan(0);
    // Every revealed block at rest: fully opaque, in place (the CSS groups and the motion blocks).
    const unsettled = await page.evaluate(() =>
      [...document.querySelectorAll('[data-reveal-group] > *, #main-content [style*="opacity"]')]
        .filter((node) => {
          const style = getComputedStyle(node);
          return style.opacity !== '1' || style.transform !== 'none';
        })
        .map((node) => node.outerHTML.slice(0, 80)),
    );
    expect(unsettled).toEqual([]);
  });

  test.describe('reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });

    test('an anchor jumps, the FAQ opens at once, nothing waits hidden', async ({ page }) => {
      await openLanding(page, 'uz');
      await expect(page.locator('[data-reveal-group="hidden"]')).toHaveCount(0);
      const link = await headerLink(page, nav.faq);
      await sampleScroll(page);
      await link.click();
      await expect(page).toHaveURL(/#faq$/);
      const end = await page.evaluate(() => Math.round(window.scrollY));
      expect(end).toBeGreaterThan(0);
      expect(await inBetween(page, 0, end), 'a jump, no glide').toEqual([]);
      const { top, margin } = await sectionTop(page, 'faq');
      expect(Math.abs(top - margin)).toBeLessThanOrEqual(2);
      const transition = await page
        .locator('#faq details')
        .first()
        .evaluate((node) => getComputedStyle(node, '::details-content').transitionDuration);
      expect(transition.split(',').every((part) => Number.parseFloat(part) === 0)).toBe(true);
    });
  });
});
