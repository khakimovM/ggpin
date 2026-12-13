import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { seedMock } from './support/mock';

// Broadcasts on the mock API (docs/07 «Rassilka»): compose → save → test to myself → send →
// SENDING with progress, and axe on the list, the compose screen and the detail.

/** 5230 as the browser formats it for uz: the group separator differs between ICU builds. */
const N5230 = '5[\\s,.\\u00a0\\u202f]?230';

async function seriousViolations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).analyze();
  return result.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(' | ')}`,
    );
}

test('compose, save, test to myself, send and watch the progress', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'OWNER' });
  await page.goto('/broadcasts');
  await expect(page.getByRole('heading', { level: 1, name: 'Rassilka' })).toBeVisible();
  await expect(page.getByText('Yangi yil aksiyasi tez orada!')).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  await page.getByRole('link', { name: 'Yangi rassilka' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Yangi rassilka' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Matn (o‘zbekcha)' }).fill('Salom!\nYangi aksiya.');
  await page.getByRole('tab', { name: 'Ruscha' }).click();
  await page.getByRole('textbox', { name: 'Matn (ruscha)' }).fill('Привет!\nНовая акция.');
  await page.getByRole('textbox', { name: 'Tugma matni (o‘zbekcha)' }).fill('Ochish');
  await page.getByRole('textbox', { name: 'Tugma matni (ruscha)' }).fill('Открыть');
  await page.getByRole('textbox', { name: 'Tugma havolasi' }).fill('https://t.me/ggpin_bot');
  await page.getByRole('radio', { name: /Xarid qilganlar/ }).check();
  await expect(page.getByText(new RegExp(`^Qabul qiluvchilar: ${N5230} kishi$`))).toBeVisible();
  const preview = page.getByRole('region', { name: 'Telegram ko‘rinishi' });
  await expect(preview.getByText('Ochish')).toBeVisible();
  await expect(preview.getByText('🔕 Yangiliklarni o‘chirish')).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  await page.getByRole('button', { name: 'Saqlash' }).click();
  const save = page.getByRole('dialog', { name: 'Rassilkani yaratish' });
  await save.getByRole('button', { name: 'Saqlash' }).click();
  await expect(save).toBeHidden();
  await expect(page).toHaveURL(/\/broadcasts\/mkbcst/);
  await expect(page.getByRole('heading', { level: 1, name: 'Rassilka' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Yuborish' })).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);

  await page.getByRole('button', { name: 'O‘zimga test' }).click();
  const testDialog = page.getByRole('dialog', { name: 'O‘zimga test' });
  await testDialog.getByRole('button', { name: 'Testni yuborish' }).click();
  await expect(testDialog).toBeHidden();
  await expect(
    page.getByRole('status').filter({ hasText: 'Test yuborildi, Telegramʼingizni tekshiring' }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Yuborish' }).click();
  const send = page.getByRole('dialog', { name: 'Rassilkani yuborish' });
  await expect(
    send.getByText(
      new RegExp(`^Xabar ${N5230} kishiga yuboriladi\\. Auditoriya: Xarid qilganlar\\.$`),
    ),
  ).toBeVisible();
  await send.getByRole('button', { name: 'Yuborish' }).click();
  await expect(send).toBeHidden();
  await expect(
    page.getByText(new RegExp(`Yuborilmoqda… [\\d\\s,.\\u00a0\\u202f]+ / ${N5230}`)),
  ).toBeVisible();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rassilkani bekor qilish' })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
});

test('quiet hours refuse the send with their own text', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'OWNER', broadcastQuiet: true });
  await page.goto('/broadcasts/mkbcst000003');
  await page.getByRole('button', { name: 'O‘zimga test' }).click();
  const testDialog = page.getByRole('dialog', { name: 'O‘zimga test' });
  await testDialog.getByRole('button', { name: 'Testni yuborish' }).click();
  await expect(testDialog).toBeHidden();
  await page.getByRole('button', { name: 'Yuborish' }).click();
  const send = page.getByRole('dialog', { name: 'Rassilkani yuborish' });
  await send.getByRole('button', { name: 'Yuborish' }).click();
  await expect(send.getByRole('alert')).toContainText('oralig‘ida rassilka yuborilmaydi');
});

test('OPERATOR reads a broadcast without the write buttons', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'OPERATOR' });
  await page.goto('/broadcasts/mkbcst000003');
  await expect(
    page.getByText('Faqat ko‘rish: tahrirlash va yuborish faqat OWNER uchun.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /O‘zimga test|Yuborish|Saqlash/ })).toHaveCount(0);
  await page.goto('/broadcasts/new');
  await expect(page.getByText('Sizning rolingiz: OPERATOR')).toBeVisible();
});
