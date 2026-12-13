import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { chooseTheme, seedMock, shotPath, type ThemeName } from './support/mock';

async function seriousViolations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).analyze();
  return result.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(' | ')}`,
    );
}

const panel = (page: Page) => page.getByRole('region', { name: 'Foydalanuvchilar statistikasi' });

// The dashboard's users block on the mock API: the tiles, the change against the previous window,
// the growth chart (7 / 30 days), the "today" hint and the empty state; axe in both themes.
for (const theme of ['light', 'dark'] as ThemeName[]) {
  test.describe(`dashboard users panel, ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await chooseTheme(page, theme);
    });

    test('week and month: tiles, change and the growth chart', async ({ page }, testInfo) => {
      await seedMock(page, { signedIn: true, role: 'OWNER' });
      await page.goto('/dashboard?period=week');
      const users = panel(page);
      await expect(users).toBeVisible();
      for (const label of [
        'Jami foydalanuvchilar',
        'Yangi foydalanuvchilar',
        'Xarid qilganlar',
        'Hisobni to‘ldirganlar',
      ]) {
        await expect(users.getByText(label, { exact: true })).toBeVisible();
      }
      await expect(users.getByText(/oldingi davrdan \d+% ko‘p/)).toBeVisible();
      await expect(users.getByRole('img', { name: /^Foydalanuvchilar o‘sishi/ })).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      await users.screenshot({
        path: shotPath(`users-growth-week-${testInfo.project.name}-${theme}`),
      });

      await page.goto('/dashboard?period=month');
      await expect(
        panel(page).getByRole('img', { name: /^Foydalanuvchilar o‘sishi/ }),
      ).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('today: the hint instead of a chart', async ({ page }) => {
      await seedMock(page, { signedIn: true, role: 'OPERATOR' });
      await page.goto('/dashboard?period=today');
      const users = panel(page);
      await expect(
        users.getByText('Kunlik grafik uchun «7 kun» yoki «30 kun»ni tanlang'),
      ).toBeVisible();
      await expect(users.getByRole('img')).toHaveCount(0);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('empty shop: zeros and the no-data text', async ({ page }) => {
      await seedMock(page, { signedIn: true, role: 'OWNER', scenario: 'empty' });
      await page.goto('/dashboard?period=week');
      const users = panel(page);
      await expect(users.getByText('Bu davr uchun maʼlumot yo‘q')).toBeVisible();
      await expect(users.getByRole('img')).toHaveCount(0);
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}
