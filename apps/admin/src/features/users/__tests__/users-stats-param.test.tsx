// PR #72 review: the statistics period is its own URL param, not a users-list filter. Changing
// it keeps the list's page and filters; clearing the list's filters keeps it.
import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { listUsers } from '../../../lib/api/people';
import { getDashboard } from '../../../lib/api/reads';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { dashboardFixture } from '../../../lib/api/mock/fixtures-dashboard';
import { renderAdmin } from '../../../test/render';
import { UsersPage } from '../UsersPage';

vi.mock('../../../lib/api/people', () => ({ listUsers: vi.fn() }));
vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  getDashboard: vi.fn(),
}));

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.search}</p>;
}

function open(path: string) {
  return renderAdmin(
    <MemoryRouter initialEntries={[path]}>
      <AdminContext.Provider value={meFixture('OWNER', new Date())}>
        <UsersPage />
        <Where />
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

const search = () => new URLSearchParams(screen.getByTestId('where').textContent ?? '');

beforeEach(() => {
  vi.mocked(getDashboard).mockImplementation((query) =>
    Promise.resolve(dashboardFixture(query.period, false, undefined)),
  );
  vi.mocked(listUsers).mockResolvedValue({ items: [], meta: { page: 2, limit: 20, total: 0 } });
});
afterEach(() => {
  vi.mocked(getDashboard).mockReset();
  vi.mocked(listUsers).mockReset();
});

describe('users statistics period', () => {
  it('changing it keeps the list page and filters', async () => {
    open('/users?status=blocked&page=2');
    const group = await screen.findByRole('group', { name: 'Statistika davri' });
    fireEvent.click(
      Array.from(group.querySelectorAll('button')).find((b) => b.textContent === '7 kun') ?? group,
    );
    expect(search().get('stats')).toBe('week');
    expect(search().get('page')).toBe('2');
    expect(search().get('status')).toBe('blocked');
  });

  it('clearing the list filters keeps it', async () => {
    open('/users?status=blocked&q=abc&stats=quarter');
    fireEvent.click(await screen.findByRole('button', { name: 'Filtrlarni tozalash' }));
    expect(search().get('status')).toBeNull();
    expect(search().get('q')).toBeNull();
    expect(search().get('stats')).toBe('quarter');
  });
});
