import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { getDashboard } from '../../../lib/api/reads';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { dashboardFixture } from '../../../lib/api/mock/fixtures-dashboard';
import { renderAdmin } from '../../../test/render';
import { OrdersChart } from '../../orders/OrdersChart';
import { UsersStats } from '../../users/UsersStats';
import { DashboardPage } from '../DashboardPage';
import { tashkentToday } from '../dashboard-period';

vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  getDashboard: vi.fn(),
}));
const dashboard = vi.mocked(getDashboard);

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.search}</p>;
}

function screenOf(ui: ReactNode, role: 'OWNER' | 'SUPPORT' = 'OWNER', path = '/dashboard') {
  return renderAdmin(
    <MemoryRouter initialEntries={[path]}>
      <AdminContext.Provider value={meFixture(role, new Date())}>
        {ui}
        <Where />
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  dashboard.mockImplementation((query) =>
    Promise.resolve(dashboardFixture(query.period, false, undefined)),
  );
});
afterEach(() => dashboard.mockReset());

describe('dashboard period', () => {
  it('opens on 30 days: the pill, the query and the 30-day chart', async () => {
    screenOf(<DashboardPage />);
    expect(screen.getByRole('button', { name: '30 kun' })).toHaveAttribute('aria-pressed', 'true');
    await screen.findByRole('img', { name: 'Aylanma va foyda' });
    expect(dashboard).toHaveBeenCalledWith({ period: 'month' }, expect.anything());
    // The users block moved to the users screen.
    expect(screen.queryByText('Foydalanuvchilar statistikasi')).toBeNull();
    expect(screen.getByText('Yangi foydalanuvchilar')).toBeInTheDocument();
  });

  it('keeps "today" from the link', async () => {
    screenOf(<DashboardPage />, 'OWNER', '/dashboard?period=today');
    await screen.findByText('Kunlik grafik uchun kamida 2 kunlik davrni tanlang');
    expect(dashboard).toHaveBeenCalledWith({ period: 'today' }, expect.anything());
  });

  it('90 days and a picked range go to the API as a range', async () => {
    screenOf(<DashboardPage />);
    fireEvent.click(screen.getByRole('button', { name: '90 kun' }));
    await waitFor(() =>
      expect(dashboard).toHaveBeenLastCalledWith(
        expect.objectContaining({ period: 'range' }),
        expect.anything(),
      ),
    );
    expect(screen.getByTestId('where')).toHaveTextContent('?period=quarter');
    const today = tashkentToday(new Date());
    fireEvent.change(screen.getByLabelText('Boshlanish sanasi'), {
      target: { value: '2026-11-01' },
    });
    expect(screen.getByTestId('where')).toHaveTextContent(
      `?period=range&from=2026-11-01&to=${today}`,
    );
    await waitFor(() =>
      expect(dashboard).toHaveBeenLastCalledWith(
        expect.objectContaining({ period: 'range', from: '2026-10-31T19:00:00.000Z' }),
        expect.anything(),
      ),
    );
  });

  it('a range ending before it starts asks nothing and says why', () => {
    screenOf(<DashboardPage />, 'OWNER', '/dashboard?period=range&from=2026-12-10&to=2026-12-01');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Boshlanish sanasi tugash sanasidan keyin bo‘lmasin',
    );
    expect(dashboard).not.toHaveBeenCalled();
  });

  it('a failed load offers a retry', async () => {
    dashboard.mockRejectedValue(new Error('boom'));
    screenOf(<DashboardPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Qayta urinish' }));
    await waitFor(() => expect(dashboard).toHaveBeenCalledTimes(2));
  });
});

describe('dashboard figures on other screens', () => {
  it('users screen: the users block with its growth chart, 30 days by default', async () => {
    screenOf(<UsersStats period="month" onPeriod={() => {}} />, 'OWNER', '/users');
    expect(
      await screen.findByRole('heading', { name: 'Foydalanuvchilar statistikasi' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: /^Foydalanuvchilar o‘sishi/ })).toBeVisible();
    expect(dashboard).toHaveBeenCalledWith({ period: 'month' }, expect.anything());
  });

  it('orders screen: daily revenue with the period counts; "all" says it shows 30 days', async () => {
    screenOf(<OrdersChart date="all" />, 'OWNER', '/orders');
    expect(await screen.findByRole('img', { name: 'Aylanma va foyda' })).toBeInTheDocument();
    expect(screen.getByText(/ta buyurtma · .* ta yetkazildi/)).toBeInTheDocument();
    expect(screen.getByText(/so‘nggi 30 kunni ko‘rsatadi/)).toBeInTheDocument();
    expect(dashboard).toHaveBeenCalledWith({ period: 'month' }, expect.anything());
  });

  it('SUPPORT cannot read the dashboard: neither block is drawn nor asked for', () => {
    screenOf(
      <>
        <UsersStats period="month" onPeriod={() => {}} />
        <OrdersChart date="week" />
      </>,
      'SUPPORT',
      '/users',
    );
    expect(screen.queryByText('Foydalanuvchilar statistikasi')).toBeNull();
    expect(screen.queryByText('Kunlik aylanma va foyda')).toBeNull();
    expect(dashboard).not.toHaveBeenCalled();
  });
});
