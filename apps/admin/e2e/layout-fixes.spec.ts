import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { chooseTheme, seedMock, shotPath, type ThemeName } from './support/mock';

// The owner's 2026-12-14 layout list: sidebar fit, dropdowns, order timeline + attempts, dialog
// and drawer scroll, tabs overflow, sticky cards under the header, the credit user picker.

async function serious(page: Page, include?: string): Promise<string[]> {
  const builder = new AxeBuilder({ page });
  const result = await (include === undefined ? builder : builder.include(include)).analyze();
  return result.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target).join(' | ')}`,
    );
}

/** Elements inside `root` (itself included) that really scroll vertically. */
async function verticalScrollers(root: Locator): Promise<number> {
  return root.evaluate((element) => {
    const all = [element, ...Array.from(element.querySelectorAll('*'))];
    return all.filter((node) => {
      const style = getComputedStyle(node);
      return (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        node.scrollHeight > node.clientHeight + 1
      );
    }).length;
  });
}

test.beforeEach(async ({ page }) => {
  await seedMock(page, { signedIn: true, role: 'OWNER' });
});

test('a short window folds the menu groups; the menu never scrolls; the choice is kept', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto('/payments');
  const nav = page.getByRole('navigation', { name: 'Admin menyu' });
  const catalog = nav.getByRole('button', { name: 'Katalog' });
  await expect(catalog).toHaveAttribute('aria-expanded', 'false');
  // The current page's group stays open.
  await expect(nav.getByRole('button', { name: 'Moliya' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(nav.getByRole('link', { name: 'To‘lovlar' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Mahsulotlar' })).toBeHidden();
  expect(await verticalScrollers(nav)).toBe(0);

  await catalog.focus();
  await page.keyboard.press('Enter');
  await expect(catalog).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'Mahsulotlar' })).toBeVisible();
  await page.reload();
  await expect(nav.getByRole('button', { name: 'Katalog' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(await verticalScrollers(nav)).toBe(0);
  await page.screenshot({ path: shotPath(`fix1214-sidebar-700-${testInfo.project.name}`) });
});

test('the full menu fits a 900px window without a scroll', async ({ page }) => {
  await page.goto('/dashboard');
  const nav = page.getByRole('navigation', { name: 'Admin menyu' });
  await expect(nav.getByRole('link')).toHaveCount(15);
  expect(await verticalScrollers(nav)).toBe(0);
});

for (const theme of ['light', 'dark'] as ThemeName[]) {
  test(`the date filter is a listbox dropdown driven by the keyboard (${theme})`, async ({
    page,
  }, testInfo) => {
    await chooseTheme(page, theme);
    await page.goto('/orders');
    const date = page.getByRole('combobox', { name: 'Sana' });
    await expect(date).toHaveText(/Hammasi/);
    await date.focus();
    await page.keyboard.press('Enter');
    const list = page.getByRole('listbox');
    await expect(list).toBeVisible();
    await expect(list.getByRole('option')).toHaveCount(4);
    await page.screenshot({ path: shotPath(`fix1214-select-${testInfo.project.name}-${theme}`) });
    // While open the listbox is modal (the page behind is aria-hidden and inert, the Radix select
    // pattern): the list itself is checked now, the whole page after it closes.
    expect(await serious(page, '[role="listbox"]')).toEqual([]);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(list).toBeHidden();
    await expect(date).toHaveText(/Bugun/);
    await expect(date).toBeFocused();
    await expect(page).toHaveURL(/date=today/);
    expect(await serious(page)).toEqual([]);
  });
}

test('a delivered order: the last step is a check; the attempts fit and expand', async ({
  page,
}, testInfo) => {
  await page.goto('/orders/mkord000001');
  const timeline = page.getByRole('list', { name: 'Timeline' });
  await expect(timeline.locator('li').last()).toHaveAttribute('data-state', 'done');
  await expect(timeline.locator('[aria-current="step"]')).toHaveCount(0);

  const attempts = page.getByRole('table', { name: 'Bajarish urinishlari' });
  await expect(attempts.getByText('f06587bf0b…5d1ea4')).toBeVisible();
  const fits = await attempts.evaluate((table) => {
    const card = table.parentElement;
    return card !== null && table.scrollWidth <= card.clientWidth + 1;
  });
  expect(fits).toBe(true);
  await attempts.getByRole('button', { name: /To‘liq ko‘rish/ }).click();
  await expect(
    attempts.getByText('f06587bf0b4ca4e7dc820a7c3e157308af0d1de23392b5186df57f3add5d1ea4'),
  ).toBeVisible();
  await expect(attempts.getByRole('button', { name: 'Nusxalash' })).toBeVisible();
  await page.screenshot({
    path: shotPath(`fix1214-order-${testInfo.project.name}`),
    fullPage: true,
  });
  expect(await serious(page)).toEqual([]);
});

test('the SKU dialog keeps its buttons at the bottom edge; only the body scrolls', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({
    width: testInfo.project.name === 'w1440' ? 1440 : 768,
    height: 700,
  });
  await page.goto('/products/mkprod000001?sku=mksku000006');
  await page.getByRole('button', { name: '2500 ⭐: tahrirlash' }).click();
  const dialog = page.getByRole('dialog', { name: 'SKUʼni tahrirlash' });
  await dialog.getByRole('textbox', { name: 'Ustama' }).fill('15');
  await expect(dialog.getByText('Jonli narx · saqlanmagan qiymatlar bilan')).toBeVisible();
  const box = await dialog.boundingBox();
  const save = await dialog.getByRole('button', { name: 'Saqlash' }).boundingBox();
  expect(box).not.toBeNull();
  expect(save).not.toBeNull();
  if (box === null || save === null) return;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(700);
  // The action row sits on the box's bottom edge (20px padding), nothing below it.
  expect(box.y + box.height - (save.y + save.height)).toBeLessThanOrEqual(24);
  expect(await verticalScrollers(dialog)).toBe(1);
  await page.screenshot({ path: shotPath(`fix1214-sku-dialog-${testInfo.project.name}`) });
});

test('payments: the tab row has no scroll; the review drawer has one scroll and the whole message', async ({
  page,
}, testInfo) => {
  await page.goto('/payments');
  const tabs = page.getByRole('navigation', { name: 'To‘lov bo‘limlari' });
  const tabScroll = await tabs.evaluate((nav) => nav.scrollHeight > nav.clientHeight);
  expect(tabScroll).toBe(false);

  await page.goto('/payments?review=mkrev000002');
  const drawer = page.getByRole('dialog', { name: 'To‘lov tekshiruvi' });
  const raw = drawer.locator('pre');
  await expect(raw).toBeVisible();
  const clipped = await raw.evaluate((pre) => pre.scrollHeight > pre.clientHeight + 1);
  expect(clipped).toBe(false);
  expect(await verticalScrollers(drawer)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: shotPath(`fix1214-review-drawer-${testInfo.project.name}`) });
});

test('sticky cards stay below the header', async ({ page }) => {
  // The side card is sticky from 1280px: both projects check it on a wide window.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/products/mkprod000001');
  await page.mouse.wheel(0, 1500);
  const card = page.getByText('Narx hisobi').first();
  await expect(card).toBeVisible();
  const header = await page.locator('header').first().boundingBox();
  const top = await card.boundingBox();
  if (header === null || top === null) throw new Error('no box');
  expect(top.y).toBeGreaterThanOrEqual(header.y + header.height);
});

test('credit to a user: search by Telegram ID, pick, the internal id goes out', async ({
  page,
}, testInfo) => {
  await page.goto('/payments?review=mkrev000002');
  const drawer = page.getByRole('dialog', { name: 'To‘lov tekshiruvi' });
  await drawer.getByRole('button', { name: 'Hisobga o‘tkazish' }).click();
  const dialog = page.getByRole('dialog', { name: 'Hisobga o‘tkazish' });
  await dialog.getByRole('radio', { name: 'Foydalanuvchi bo‘yicha' }).click();
  const picker = dialog.getByRole('combobox', { name: 'Foydalanuvchi' });
  await picker.fill('1187712645');
  const option = dialog.getByRole('option', { name: /Sardor/ });
  await expect(option).toBeVisible();
  await expect(option).toContainText('11******45');
  // Escape with the list open closes the list, not the dialog (PR #71 review).
  await page.keyboard.press('Escape');
  await expect(option).toBeHidden();
  await expect(dialog).toBeVisible();
  await picker.press('ArrowDown');
  await expect(option).toBeVisible();
  await page.keyboard.press('Enter');
  const chosen = dialog.getByRole('group', { name: 'Foydalanuvchi' });
  await expect(chosen).toContainText('Sardor');
  await expect(dialog.getByText('Hisoblashdan oldin')).toBeVisible();
  // The preview was asked with the internal id (the mock finds users by it only) and names it.
  await expect(dialog.getByRole('link', { name: 'mkuser000001' })).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Summani qayta kiriting' }).fill('75 000');
  await page.screenshot({ path: shotPath(`fix1214-credit-user-${testInfo.project.name}`) });
  expect(await serious(page)).toEqual([]);
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  if (box === null || viewport === null) throw new Error('no box');
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  await expect(dialog.getByRole('button', { name: 'Bekor' })).toBeInViewport();
  // Another user: the preview and the code step of the first one are gone.
  await dialog.getByRole('button', { name: 'Boshqasini tanlash' }).click();
  await expect(dialog.getByText('Hisoblashdan oldin')).toBeHidden();
  await expect(dialog.getByRole('button', { name: 'Kodni olish' })).toBeHidden();
  await expect(picker).toHaveValue('');
});
