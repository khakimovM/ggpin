import { Injectable } from '@nestjs/common';
import {
  QUARANTINABLE_STATUSES,
  deliverQuarantinedOrder,
  quarantineOrderAfterRestore,
  type RestoreDeliverInput,
  type RestoreDeliverResult,
  type QuarantinableStatus,
  type QuarantineOrderInput,
  type QuarantinedOrder,
} from '@repo/db';
import { RESTORE_EVIDENCE_ADAPTER, type OrderStatus } from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import { PrismaService } from '../../../infra/prisma/prisma.service';

// All Prisma access of `order:quarantine-after-restore` and `order:deliver-after-restore` (owner
// 2026-12-04). Like the other owner
// order commands it never selects the recipient, the provider handle or the idempotency key.

/** One order the restore quarantine would park (or parked) in NEEDS_REVIEW. */
export interface QuarantineScopeRow {
  readonly id: string;
  readonly number: number;
  readonly status: QuarantinableStatus;
  readonly priceTiyin: bigint;
  readonly discountTiyin: bigint;
}

const SCOPE_ROW = {
  id: true,
  number: true,
  status: true,
  priceTiyin: true,
  discountTiyin: true,
} as const;

function isQuarantinable(status: string): status is QuarantinableStatus {
  return (QUARANTINABLE_STATUSES as readonly string[]).includes(status);
}

/** What a restore delivery shows before the owner's code is asked. */
export interface RestoreOrderRow {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly statusReason: string | null;
  readonly priceTiyin: bigint;
  readonly discountTiyin: bigint;
  /** This very evidence already delivered this order (a re-run). */
  readonly deliveredByEvidence: boolean;
}

@Injectable()
export class OrderQuarantineRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `options`: Prisma's interactive limits (a quarantine of many orders needs more than 5 s). */
  transaction<T>(
    fn: (tx: Db) => Promise<T>,
    options?: { readonly timeout: number; readonly maxWait: number },
  ): Promise<T> {
    return this.prisma.client.$transaction(fn, options);
  }

  /** Open orders created at or after `before`: what a `--before` run leaves to the worker (m2). */
  outsideScope(before: Date): Promise<number> {
    return this.prisma.client.order.count({
      where: { status: { in: [...QUARANTINABLE_STATUSES] }, createdAt: { gte: before } },
    });
  }

  /**
   * Every order the restore may have brought back unpaid-out: PAID / QUEUED / HELD / PROCESSING,
   * created before `before` when given. Ordered by id, the lock order of `lockOrders`. No limit on
   * purpose: the quarantine must take ALL of them, a page would leave the rest to the worker.
   */
  async scope(before: Date | null, db: Db = this.prisma.client): Promise<QuarantineScopeRow[]> {
    const rows = await db.order.findMany({
      where: {
        status: { in: [...QUARANTINABLE_STATUSES] },
        ...(before === null ? {} : { createdAt: { lt: before } }),
      },
      select: SCOPE_ROW,
      orderBy: { id: 'asc' },
    });
    return rows.flatMap((row) => {
      const { status } = row;
      return isQuarantinable(status) ? [{ ...row, status }] : [];
    });
  }

  /** `FOR UPDATE` on these orders, in id order (one lock order for every run). */
  async lockOrders(tx: Db, orderIds: readonly string[]): Promise<void> {
    if (orderIds.length === 0) return;
    await tx.$queryRaw`
      SELECT "id" FROM "Order" WHERE "id" = ANY(${[...orderIds]}::text[]) ORDER BY "id" FOR UPDATE`;
  }

  /** One order: NEEDS_REVIEW + OrderEvent + AuditLog through @repo/db; null when not in scope. */
  quarantine(tx: Db, input: QuarantineOrderInput): Promise<QuarantinedOrder | null> {
    return quarantineOrderAfterRestore(tx, input);
  }

  /** The order a restore delivery is about, and whether this evidence already delivered it. */
  async restoreOrder(orderId: string, evidenceKey: string): Promise<RestoreOrderRow | null> {
    const order = await this.prisma.client.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        number: true,
        status: true,
        statusReason: true,
        priceTiyin: true,
        discountTiyin: true,
      },
    });
    if (order === null) return null;
    const own = await this.prisma.client.fulfillmentAttempt.findFirst({
      where: { orderId, adapter: RESTORE_EVIDENCE_ADAPTER, externalRef: evidenceKey },
      select: { id: true },
    });
    return { ...order, deliveredByEvidence: own !== null };
  }

  /** The restore delivery through @repo/db: attempt, AuditLog, NEEDS_REVIEW -> DELIVERED. */
  deliver(tx: Db, input: RestoreDeliverInput): Promise<RestoreDeliverResult> {
    return deliverQuarantinedOrder(tx, input);
  }
}
