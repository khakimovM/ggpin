import type { AdminOrderRow } from '@repo/shared';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { ORDERS, REVIEW_QUEUE, orderDetailFixture } from '../../../lib/api/mock/fixtures-orders';
import { renderAdmin } from '../../../test/render';
import { OrderDetailPage } from '../OrderDetailPage';
import { OrdersPage } from '../OrdersPage';
import { ReviewQueuePage } from '../ReviewQueuePage';

// D-107 (4): a game's player id and zone are on every screen that names an order's recipient.
const ROW = ORDERS[0];
const ENTRY = REVIEW_QUEUE[0];
if (ROW === undefined || ENTRY === undefined) throw new Error('the mock has orders');
const PUBG = { displayName: 'SardorPRO', fields: { playerId: '0051234567' } };
const MLBB = { displayName: 'Layla', fields: { playerId: '84512376', zone: '0231' } };
const TELEGRAM = { displayName: 'Aziz', fields: { username: 'aziz_k' } };
const META = { page: 1, limit: 20, total: 3 };

const rows = [PUBG, MLBB, TELEGRAM].map((recipient, index): AdminOrderRow => ({
  ...ROW,
  id: `${ROW.id.slice(0, -1)}${String(index)}`,
  recipient,
}));

vi.mock('../../../lib/api/people', async (original) => ({
  ...(await original<typeof import('../../../lib/api/people')>()),
  listOrders: () => Promise.resolve({ items: rows, meta: META }),
  listReviewQueue: () => Promise.resolve({ items: [{ ...ENTRY, recipient: MLBB }], meta: META }),
  getOrder: () => Promise.resolve({ ...orderDetailFixture(ROW.id), recipient: MLBB }),
}));

function renderAt(path: string) {
  return renderAdmin(
    <MemoryRouter initialEntries={[path]}>
      <AdminContext.Provider value={meFixture('OWNER', new Date('2026-11-17T09:00:00Z'))}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderDetailPage />} />
          <Route path="/review" element={<ReviewQueuePage />} />
        </Routes>
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

describe('the recipient of a game order (D-107)', () => {
  it('list: name, id and zone; a Telegram recipient stays the name alone', async () => {
    renderAt('/orders');
    expect((await screen.findAllByText('SardorPRO · ID 0051234567')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Layla · ID 84512376 · Zone ID 0231').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Aziz').length).toBeGreaterThan(0);
  });

  it('review queue: the id and zone are on the card', async () => {
    renderAt('/review');
    expect(await screen.findByText('Layla · ID 84512376 · Zone ID 0231')).toBeInTheDocument();
  });

  it('detail: the id and zone under their own labels', async () => {
    renderAt(`/orders/${ROW.id}`);
    const id = await screen.findByText('O‘yinchi ID');
    expect(id.nextElementSibling).toHaveTextContent(/^84512376$/);
    expect(screen.getByText('Zone ID').nextElementSibling).toHaveTextContent(/^0231$/);
  });
});
