import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { MOCK_CODE, seedMock } from './support/mock';

// Broadcasts on the mock API (docs/07 «Rassilka», D-106): compose → save → test to myself →
// send with the bot code → SENDING with progress, and axe on the list, the compose screen, the
// send dialog and the detail. The preview shows no opt-out button.

/** 5230 as the browser formats it for uz: the group separator differs between ICU builds. */
const N5230 = '5[\\s,.\\u00a0\\u202f]?230';

/**
 * Every finite CSS transition/animation finished (a button turning enabled, a tile fading in):
 * axe must not read a half-transparent frame. Gives up after 3 s instead of hanging.
 */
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
  await expect(preview.getByText(/Yangiliklarni o‘chirish/)).toHaveCount(0);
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
  await expect(send.getByRole('button', { name: 'Yuborish' })).toBeDisabled();
  await send.getByRole('button', { name: 'Kodni olish' }).click();
  await send.getByRole('textbox', { name: 'Kod, 1-raqam' }).click();
  await page.keyboard.type(MOCK_CODE);
  expect(await seriousViolations(page)).toEqual([]);
  await send.getByRole('button', { name: 'Yuborish' }).click();
  await expect(send).toBeHidden();
  await expect(
    page.getByText(new RegExp(`Yuborilmoqda… [\\d\\s,.\\u00a0\\u202f]+ / ${N5230}`)),
  ).toBeVisible();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rassilkani bekor qilish' })).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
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
