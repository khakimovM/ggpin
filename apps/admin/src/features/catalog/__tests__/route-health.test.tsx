// The supplier of a route is not ready (BuyPin off, readonly, down, or no worker publishing): the
// switch-on dialogs say so, and do not refuse (adapter:health:BUYPIN, docs/04 route `health`).
import { fireEvent, screen } from '@testing-library/react';
import type { AdminProductDetailResponse } from '@repo/shared';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { getProduct } from '../../../lib/api/reads';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { PRODUCTS, productDetailFixture } from '../../../lib/api/mock/fixtures-catalog';
import { renderAdmin } from '../../../test/render';
import { ProductActiveDialog } from '../ProductActiveDialog';
import { ProductEditForm } from '../ProductEditForm';
import { RouteEditDialog } from '../RouteEditDialog';
import { routeHealthWarns } from '../route-health';

vi.mock('../../../lib/api/reads', () => ({ getProduct: vi.fn() }));

afterEach(() => {
  vi.mocked(getProduct).mockReset();
  window.sessionStorage.clear();
});

type Route = AdminProductDetailResponse['routes'][number];
type Health = Route['health'];

const base = productDetailFixture(PRODUCTS[2]?.id ?? '');
const first = base?.routes[0];
if (base === undefined || first === undefined) throw new Error('fixture');
const detail: AdminProductDetailResponse = base;
const buypin = (health: Health, isEnabled: boolean): Route => ({
  ...first,
  adapter: 'BUYPIN',
  health,
  isEnabled,
  healthCheckedAt: null,
});
const WARNING = /Yetkazib beruvchi tayyor emas/;

const owner = (ui: ReactNode) =>
  renderAdmin(
    <AdminContext.Provider value={meFixture('OWNER', new Date('2026-12-18T09:00:00Z'))}>
      {ui}
    </AdminContext.Provider>,
  );

describe('routeHealthWarns', () => {
  it.each<readonly [string, Health, boolean]>([
    ['BUYPIN', 'OK', false],
    ['BUYPIN', 'DEGRADED', true],
    ['BUYPIN', 'DOWN', true],
    ['BUYPIN', 'UNKNOWN', true],
    ['FRAGMENT', 'UNKNOWN', false],
    ['FRAGMENT', 'DOWN', true],
  ])('%s %s: %s', (adapter, health, warns) => {
    expect(routeHealthWarns({ ...first, adapter, health })).toBe(warns);
  });
});

describe('switching a BUYPIN route on', { timeout: 30_000 }, () => {
  it.each<readonly [Health, boolean]>([
    ['DOWN', true],
    ['DEGRADED', true],
    ['UNKNOWN', true],
    ['OK', false],
  ])('%s: warned %s, the save stays possible', (health, warned) => {
    const route = buypin(health, false);
    owner(
      <RouteEditDialog
        product={{ ...detail, routes: [route] }}
        route={route}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(WARNING)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    const shown = screen.queryAllByText(WARNING);
    expect(shown).toHaveLength(warned ? 1 : 0);
    if (warned) expect(shown[0]?.textContent).toContain('BUYPIN — ');
    fireEvent.change(screen.getByRole('textbox', { name: /Sabab/ }), {
      target: { value: 'Sotuvni boshlaymiz' },
    });
    expect(screen.getByRole('button', { name: 'Saqlash' })).toBeEnabled();
  });

  it('an enabled route whose priority changes is not warned again', () => {
    const route = buypin('DOWN', true);
    owner(
      <RouteEditDialog
        product={{ ...detail, routes: [route] }}
        route={route}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});

describe('switching a product on', { timeout: 30_000 }, () => {
  const row = { ...PRODUCTS[2], isActive: false };
  if (PRODUCTS[2] === undefined) throw new Error('fixture');

  it('from the list: reads the routes and warns about an enabled BUYPIN that is DOWN', async () => {
    vi.mocked(getProduct).mockResolvedValue({
      ...detail,
      isActive: false,
      routes: [buypin('DOWN', true), buypin('OK', false)],
    });
    owner(<ProductActiveDialog product={{ ...detail, ...row }} open onOpenChange={vi.fn()} />);
    expect(await screen.findByText(WARNING)).toHaveTextContent('BUYPIN — Ishlamayapti');
    expect(getProduct).toHaveBeenCalledWith(detail.id, expect.anything());
  });

  it('from the list: says the check runs while the routes are read', async () => {
    let answer: (value: AdminProductDetailResponse) => void = () => undefined;
    vi.mocked(getProduct).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    owner(<ProductActiveDialog product={{ ...detail, ...row }} open onOpenChange={vi.fn()} />);
    expect(await screen.findByText(/holati tekshirilmoqda/)).toBeInTheDocument();
    answer({ ...detail, routes: [buypin('DOWN', true)] });
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
    expect(screen.queryByText(/holati tekshirilmoqda/)).toBeNull();
  });

  it('from the list: a ready supplier, no warning', async () => {
    vi.mocked(getProduct).mockResolvedValue({ ...detail, routes: [buypin('OK', true)] });
    owner(<ProductActiveDialog product={{ ...detail, ...row }} open onOpenChange={vi.fn()} />);
    await vi.waitFor(() => expect(getProduct).toHaveBeenCalled());
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('switching off reads nothing and warns about nothing', () => {
    owner(
      <ProductActiveDialog
        product={{ ...detail, ...row, isActive: true }}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(getProduct).not.toHaveBeenCalled();
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('from the editor: the save dialog warns about a readonly (DEGRADED) BUYPIN', () => {
    owner(
      <ProductEditForm
        product={{ ...detail, isActive: false, routes: [buypin('DEGRADED', true)] }}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Katalogda faol' }));
    fireEvent.click(screen.getByRole('button', { name: /Saqlash/ }));
    expect(screen.getByText(WARNING)).toHaveTextContent('BUYPIN — Sekinlashgan');
  });
});
