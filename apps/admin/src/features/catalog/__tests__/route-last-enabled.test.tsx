// Switching off the last enabled route leaves an active product on show that nobody can buy: the
// dialog says so, and does not refuse (the switch is also the emergency brake).
import { fireEvent, screen } from '@testing-library/react';
import type { AdminProductDetailResponse } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { PRODUCTS, productDetailFixture } from '../../../lib/api/mock/fixtures-catalog';
import { renderAdmin } from '../../../test/render';
import { RouteEditDialog } from '../RouteEditDialog';

const base = productDetailFixture(PRODUCTS[0]?.id ?? '');
const first = base?.routes[0];
if (base === undefined || first === undefined) throw new Error('fixture');
const detail: AdminProductDetailResponse = base;
const route = { ...first, isEnabled: true };
const other = { ...first, id: `${first.id}-2`, isEnabled: true };

function switchOff(product: AdminProductDetailResponse) {
  renderAdmin(
    <AdminContext.Provider value={meFixture('OWNER', new Date('2026-11-24T09:00:00Z'))}>
      <RouteEditDialog product={product} route={route} open onOpenChange={vi.fn()} />
    </AdminContext.Provider>,
  );
  fireEvent.click(screen.getByRole('checkbox'));
}

describe('switching off a route', { timeout: 30_000 }, () => {
  it.each([
    ['the last one of an active product', { isActive: true, routes: [route] }, true],
    ['another one stays on', { isActive: true, routes: [route, other] }, false],
    ['the product is off', { isActive: false, routes: [route] }, false],
  ])('%s', (_name, part, warned) => {
    switchOff({ ...detail, ...part });
    expect(screen.queryAllByText(/oxirgi yoqilgan yo‘nalish/)).toHaveLength(warned ? 1 : 0);
  });
});
