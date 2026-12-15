import { expect, test } from '@playwright/test';
import { TOKEN } from '../fixtures/product';
import { GAME_ID, GAME_NICK, GAME_SLUG } from '../fixtures/product-game';
import { tgPressMain } from '../fixtures/telegram';
import { TEXT, mainButton, openProduct } from './product-support';
import { axeViolations, overflow } from './support';

// The one browser journey of a game product (Mobile Legends in the Mini App): from a pasted account
// to the confirmation sheet. The form's states are component tests (ProductScreen.game.test.tsx).

const t = TEXT.uz.store.product;

test('Mobile Legends: paste the account, confirm the player, pick a package, reach checkout', async ({
  page,
}) => {
  const api = await openProduct(page, GAME_SLUG);
  const userId = page.getByRole('textbox', { name: TEXT.uz.fields.userId });
  const zone = page.getByRole('textbox', { name: TEXT.uz.fields.zone });
  await expect(userId).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await axeViolations(page)).toEqual([]);

  // A real clipboard paste into the first field fills both.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('12345678 (1234)'));
  await userId.click();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(userId).toHaveValue('12345678');
  await expect(zone).toHaveValue('1234');

  await page.getByRole('button', { name: t.recipient.check, exact: true }).click();
  await expect(page.getByText(GAME_NICK)).toBeVisible();
  await expect(page.getByText('ID 12345678 (1234)')).toBeVisible();
  expect(api.recipientBodies).toEqual([
    { productId: GAME_ID, input: { playerId: '12345678', zone: '1234' } },
  ]);
  await page.getByRole('button', { name: t.recipient.confirm, exact: true }).click();

  // Diamonds first, though the weekly pass is first in the catalog.
  const tabs = page.getByRole('radiogroup', { name: t.sku.tabs });
  await expect(tabs.getByRole('radio')).toHaveText([t.tabs.diamonds, t.tabs.passes]);
  await tabs.getByRole('radio', { name: t.tabs.passes }).click();
  await page.getByRole('radio', { name: /Haftalik olmos/ }).click();
  await expect
    .poll(() => api.quoteBodies)
    .toEqual([{ productId: GAME_ID, skuId: 'wdp', recipientToken: TOKEN }]);
  await expect
    .poll(() => mainButton(page))
    .toMatchObject({ enabled: true, text: expect.stringMatching(/21.900\s*so‘m/) });

  await tgPressMain(page);
  const sheet = page.getByRole('dialog', { name: TEXT.uz.store.checkout.confirm.title });
  await expect(sheet).toContainText('Mobile Legends · Haftalik olmos');
  await expect(sheet).toContainText(`${GAME_NICK} · ID 12345678 (1234)`);
});
