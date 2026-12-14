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
import { dayStartIso, shiftDay, tashkentToday } from '../dashboard-period';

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
    // Relative to today, so the range never grows past the 366-day limit as time goes on.
    const today = tashkentToday(new Date());
    const from = shiftDay(today, -13);
    fireEvent.change(screen.getByLabelText('Boshlanish sanasi'), { target: { value: from } });
    expect(screen.getByTestId('where')).toHaveTextContent(`?period=range&from=${from}&to=${today}`);
    await waitFor(() =>
      expect(dashboard).toHaveBeenLastCalledWith(
        expect.objectContaining({ period: 'range', from: dayStartIso(from) }),
        expect.anything(),
      ),
    );
  });

  it('a range ending before it starts is not asked for and says why; the alerts stay', async () => {
    screenOf(<DashboardPage />, 'OWNER', '/dashboard?period=range&from=2026-12-10&to=2026-12-01');
    expect(
      screen.getByText('Boshlanish sanasi tugash sanasidan keyin bo‘lmasin'),
    ).toBeInTheDocument();
    // The last good period (30 days) stays on screen, dimmed: alerts and KPIs included.
    expect(await screen.findByText('Yangi foydalanuvchilar')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ogohlantirishlar' })).toBeInTheDocument();
    expect(dashboard).not.toHaveBeenCalledWith(
      expect.objectContaining({ period: 'range' }),
      expect.anything(),
    );
    expect(dashboard).toHaveBeenCalledWith({ period: 'month' }, expect.anything());
  });

  it('a wrong range after a good one keeps the good figures, dimmed, without a new request', async () => {
    const today = tashkentToday(new Date());
    screenOf(<DashboardPage />);
    await screen.findByRole('img', { name: 'Aylanma va foyda' });
    const calls = dashboard.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Boshlanish sanasi'), {
      target: { value: shiftDay(today, 1) },
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Aylanma va foyda' })).toBeInTheDocument();
    expect(dashboard.mock.calls.length).toBe(calls);
  });

  it('a pill puts its days back in the inputs, also the active pill after a cleared input', () => {
    const today = tashkentToday(new Date());
    screenOf(<DashboardPage />);
    const from = screen.getByLabelText('Boshlanish sanasi');
    fireEvent.change(from, { target: { value: '' } });
    expect(from).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: '30 kun' }));
    expect(from).toHaveValue(shiftDay(today, -29));
    expect(screen.getByTestId('where')).toHaveTextContent(/^$/);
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
    screenOf(<UsersStats />, 'OWNER', '/users');
    expect(
      await screen.findByRole('heading', { name: 'Foydalanuvchilar statistikasi' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: /^Foydalanuvchilar o‘sishi/ })).toBeVisible();
    expect(dashboard).toHaveBeenCalledWith({ period: 'month' }, expect.anything());
  });

  it('orders screen: daily revenue with the period counts; "all" says it shows 30 days', async () => {
    screenOf(<OrdersChart date="all" />, 'OWNER', '/orders');
    expect(await screen.findByRole('img', { name: 'Aylanma va foyda' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Kunlik buyurtmalar soni' })).toBeInTheDocument();
    expect(screen.getByText(/ta buyurtma · .* ta yetkazildi/)).toBeInTheDocument();
    expect(screen.getByText(/so‘nggi 30 kunni ko‘rsatadi/)).toBeInTheDocument();
    expect(dashboard).toHaveBeenCalledWith({ period: 'month' }, expect.anything());
  });

  it('orders screen, today: both daily charts ask for a longer period instead of a plot', async () => {
    screenOf(<OrdersChart date="today" />, 'OWNER', '/orders');
    expect(await screen.findAllByText(/kamida 2 kunlik davrni tanlang/)).toHaveLength(2);
    expect(screen.queryByRole('img', { name: 'Kunlik buyurtmalar soni' })).toBeNull();
    expect(dashboard).toHaveBeenCalledWith({ period: 'today' }, expect.anything());
  });

  it('SUPPORT cannot read the dashboard: neither block is drawn nor asked for', () => {
    screenOf(
      <>
        <UsersStats />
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
