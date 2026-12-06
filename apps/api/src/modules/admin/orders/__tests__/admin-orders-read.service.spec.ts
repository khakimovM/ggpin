import type { Clock } from '../../../../common/clock/clock';
import { adminReadView } from '../../read/admin-read-view';
import type { AdminOrderRowSource } from '../admin-order-rows.repository';
import type { AdminOrdersReadRepository } from '../admin-orders-read.repository';
import { AdminOrdersReadService } from '../admin-orders-read.service';
import type { AdminReviewQueueRepository } from '../admin-review-queue.repository';

// The review queue keeps the repository's order (longest waiting first) and ages each row from
// the time it ENTERED its status; an unknown order is 404.

const NOW = new Date('2026-11-20T12:00:00.000Z');

const row = (id: string, status: AdminOrderRowSource['status'] = 'HELD'): AdminOrderRowSource => ({
  id,
  number: 1,
  createdAt: NOW,
  user: { id: 'cm000000000000000000user1', username: null },
  product: { id: 'cm00000000000000000prod01', slug: 's', nameUz: 'S' },
  sku: null,
  quantity: 1,
  recipient: {},
  priceTiyin: 100n,
  discountTiyin: 0n,
  costCurrency: 'USDT',
  costMinor: 1n,
  fxRate: { pair: 'USDT_UZS', rate: '1' },
  status,
  statusReason: 'LOW_BALANCE',
  deliveredAt: null,
  attempts: [],
});

function setup(statusOf: (id: string) => AdminOrderRowSource['status'] = () => 'HELD') {
  const pageCalls: unknown[] = [];
  const queue = {
    page: (statuses: unknown, page: unknown) => {
      pageCalls.push([statuses, page]);
      return Promise.resolve({
        entries: [
          { id: 'b', enteredAt: new Date(NOW.getTime() - 90_500) },
          { id: 'a', enteredAt: new Date(NOW.getTime() - 10_000) },
        ],
        total: 2,
      });
    },
  } as unknown as AdminReviewQueueRepository;
  const repo = {
    // The rows come back in the order asked (rowsInOrder); a vanished one is skipped.
    rowsInOrder: (ids: readonly string[]) =>
      Promise.resolve(ids.map((id) => row(id, statusOf(id)))),
    detailSnapshot: () => Promise.resolve(null),
  } as unknown as AdminOrdersReadRepository;
  const clock: Clock = { now: () => NOW };
  return { service: new AdminOrdersReadService(repo, queue, clock), pageCalls };
}

describe('AdminOrdersReadService', () => {
  it('review queue: oldest first, ageSec from enteredAt, both statuses by default', async () => {
    const { service, pageCalls } = setup();
    const page = await service.reviewQueue({ page: 1, limit: 20 }, adminReadView('SUPPORT'));
    expect(page.data.map((r) => [r.id, r.ageSec, r.enteredAt])).toEqual([
      ['b', 90, new Date(NOW.getTime() - 90_500).toISOString()],
      ['a', 10, new Date(NOW.getTime() - 10_000).toISOString()],
    ]);
    expect(page.data[0]?.costMinor).toBeNull();
    expect(page.meta).toEqual({ page: 1, limit: 20, total: 2 });
    expect(pageCalls).toEqual([[['NEEDS_REVIEW', 'HELD'], { skip: 0, take: 20 }]]);
  });

  it('review queue: one status when asked', async () => {
    const { service, pageCalls } = setup();
    await service.reviewQueue({ page: 2, limit: 5, status: 'HELD' }, adminReadView('OWNER'));
    expect(pageCalls).toEqual([[['HELD'], { skip: 5, take: 5 }]]);
  });

  it('review queue: a row that left the asked statuses before it was read is not shown', async () => {
    const { service } = setup((id) => (id === 'b' ? 'QUEUED' : 'HELD'));
    const page = await service.reviewQueue({ page: 1, limit: 20 }, adminReadView('OWNER'));
    expect(page.data.map((r) => [r.id, r.status])).toEqual([['a', 'HELD']]);
    const held = setup((id) => (id === 'a' ? 'NEEDS_REVIEW' : 'HELD'));
    const onlyHeld = await held.service.reviewQueue(
      { page: 1, limit: 20, status: 'HELD' },
      adminReadView('OWNER'),
    );
    expect(onlyHeld.data.map((r) => r.id)).toEqual(['b']);
  });

  it('detail of an unknown order is NOT_FOUND', async () => {
    const { service } = setup();
    await expect(
      service.detail('cm0000000000000000000none', adminReadView('OWNER')),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
