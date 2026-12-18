import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, seedMock, shotPath, typeStepUpCode, type ThemeName } from './support/mock';

// «Kursni tasdiqlash» on the mock API, 375 / 768 / 1440 px, both themes. The mock's rates were
// written at 14:08 Tashkent time, so the page clock decides whether they are fresh or stale.
const REASON = 'TON bozorda keskin oshdi, birjada tekshirildi';
const at = (time: string) => new Date(`2026-11-17T${time}Z`);
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const theme of ['light', 'dark'] as const satisfies readonly ThemeName[]) {
  for (const width of [null, 375]) {
    const where = width === null ? 'the project width' : `${String(width)} px`;
    test(`a stale TON rate is confirmed with a code, ${where}, ${theme}`, async ({
      page,
    }, testInfo) => {
      if (width !== null) await page.setViewportSize({ width, height: 812 });
      await page.clock.install({ time: at('09:45:00') });
      await chooseTheme(page, theme);
      await seedMock(page, { signedIn: true, role: 'OWNER' });
      await page.goto('/pricing');
      const name = `fx-confirm-${testInfo.project.name}-${String(width ?? 'full')}-${theme}`;
      await expect(page.getByText(/Narxlar hozir o‘chiq, sotuv to‘xtagan/)).toBeVisible();
      expect(await fits(page)).toBe(true);
      await page.screenshot({ path: shotPath(`${name}-page`) });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      // Keyboard: the button opens the dialog, Escape closes it and gives the focus back.
      const open = page.getByRole('button', { name: 'Kursni tasdiqlash: TON/USDT' });
      const dialog = page.getByRole('dialog', { name: 'Kursni tasdiqlash: TON/USDT' });
      await open.focus();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(open).toBeFocused();
      await open.click();

      await dialog.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
      await dialog.getByRole('textbox', { name: /Yangi kurs/ }).fill('4,1');
      await dialog.getByRole('textbox', { name: /Kursni qayta/ }).fill('4,1');
      await expect(dialog.getByText(/10% dan ko‘p farq qiladi/)).toBeVisible();
      const save = dialog.getByRole('button', { name: 'Tasdiqlash', exact: true });
      await save.click();
      await typeStepUpCode(page, dialog);
      await expect(save).toBeEnabled();
      const box = await dialog.boundingBox();
      const viewport = page.viewportSize();
      if (box === null || viewport === null) throw new Error('no dialog box');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      await page.screenshot({ path: shotPath(`${name}-dialog`) });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      await save.click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText('TON/USDT: 4.1')).toBeVisible();
      // TON is confirmed; USDT/UZS is still old and still stops everything.
      await expect(page.getByText(/USDT\/UZS kursi 30 daqiqadan eski/)).toBeVisible();
      await page.screenshot({ path: shotPath(`${name}-after`) });
    });
  }
}

test('fresh rates: no warning line; a small change needs no code', async ({ page }) => {
  await page.clock.install({ time: at('09:12:00') });
  await seedMock(page, { signedIn: true, role: 'OWNER' });
  await page.goto('/pricing');
  await expect(page.getByText('Yangi', { exact: true })).toHaveCount(3);
  await expect(page.getByText(/Narxlar hozir o‘chiq/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Kursni tasdiqlash: TON/USDT' }).click();
  const dialog = page.getByRole('dialog', { name: 'Kursni tasdiqlash: TON/USDT' });
  await dialog.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
  await dialog.getByRole('textbox', { name: /Yangi kurs/ }).fill('3.5');
  await dialog.getByRole('textbox', { name: /Kursni qayta/ }).fill('3.5');
  await dialog.getByRole('button', { name: 'Tasdiqlash', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('TON/USDT: 3.5')).toBeVisible();
});

test('OPERATOR sees the rates and the warning, not the button', async ({ page }) => {
  await page.clock.install({ time: at('09:45:00') });
  await seedMock(page, { signedIn: true, role: 'OPERATOR' });
  await page.goto('/pricing');
  await expect(page.getByText(/Egaga xabar bering/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Kursni tasdiqlash/ })).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const satisfies readonly ThemeName[]) {
  for (const width of [null, 375]) {
    const where = width === null ? 'the project width' : `${String(width)} px`;
    test(`the TON jump limit is raised with a code, ${where}, ${theme}`, async ({
      page,
    }, testInfo) => {
      if (width !== null) await page.setViewportSize({ width, height: 812 });
      await page.clock.install({ time: at('09:12:00') });
      await chooseTheme(page, theme);
      await seedMock(page, { signedIn: true, role: 'OWNER' });
      await page.goto('/pricing');
      const name = `fx-limit-${testInfo.project.name}-${String(width ?? 'full')}-${theme}`;
      const card = page.getByRole('listitem').filter({ hasText: 'TON/USDT' }).first();
      await expect(card).toContainText('Sakrash chegarasi20%');
      await expect(card).toContainText('Qabul qilinadi2.76 – 4.14');
      expect(await fits(page)).toBe(true);
      await page.screenshot({ path: shotPath(`${name}-page`) });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      const open = page.getByRole('button', { name: 'Chegarani o‘zgartirish' });
      const dialog = page.getByRole('dialog', { name: 'TON kursining sakrash chegarasi' });
      await open.click();
      await dialog.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
      await dialog.getByRole('textbox', { name: /Yangi chegara/ }).fill('30');
      await typeStepUpCode(page, dialog);
      const save = dialog.getByRole('button', { name: 'Saqlash', exact: true });
      await expect(save).toBeEnabled();
      const box = await dialog.boundingBox();
      const viewport = page.viewportSize();
      if (box === null || viewport === null) throw new Error('no dialog box');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      await page.screenshot({ path: shotPath(`${name}-dialog`) });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      await save.click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText('Chegara: 20% → 30%')).toBeVisible();
      await expect(card).toContainText('Sakrash chegarasi30%');
    });
  }
}

test('the limit is lowered without a code', async ({ page }) => {
  await page.clock.install({ time: at('09:12:00') });
  await seedMock(page, { signedIn: true, role: 'OWNER' });
  await page.goto('/pricing');
  await page.getByRole('button', { name: 'Chegarani o‘zgartirish' }).click();
  const dialog = page.getByRole('dialog', { name: 'TON kursining sakrash chegarasi' });
  await dialog.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
  await dialog.getByRole('textbox', { name: /Yangi chegara/ }).fill('12,5');
  await expect(dialog.getByRole('button', { name: 'Kodni olish' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Saqlash', exact: true }).click();
  await expect(page.getByText('Chegara: 20% → 12,5%')).toBeVisible();
});

test('OPERATOR sees the guard figures without the limit button', async ({ page }) => {
  await page.clock.install({ time: at('09:12:00') });
  await seedMock(page, { signedIn: true, role: 'OPERATOR' });
  await page.goto('/pricing');
  await expect(page.getByText('Qabul qilinadi').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chegarani o‘zgartirish' })).toHaveCount(0);
});
