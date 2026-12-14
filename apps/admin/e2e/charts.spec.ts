import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { chooseTheme, seedMock, shotPath, type ThemeName } from './support/mock';

async function seriousViolations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).analyze();
  return result.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(' | ')}`,
    );
}

/** Points the mouse at `fraction` of the way across a chart's hover layer. */
async function hoverAt(page: Page, layer: Locator, fraction: number): Promise<void> {
  const box = await layer.boundingBox();
  if (box === null) throw new Error('no box');
  await page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2);
}

// The owner's chart round (2026-12-14): the dashboard opens on 30 days and takes a date range;
// every chart reads out its point on hover and on keyboard focus (crosshair on the lines); the
// orders screen has its own daily chart; the FX history has a nice axis and a readout.
for (const theme of ['light', 'dark'] as ThemeName[]) {
  test.describe(`charts, ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await chooseTheme(page, theme);
      await seedMock(page, { signedIn: true, role: 'OWNER' });
    });

    test('dashboard: 30 days by default, readouts on hover and focus', async ({
      page,
    }, testInfo) => {
      await page.goto('/dashboard');
      await expect(page.getByRole('button', { name: '30 kun' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page).toHaveURL(/\/dashboard$/);
      const revenue = page.getByRole('group', { name: 'Aylanma va foyda' });
      await expect(revenue).toBeVisible();
      await hoverAt(page, revenue, 0.5);
      const tip = page.locator('[data-chart-tooltip]');
      await expect(tip).toHaveCount(1);
      await expect(tip).toContainText('Aylanma');
      await expect(tip).toContainText('Foyda');
      await expect(tip).toContainText('so‘m');
      await expect(page.locator('[data-chart-crosshair]')).toBeVisible();
      await page.screenshot({
        path: shotPath(`charts-dashboard-${testInfo.project.name}-${theme}`),
      });
      await page.mouse.move(0, 0);
      await expect(tip).toHaveCount(0);

      // Keyboard only: Tab reaches the chart and shows the last day, Home the first.
      await revenue.focus();
      await expect(tip).toContainText('17.11.2026');
      await page.keyboard.press('Home');
      await expect(tip).toContainText('19.10.2026');
      await page.keyboard.press('Escape');
      await expect(tip).toHaveCount(0);

      // Products and banks: the mark is the hit target.
      const stars = page.getByRole('listitem').filter({ hasText: 'Telegram Stars' });
      await stars.hover();
      await expect(tip).toContainText('Buyurtmalar');
      await page.mouse.move(0, 0);
      await expect(tip).toHaveCount(0);
      const humo = page
        .getByRole('list', { name: 'Bank bo‘yicha to‘ldirishlar' })
        .getByRole('listitem')
        .first();
      await humo.focus();
      await expect(tip).toContainText('HUMO');
      await expect(tip).toContainText('To‘ldirishlar');
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('dashboard: 90 days and a picked date range', async ({ page }) => {
      await page.goto('/dashboard');
      await page.getByRole('button', { name: '90 kun' }).click();
      await expect(page).toHaveURL(/period=quarter/);
      await expect(page.getByRole('group', { name: 'Aylanma va foyda' })).toBeVisible();
      await page.getByLabel('Boshlanish sanasi').fill('2026-11-01');
      await page.getByLabel('Tugash sanasi').fill('2026-11-10');
      await expect(page).toHaveURL(/period=range&from=2026-11-01&to=2026-11-10/);
      const revenue = page.getByRole('group', { name: 'Aylanma va foyda' });
      await revenue.focus();
      await expect(page.locator('[data-chart-tooltip]')).toContainText('10.11.2026');
      await page.keyboard.press('Home');
      await expect(page.locator('[data-chart-tooltip]')).toContainText('01.11.2026');
      await page.getByLabel('Boshlanish sanasi').fill('2026-11-20');
      await expect(page.getByRole('alert')).toContainText(
        'Boshlanish sanasi tugash sanasidan keyin bo‘lmasin',
      );
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('orders: the daily chart follows the date filter', async ({ page }, testInfo) => {
      await page.goto('/orders');
      const chart = page.getByRole('region', { name: 'Kunlik aylanma va foyda' });
      await expect(chart.getByText(/so‘nggi 30 kunni ko‘rsatadi/)).toBeVisible();
      const layer = chart.getByRole('group', { name: 'Aylanma va foyda' });
      await hoverAt(page, layer, 0.999);
      await expect(chart.locator('[data-chart-tooltip]')).toContainText('17.11.2026');
      await page.screenshot({ path: shotPath(`charts-orders-${testInfo.project.name}-${theme}`) });
      await page.getByRole('combobox', { name: 'Sana' }).click();
      await page.getByRole('option', { name: '7 kun' }).click();
      await expect(chart.getByText(/so‘nggi 30 kunni/)).toHaveCount(0);
      await layer.focus();
      await page.keyboard.press('Home');
      await expect(chart.locator('[data-chart-tooltip]')).toContainText('11.11.2026');
      expect(await seriousViolations(page)).toEqual([]);
    });

    test('pricing: FX history readout with time, rate and source', async ({ page }, testInfo) => {
      await page.goto('/pricing?pair=TON_USDT');
      const layer = page.getByRole('group', { name: 'TON/USDT kursi' });
      await layer.scrollIntoViewIfNeeded();
      await hoverAt(page, layer, 0.99);
      const tip = page.locator('[data-chart-tooltip]');
      await expect(tip).toContainText('Kurs');
      await expect(tip).toContainText('Manba');
      await expect(page.locator('[data-chart-crosshair]')).toBeVisible();
      await layer.screenshot({ path: shotPath(`charts-fx-${testInfo.project.name}-${theme}`) });
      expect(await seriousViolations(page)).toEqual([]);
    });
  });
}
