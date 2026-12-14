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

// The users block (moved from the dashboard to the users screen, owner 2026-12-14) on the mock
// API: tiles, the change against the previous window, the growth chart with its readout on hover
// and on focus, 7 / 30 / 90 days, the empty state, SUPPORT without it; axe in both themes.
for (const theme of ['light', 'dark'] as ThemeName[]) {
  test.describe(`users screen statistics, ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await chooseTheme(page, theme);
    });

    test('30 days by default: tiles, change, chart with a readout', async ({ page }, testInfo) => {
      await seedMock(page, { signedIn: true, role: 'OWNER' });
      await page.goto('/users');
      const users = panel(page);
      await expect(users).toBeVisible();
      await expect(users.getByRole('button', { name: '30 kun' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      for (const label of [
        'Jami foydalanuvchilar',
        'Yangi foydalanuvchilar',
        'Xarid qilganlar',
        'Hisobni to‘ldirganlar',
      ]) {
        await expect(users.getByText(label, { exact: true })).toBeVisible();
      }
      await expect(users.getByText(/oldingi davrdan \d+% ko‘p/)).toBeVisible();
      const chart = users.getByRole('group', { name: /^Foydalanuvchilar o‘sishi/ });
      await expect(chart).toBeVisible();
      const box = await chart.boundingBox();
      if (box === null) throw new Error('no box');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const tip = users.locator('[data-chart-tooltip]');
      await expect(tip).toBeVisible();
      await expect(tip).toContainText('Jami');
      await expect(tip).toContainText('Kunlik yangi');
      await expect(users.locator('[data-active]')).toHaveCount(1);
      expect(await seriousViolations(page)).toEqual([]);
      await users.screenshot({
        path: shotPath(`users-stats-hover-${testInfo.project.name}-${theme}`),
      });

      // Keyboard: focus shows the last day, arrows move.
      await page.mouse.move(0, 0);
      await chart.focus();
      await expect(tip).toContainText('17.11.2026');
      await page.keyboard.press('ArrowLeft');
      await expect(tip).toContainText('16.11.2026');

      await users.getByRole('button', { name: '7 kun' }).click();
      await expect(page).toHaveURL(/stats=week/);
      await expect(users.getByRole('img', { name: /^Foydalanuvchilar o‘sishi/ })).toBeVisible();
      await users.getByRole('button', { name: '90 kun' }).click();
      await expect(page).toHaveURL(/stats=quarter/);
      await expect(users.getByRole('img', { name: /^Foydalanuvchilar o‘sishi/ })).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('empty shop: zeros and the no-data text', async ({ page }) => {
      await seedMock(page, { signedIn: true, role: 'OWNER', scenario: 'empty' });
      await page.goto('/users');
      const users = panel(page);
      await expect(users.getByText('Bu davr uchun maʼlumot yo‘q')).toBeVisible();
      await expect(users.getByRole('img')).toHaveCount(0);
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}

test('the dashboard no longer has the users block (its KPI card stays)', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'OWNER' });
  await page.goto('/dashboard');
  await expect(page.getByText('Yangi foydalanuvchilar').first()).toBeVisible();
  await expect(page.getByRole('img', { name: 'Aylanma va foyda' })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByText('Foydalanuvchilar statistikasi')).toHaveCount(0);
  await expect(page.getByRole('img', { name: /^Foydalanuvchilar o‘sishi/ })).toHaveCount(0);
});

test('SUPPORT sees the users list without the statistics', async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'SUPPORT' });
  await page.goto('/users');
  await expect(page.getByText('@sardor_r')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});
