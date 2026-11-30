import { describe, expect, it } from 'vitest';
import { db } from './client';
import { PRICE, adminRefundAudit, paidOrder, statusOf } from './order-fixtures';

// Migration p11_ledger_links (P11-S6-C, security audit H-2): Order_delivered_refund_audit_check.
// A DELIVERED order moves to REFUNDED only with the owner's ORDER_REFUND audit row (actorType ADMIN
// from the panel or CLI from the owner CLI) written by the same transaction; a worker writes SYSTEM
// rows only (grants.sql), so it cannot take a delivered order's money back. Checked at COMMIT.

const AUDIT_RULE = "left DELIVERED for REFUNDED without the owner's ORDER_REFUND audit row";

describe("DELIVERED -> REFUNDED needs the owner's audit row of the same transaction", () => {
  const refundDelivered = (
    order: { id: string; userId: string },
    audit?: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<unknown>,
  ) =>
    db.$transaction(async (tx) => {
      await tx.order.update({ where: { id: order.id }, data: { status: 'REFUNDED' } });
      await tx.ledgerEntry.create({
        data: {
          userId: order.userId,
          kind: 'REFUND',
          amountTiyin: PRICE,
          refType: 'ORDER',
          refId: order.id,
        },
      });
      if (audit !== undefined) await audit(tx);
    });
  const auditRow = (orderId: string, actorType: string, action = 'ORDER_REFUND') => ({
    actorType,
    actorId: actorType === 'ADMIN' ? 'adm' : null,
    action,
    targetType: 'Order',
    targetId: orderId,
  });

  it('without an audit row it cannot commit', async () => {
    const { order } = await paidOrder('DELIVERED');
    await expect(refundDelivered(order)).rejects.toThrow(AUDIT_RULE);
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });

  it.each(['ADMIN', 'CLI'])(
    'with the owner ORDER_REFUND row (%s) it commits',
    async (actorType) => {
      const { order } = await paidOrder('DELIVERED');
      await refundDelivered(order, (tx) =>
        tx.auditLog.create({ data: auditRow(order.id, actorType) }),
      );
      expect(await statusOf(order.id)).toBe('REFUNDED');
    },
  );

  it('the helper the other tests use writes that row', async () => {
    const { order } = await paidOrder('DELIVERED');
    await refundDelivered(order, (tx) => adminRefundAudit(tx, order.id));
    expect(await statusOf(order.id)).toBe('REFUNDED');
  });

  it('a SYSTEM row (a worker), another action or another order does not count', async () => {
    const { order } = await paidOrder('DELIVERED');
    const other = await paidOrder('DELIVERED');
    for (const row of [
      auditRow(order.id, 'SYSTEM'),
      auditRow(order.id, 'ADMIN', 'ORDER_REVIEW_RESOLVE'),
      auditRow(other.order.id, 'ADMIN'),
      { ...auditRow(order.id, 'ADMIN'), targetType: 'Payment' },
    ]) {
      await expect(
        refundDelivered(order, (tx) => tx.auditLog.create({ data: row })),
      ).rejects.toThrow(AUDIT_RULE);
      expect(await statusOf(order.id)).toBe('DELIVERED');
    }
  });

  it('a row written by an earlier transaction does not count', async () => {
    const { order } = await paidOrder('DELIVERED');
    await db.auditLog.create({ data: auditRow(order.id, 'ADMIN') });
    await expect(refundDelivered(order)).rejects.toThrow(AUDIT_RULE);
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });

  it('FAILED -> REFUNDED (the automatic refund) does not ask for it', async () => {
    // paidOrder walks PAID -> ... -> FAILED -> REFUNDED with the entry in one transaction.
    const { order } = await paidOrder('REFUNDED');
    expect(await statusOf(order.id)).toBe('REFUNDED');
  });
});
