import type { AdminRole } from '@repo/shared';
import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { BROADCAST_FIXTURES } from '../../../lib/api/mock/fixtures-broadcasts';
import { renderAdmin } from '../../../test/render';
import { BroadcastsPage } from '../BroadcastsPage';
import { LIST_REFRESH_MS, detailRefreshMs, listRefreshMs } from '../broadcast-queries';

const api = vi.hoisted(() => ({ listBroadcasts: vi.fn() }));
vi.mock('../../../lib/api/broadcasts', async (original) => ({
  ...(await original<typeof import('../../../lib/api/broadcasts')>()),
  ...api,
}));

const ROWS = BROADCAST_FIXTURES.map((one) => ({
  id: one.id,
  status: one.status,
  preview: one.textUz,
  audience: one.audience,
  hasImage: one.image !== null,
  sentCount: one.sentCount,
  failCount: one.failCount,
  blockedCount: one.blockedCount,
  testSentAt: one.testSentAt,
  startedAt: one.startedAt,
  finishedAt: one.finishedAt,
  createdAt: one.createdAt,
}));

const page = (items: typeof ROWS) => ({
  items,
  meta: { page: 1, limit: 20, total: items.length },
});

function renderPage(role: AdminRole = 'OWNER') {
  return renderAdmin(
    <MemoryRouter initialEntries={['/broadcasts']}>
      <AdminContext.Provider value={meFixture(role, new Date())}>
        <BroadcastsPage />
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.listBroadcasts.mockReset();
});

describe('broadcast list', () => {
  it('loading: a skeleton while the list is out', () => {
    api.listBroadcasts.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent('Yuklanmoqda…');
  });

  it('error: one line and «Qayta urinish», which asks again', async () => {
    api.listBroadcasts.mockRejectedValueOnce(
      new ApiError({ status: 500, code: 'INTERNAL_ERROR', fromServer: true }),
    );
    api.listBroadcasts.mockResolvedValueOnce(page(ROWS));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Qayta urinish' }));
    expect(await screen.findByText(/Yangi yil aksiyasi tez orada!/)).toBeInTheDocument();
  });

  it('empty: the call to action for OWNER only', async () => {
    api.listBroadcasts.mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText('Rassilkalar hali yo‘q')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Yangi rassilka' })).toHaveLength(2);
  });

  it('data: status, audience, picture flag and the report in words', async () => {
    api.listBroadcasts.mockResolvedValue(page(ROWS));
    renderPage();
    expect(await screen.findByText('Oxirgi 30 kunda faol')).toBeInTheDocument();
    expect(screen.getByText('Til: o‘zbekcha')).toBeInTheDocument();
    expect(screen.getAllByText('Qoralama').length).toBeGreaterThan(0);
    expect(screen.getByText('Rasm bor')).toBeInTheDocument();
    expect(screen.getAllByText('Yetkazildi 7 736, xato 2, bloklagan 74').length).toBeGreaterThan(0);
  });

  it('OPERATOR reads the list without «Yangi rassilka»', async () => {
    api.listBroadcasts.mockResolvedValue(page([]));
    renderPage('OPERATOR');
    await screen.findByText('Rassilkalar hali yo‘q');
    expect(screen.queryByRole('link', { name: 'Yangi rassilka' })).toBeNull();
  });

  it('refreshes only while a broadcast is SENDING', () => {
    expect(listRefreshMs([{ status: 'DONE' }, { status: 'DRAFT' }])).toBe(false);
    expect(listRefreshMs([{ status: 'SENDING' }])).toBe(LIST_REFRESH_MS);
    expect(listRefreshMs(undefined)).toBe(false);
    expect(detailRefreshMs({ status: 'SENDING' })).not.toBe(false);
    expect(detailRefreshMs({ status: 'CANCELLED' })).toBe(false);
  });
});
