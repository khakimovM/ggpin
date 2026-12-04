import type { AdminOrderDetailResponse, AdminOrderRow } from '@repo/shared';
import { screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { ORDERS, REVIEW_QUEUE, orderDetailFixture } from '../../../lib/api/mock/fixtures-orders';
import { formatCost, formatMinor } from '../../../lib/format';
import { renderAdmin } from '../../../test/render';
import { OrderDetailPage } from '../OrderDetailPage';
import { OrdersPage } from '../OrdersPage';
import { ReviewQueuePage } from '../ReviewQueuePage';

// CR #7: what a SUPPORT admin gets (D-78 (10), SA #1): null cost, profit, FX rate and TON amounts.
// Every page shows «—» for them and never a formatted amount.

function tonRow(): AdminOrderRow {
  const row = ORDERS.find((o) => o.costCurrency === 'TON' && o.status !== 'DELIVERED');
  if (row === undefined || row.costMinor === null) throw new Error('the mock has a TON order');
  return row;
}
const ROW = tonRow();
const COST = formatCost(ROW.costCurrency, ROW.costMinor ?? '0');
const hidden = <T extends AdminOrderRow>(row: T): T => ({
  ...row,
  costMinor: null,
  profitTiyin: null,
});

function hiddenDetail(): AdminOrderDetailResponse {
  const detail = orderDetailFixture(ROW.id);
  if (detail === undefined) throw new Error('the mock has its detail');
  return {
    ...hidden(detail),
    fxRate: { ...detail.fxRate, rate: null },
    quote: { ...detail.quote, costMinor: null, maxCostMinor: null },
    tonTransfers: detail.tonTransfers.map((t) => ({ ...t, amountNanoTon: null, feeNanoTon: null })),
    attempts: detail.attempts.map((a) => ({
      ...a,
      facts: { ton: a.facts.ton === null ? null : { ...a.facts.ton, amountNanoTon: null } },
    })),
  };
}
const DETAIL = orderDetailFixture(ROW.id);
function queueEntry() {
  const entry = REVIEW_QUEUE.find((e) => e.id === ROW.id) ?? REVIEW_QUEUE[0];
  if (entry === undefined) throw new Error('the mock has a queue');
  return entry;
}
const ENTRY = queueEntry();
const ENTRY_COST = formatCost(ENTRY.costCurrency, ENTRY.costMinor ?? '0');
const META = { page: 1, limit: 20, total: 1 };

vi.mock('../../../lib/api/people', async (original) => ({
  ...(await original<typeof import('../../../lib/api/people')>()),
  listOrders: () => Promise.resolve({ items: [hidden(ROW)], meta: META }),
  listReviewQueue: () => Promise.resolve({ items: [hidden(queueEntry())], meta: META }),
  getOrder: () => Promise.resolve(hiddenDetail()),
}));

function renderAt(path: string) {
  return renderAdmin(
    <MemoryRouter initialEntries={[path]}>
      <AdminContext.Provider value={meFixture('SUPPORT', new Date('2026-11-17T09:00:00Z'))}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderDetailPage />} />
          <Route path="/review" element={<ReviewQueuePage />} />
        </Routes>
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

describe('null money fields show a dash (CR #7)', () => {
  it('Orders: cost and profit are «—», the cost is never formatted', async () => {
    renderAt('/orders');
    const [link] = await screen.findAllByText(`#${String(ROW.number)}`);
    const row = link?.closest('tr');
    if (!row) throw new Error('the order row');
    expect(within(row).getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(COST)).toBeNull();
  });

  it('Review queue: the cost is «—»', async () => {
    renderAt('/review');
    const [title] = await screen.findAllByText(new RegExp(`^#${String(ENTRY.number)} ·`));
    const card = title?.closest('article');
    if (!card) throw new Error('the queue card');
    expect(within(card).getAllByText('—').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(ENTRY_COST)).toBeNull();
  });

  it('Detail: cost, rate, profit and the TON amount are «—»; no amount, fee or rate leaks', async () => {
    renderAt(`/orders/${ROW.id}`);
    await screen.findAllByText(new RegExp(`^#${String(ROW.number)} ·`));
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText(/· — · seqno/)).toBeInTheDocument();
    expect(screen.queryByText(COST)).toBeNull();
    const shown = document.body.textContent ?? '';
    const transfer = DETAIL?.tonTransfers[0];
    const amount = transfer?.amountNanoTon ?? null;
    const fee = transfer?.feeNanoTon ?? null;
    const rate = DETAIL?.fxRate.rate ?? null;
    if (amount === null || fee === null || rate === null) throw new Error('the mock has amounts');
    for (const never of [formatMinor('TON', amount), formatMinor('TON', fee), rate]) {
      expect([never, shown.includes(never)]).toEqual([never, false]);
    }
  });
});
