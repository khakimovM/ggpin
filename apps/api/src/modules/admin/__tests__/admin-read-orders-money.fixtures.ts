import { failAndRefundOrder, type LedgerKind } from '@repo/db';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { OrdersCatalog } from '../../orders/__tests__/orders-e2e.fixtures';
import { processing } from './admin-read-orders.fixtures';

// Money rows of the admin order page e2e (S10c, CR #2), written along the legal paths only.

type Db = PrismaService['client'];

/**
 * A REFUNDED order the way the fulfillment core refunds one: PROCESSING -> FAILED -> REFUNDED and
 * its REFUND entry (`ORDER/<orderId>`, what the PURCHASE took) in ONE transaction. The S10b
 * deferred trigger refuses a FAILED order whose refund is left for another transaction.
 */
export async function refundedOrder(
  db: Db,
  catalog: OrdersCatalog,
  userId: string,
): Promise<string> {
  const orderId = await processing(db, catalog, userId);
  await db.$transaction((tx) =>
    failAndRefundOrder(tx, {
      orderId,
      from: 'PROCESSING',
      reason: 'RECIPIENT_GONE',
      actor: 'system',
    }),
  );
  return orderId;
}

/**
 * A ledger entry on `ADMIN_ACTION/<AuditLog.id>` of an audit row on the order whose action is
 * NOT `ORDER_REFUND`: it is the order's money movement (the ledger shows it), but no refund of it
 * (`refundedTiyin` and the dashboard must not count it). Test-only: it pins that both sums read
 * the audit action, not only the link.
 */
export async function otherAdminAction(
  db: Db,
  input: {
    orderId: string;
    userId: string;
    adminId: string;
    kind: LedgerKind;
    amountTiyin: bigint;
  },
): Promise<{ auditId: string; entryId: string }> {
  return db.$transaction(async (tx) => {
    const audit = await tx.auditLog.create({
      data: {
        actorType: 'ADMIN',
        actorId: input.adminId,
        action: 'ORDER_REVIEW_RESOLVE',
        targetType: 'Order',
        targetId: input.orderId,
        reason: 'e2e admin action that is not a refund',
        after: { proof: { kind: 'E2E' } },
      },
      select: { id: true },
    });
    const entry = await tx.ledgerEntry.create({
      data: {
        userId: input.userId,
        kind: input.kind,
        amountTiyin: input.amountTiyin,
        refType: 'ADMIN_ACTION',
        refId: audit.id,
      },
      select: { id: true },
    });
    return { auditId: audit.id, entryId: entry.id };
  });
}
