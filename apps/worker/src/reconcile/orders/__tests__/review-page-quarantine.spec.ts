import type { PrismaHolder } from '../../../ton/ton-transfer.repository';
import { OrderReconcileRepository } from '../order-reconcile.repository';

// Review L-1 (owner 2026-12-04): the reconciler's review page never offers an order the restore
// quarantine parked; an operator decides those. NULL reasons stay in (a plain `not` would drop them).

function repositoryWith() {
  const findMany = jest.fn((_args: unknown) => Promise.resolve([]));
  const holder = { client: { order: { findMany } } } as unknown as PrismaHolder;
  return { repo: new OrderReconcileRepository(holder), findMany };
}

const QUARANTINE_FILTER = {
  OR: [{ statusReason: null }, { statusReason: { not: 'RESTORE_QUARANTINE' } }],
};

describe('OrderReconcileRepository.reviewPage and the restore quarantine', () => {
  it('the first page leaves the quarantined orders out and keeps a NULL reason', async () => {
    const { repo, findMany } = repositoryWith();
    await repo.reviewPage(null, 50);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'NEEDS_REVIEW', AND: [QUARANTINE_FILTER] },
      }),
    );
  });

  it('a later page keeps the filter beside the cursor', async () => {
    const { repo, findMany } = repositoryWith();
    const after = { id: 'cmorder9', createdAt: new Date('2026-12-04T03:00:00Z') };
    await repo.reviewPage(after, 50);
    expect(findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        status: 'NEEDS_REVIEW',
        AND: [
          QUARANTINE_FILTER,
          {
            OR: [
              { createdAt: { gt: after.createdAt } },
              { createdAt: after.createdAt, id: { gt: after.id } },
            ],
          },
        ],
      },
    });
  });
});
