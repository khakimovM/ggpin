import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, seedMock, shotPath, type ThemeName } from './support/mock';

// Store banners on the mock API (docs/04 «Bannerlar», docs/09 «Marketing»): create → appears in
// the list, edit, switch off, delete, SUPPORT read-only, and axe in both themes.

const REASON = 'Yangi yil aksiyasi uchun banner';

/** Every finite CSS transition/animation finished, so axe never reads a half-faded frame. */
async function settle(page: Page) {
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.race([
      Promise.all(finite.map((animation) => animation.finished.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  });
}

async function seriousViolations(page: Page): Promise<string[]> {
  await settle(page);
  const result = await new AxeBuilder({ page }).analyze();
  return result.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(' | ')}`,
    );
}

const table = (page: Page) => page.getByRole('table', { name: 'Bannerlar' });
const row = (page: Page, title: string) => table(page).getByRole('row').filter({ hasText: title });

test('OWNER creates, edits, switches off and deletes a banner', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'OWNER' });
  await page.goto('/banners');
  await expect(page.getByRole('heading', { level: 1, name: 'Bannerlar' })).toBeVisible();
  await expect(row(page, 'Do‘stlaringizni taklif qiling')).toBeVisible();

  await page.getByRole('button', { name: 'Yangi banner' }).click();
  const create = page.getByRole('dialog', { name: 'Yangi banner' });
  await create.getByRole('textbox', { name: 'Sarlavha (o‘zbekcha)' }).fill('Qishki chegirma');
  await create.getByRole('textbox', { name: 'Sarlavha (ruscha)' }).fill('Зимняя скидка');
  await create.getByRole('textbox', { name: 'Tugma matni (o‘zbekcha)' }).fill('Ko‘rish');
  await create.getByRole('textbox', { name: 'Tugma matni (ruscha)' }).fill('Смотреть');
  const href = create.getByRole('textbox', { name: 'Tugma havolasi' });
  await href.fill('http://example.com');
  await href.blur();
  await expect(create.getByText(/Boshqa saytlarga havola qo‘yib bo‘lmaydi/)).toBeVisible();
  // Audit M-1: a look-alike of the brand's domain is refused inline too.
  await href.fill('https://ggpin.uz.evil.com/');
  await href.blur();
  await expect(href).toHaveAttribute('aria-invalid', 'true');
  await href.fill('/store/products/telegram-stars');
  await create.getByText('Sariq (aksent)').click();
  await create.getByText('Chaqmoq').click();
  const preview = create.getByRole('region', { name: 'Saytdagi ko‘rinishi' });
  await expect(preview.getByText('Qishki chegirma')).toBeVisible();
  await preview.getByRole('radio', { name: 'Ruscha' }).click();
  await expect(preview.getByText('Зимняя скидка')).toBeVisible();
  await create.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
  await create.getByRole('button', { name: 'Saqlash' }).click();
  await expect(create).toBeHidden();
  await expect(row(page, 'Qishki chegirma')).toContainText('/store/products/telegram-stars');
  await expect(row(page, 'Qishki chegirma')).toContainText('Faol');

  await page.getByRole('button', { name: 'Tahrirlash: «Qishki chegirma»' }).click();
  const edit = page.getByRole('dialog', { name: 'Bannerni tahrirlash' });
  await edit.getByRole('textbox', { name: 'Sarlavha (o‘zbekcha)' }).fill('Qishki katta chegirma');
  await edit.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
  await edit.getByRole('button', { name: 'Saqlash' }).click();
  await expect(edit).toBeHidden();
  await expect(row(page, 'Qishki katta chegirma')).toBeVisible();

  await page.getByRole('button', { name: 'O‘chirib qo‘yish: «Qishki katta chegirma»' }).click();
  const off = page.getByRole('dialog', { name: 'Bannerni o‘chirib qo‘yish' });
  await off.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
  await off.getByRole('button', { name: 'O‘chirib qo‘yish' }).click();
  await expect(off).toBeHidden();
  await expect(row(page, 'Qishki katta chegirma')).toContainText('O‘chirilgan');

  await page.getByRole('button', { name: 'O‘chirish: «Qishki katta chegirma»' }).click();
  const remove = page.getByRole('dialog', { name: 'Bannerni o‘chirish' });
  await remove.getByRole('textbox', { name: /Sabab/ }).fill(REASON);
  await remove.getByRole('button', { name: 'O‘chirish' }).click();
  await expect(remove).toBeHidden();
  await expect(row(page, 'Qishki katta chegirma')).toHaveCount(0);
});

test('SUPPORT reads the banners without any write button', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'SUPPORT' });
  await page.goto('/banners');
  await expect(row(page, 'Do‘stlaringizni taklif qiling')).toBeVisible();
  await expect(page.getByText(/Faqat ko‘rish: bannerlarni faqat OWNER/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Yangi banner|Tahrirlash|Yoqish|O‘chirish/ }),
  ).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Admin menyu' });
  await expect(nav.getByRole('link', { name: 'Bannerlar' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

for (const theme of ['light', 'dark'] satisfies ThemeName[]) {
  test(`axe, ${theme} theme: the list and the editor`, async ({ page }, testInfo) => {
    await chooseTheme(page, theme);
    await seedMock(page, { signedIn: true, role: 'OWNER' });
    await page.goto('/banners');
    await expect(row(page, 'Do‘stlaringizni taklif qiling')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await page.screenshot({ path: shotPath(`banners-${testInfo.project.name}-${theme}`) });

    await page.getByRole('button', { name: /^Tahrirlash: «Telegram Premium/ }).click();
    const edit = page.getByRole('dialog', { name: 'Bannerni tahrirlash' });
    await expect(edit.getByRole('region', { name: 'Saytdagi ko‘rinishi' })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await page.screenshot({
      path: shotPath(`banners-edit-${testInfo.project.name}-${theme}`),
      fullPage: true,
    });
  });
}
