import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { chooseTheme, seedMock, shotPath, typeStepUpCode } from './support/mock';

// «Ustamani hammaga qo‘llash» on the mock API: one markup for every formula package of PUBG
// Mobile (one of its packages has a fixed price), on the desktop widths and on a 375 px phone.
const PUBG = '/products/mkprod000003';
const REASON = 'O‘yinlar ustamasi 10 foiz';

for (const width of [null, 375]) {
  const where = width === null ? 'the project width' : `${String(width)} px`;
  test(`one markup for every formula package, ${where}`, async ({ page }, testInfo) => {
    if (width !== null) await page.setViewportSize({ width, height: 812 });
    await chooseTheme(page, 'light');
    await seedMock(page, { signedIn: true, role: 'OWNER' });
    await page.goto(PUBG);
    const open = page.getByRole('button', { name: 'Ustamani hammaga qo‘llash' });
    await expect(open).toBeVisible();
    const fits = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      );
    expect(await fits()).toBe(true);
    await open.click();

    const dialog = page.getByRole('dialog', { name: 'Barcha paketlar ustamasi' });
    await dialog.getByRole('textbox', { name: 'Yangi ustama' }).fill('7,5');
    await expect(dialog.getByText(/→ 7,5%: \d+ ta paket/).first()).toBeVisible();
    await expect(dialog.getByText(/Qatʼiy narxli 1 ta paket o‘zgarmaydi/)).toBeVisible();
    await dialog.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
    const save = dialog.getByRole('button', { name: 'Qo‘llash' });
    await dialog
      .getByRole('checkbox', { name: /ta paket narxi o‘zgarishini tasdiqlayman/ })
      .check();
    await expect(save).toBeDisabled();
    await typeStepUpCode(page, dialog);
    await expect(save).toBeEnabled();
    const box = await dialog.boundingBox();
    const viewport = page.viewportSize();
    if (box === null || viewport === null) throw new Error('no dialog box');
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    const name = `markup-all-${testInfo.project.name}-${String(width ?? 'full')}`;
    await page.screenshot({ path: shotPath(name) });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/PUBG Mobile: \d+ ta paket, ustama 7,5%/)).toBeVisible();
    const table = page.getByRole('table', { name: 'SKUʼlar' });
    await expect(table.getByText('7,5%', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: shotPath(`${name}-after`) });
  });
}

test('OPERATOR does not see the button', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'OPERATOR' });
  await page.goto(PUBG);
  await expect(page.getByRole('heading', { level: 1, name: 'PUBG Mobile' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ustamani hammaga qo‘llash' })).toHaveCount(0);
});
