import { expect, test } from '@playwright/test';
import { buyButton, confirmRecipient, openProductPage } from './product-support';

// Below 768 px the buy bar of the product page is pinned to the bottom (BottomActionBar fixed). It
// is drawn through FixedLayer into the page box's slot, outside the moving page (PageTransition)
// but still before the footer: reading and Tab order stay "page → buy bar → footer".

test('375: the pinned buy bar comes after the page and before the footer, in DOM and Tab order', async ({
  page,
}) => {
  await openProductPage(page, 'telegram-stars');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await confirmRecipient(page);
  const buy = buyButton(page, 'uz').first();
  await expect(buy).toBeEnabled();

  const order = await buy.evaluate((button) => {
    const main = document.querySelector('main');
    const footer = document.querySelector('footer');
    const bar = button.closest('[data-fixed-bar]');
    if (main === null || footer === null || bar === null) return null;
    return {
      afterMain: Boolean(main.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING),
      beforeFooter: Boolean(bar.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING),
      inSlot: bar.parentElement?.hasAttribute('data-fixed-slot') ?? false,
      outsideMovingBox: bar.closest('[data-page-transition]') === null,
    };
  });
  expect(order).toEqual({
    afterMain: true,
    beforeFooter: true,
    inSlot: true,
    outsideMovingBox: true,
  });

  // Tab from the top: the buy button is reached before any link of the footer.
  await page.locator('body').focus();
  let buyAt = -1;
  let footerAt = -1;
  for (let step = 0; step < 120 && footerAt === -1; step += 1) {
    await page.keyboard.press('Tab');
    const where = await page.evaluate(() => {
      const element = document.activeElement;
      if (element === null) return 'none';
      if (element.closest('footer') !== null) return 'footer';
      if (element.closest('[data-fixed-bar]') !== null) return 'bar';
      return 'other';
    });
    if (where === 'bar' && buyAt === -1) buyAt = step;
    if (where === 'footer') footerAt = step;
  }
  expect(buyAt, 'the buy button is a Tab stop').toBeGreaterThanOrEqual(0);
  expect(footerAt, 'the footer is reached').toBeGreaterThan(buyAt);
});
