import { Injectable } from '@nestjs/common';
import type { WorkerOrderFacts, WorkerRefTable } from '@repo/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';

// The reads behind the checks of a job from a worker role's notify queue (P11-S6 round 3,
// notify-worker-guard.ts): does the row a refId names exist, and the few columns the audit and
// customer-notice rules read. Ids in, booleans and timestamps out; nothing here writes.
@Injectable()
export class NotifyWorkerFactsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** True when the row exists. */
  async exists(table: WorkerRefTable, id: string): Promise<boolean> {
    const db = this.prisma.client;
    const where = { where: { id }, select: { id: true } } as const;
    switch (table) {
      case 'order':
        return (await db.order.findUnique(where)) !== null;
      case 'tonTransfer':
        return (await db.tonTransfer.findUnique(where)) !== null;
      case 'walletSnapshot':
        return (await db.walletSnapshot.findUnique(where)) !== null;
      case 'auditLog':
        return (await db.auditLog.findUnique(where)) !== null;
      case 'paymentReview':
        return (await db.paymentReview.findUnique(where)) !== null;
      case 'bankMessage':
        return (await db.bankMessage.findUnique(where)) !== null;
      case 'topupCard':
        return (await db.topupCard.findUnique(where)) !== null;
      case 'payment':
        return (await db.payment.findUnique(where)) !== null;
      case 'sku':
        return (await db.sku.findUnique(where)) !== null;
      case 'heldOrders':
        // K6 (CR delta, variant (a)): a hold reason is no row; the guard never asks for it.
        return true;
    }
  }

  /** The row a worker-queued adminAction / reviewResolved names (notify-worker-audit.ts). */
  audit(id: string) {
    return this.prisma.client.auditLog.findUnique({
      where: { id },
      select: {
        id: true,
        action: true,
        targetType: true,
        targetId: true,
        actorType: true,
        createdAt: true,
      },
    });
  }

  /** What notify-worker-notices.ts reads of a worker-queued top-up notice's payment. */
  payment(id: string) {
    return this.prisma.client.payment.findUnique({
      where: { id },
      select: { provider: true, confirmedAt: true },
    });
  }

  /**
   * What notify-worker-notices.ts reads of a worker-queued order notice's order, with the time of
   * its automatic REFUND ledger entry (SA L-6: an ORDER_REFUNDED notice is as fresh as the refund,
   * not as the order's updatedAt, which a later write can move).
   */
  async order(id: string): Promise<WorkerOrderFacts | null> {
    const db = this.prisma.client;
    const order = await db.order.findUnique({
      where: { id },
      select: { status: true, deliveredAt: true, updatedAt: true },
    });
    if (order === null) return null;
    const refund = await db.ledgerEntry.findUnique({
      where: { refType_refId_kind: { refType: 'ORDER', refId: id, kind: 'REFUND' } },
      select: { createdAt: true },
    });
    return { ...order, refundedAt: refund?.createdAt ?? null };
  }
}
