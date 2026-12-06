import { Injectable } from '@nestjs/common';
import type { Prisma } from '@repo/db';
import type { AdminOrderListQuery } from '@repo/shared';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { orderListWhere } from './admin-order-search';
import { ADMIN_ORDER_ROW_SELECT, type AdminOrderRowSource } from './admin-order-rows.repository';

// The admin's reads of one order and of the order list (docs/04 «Admin → Buyurtmalar»). The admin
// sees every user's orders, so nothing is scoped to an owner; every query names its columns:
// never the order's `providerRef`, idempotency key or request hash, never an attempt's `request`,
// never a transfer's BOC or payload hash. The attempt's `response` is read only for the facts
// projection (admin-attempt-facts.ts) and never leaves the server as it is.

/** `AuditLog.targetType` of the order's audit rows (notes, refunds, resolves). */
export const ORDER_TARGET = 'Order';
export const ORDER_NOTES_SHOWN = 20;

const DETAIL_SELECT = {
  ...ADMIN_ORDER_ROW_SELECT,
  userId: true,
  fxRate: { select: { id: true, pair: true, rate: true, source: true, createdAt: true } },
  quote: {
    select: {
      id: true,
      priceTiyin: true,
      costMinor: true,
      maxCostMinor: true,
      costCurrency: true,
      createdAt: true,
      expiresAt: true,
    },
  },
  events: {
    select: { from: true, to: true, actor: true, note: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  // Newest first, like the row's `adapter` (the latest attempt's).
  attempts: {
    select: {
      id: true,
      attemptNo: true,
      adapter: true,
      status: true,
      externalRef: true,
      error: true,
      response: true,
      createdAt: true,
      tonTransfer: {
        select: {
          id: true,
          attemptId: true,
          status: true,
          network: true,
          walletAddress: true,
          toAddress: true,
          amountNanoTon: true,
          feeNanoTon: true,
          seqno: true,
          validUntil: true,
          extMsgHash: true,
          txHash: true,
          txLt: true,
          confirmedAt: true,
          createdAt: true,
        },
      },
    },
    orderBy: { attemptNo: 'desc' },
  },
} as const satisfies Prisma.OrderSelect;
export type AdminOrderDetailSource = Prisma.OrderGetPayload<{ select: typeof DETAIL_SELECT }>;

const LEDGER_SELECT = {
  id: true,
  kind: true,
  amountTiyin: true,
  refType: true,
  createdAt: true,
} as const satisfies Prisma.LedgerEntrySelect;
export type AdminOrderLedgerSource = Prisma.LedgerEntryGetPayload<{
  select: typeof LEDGER_SELECT;
}>;

type Page = { skip: number; take: number };

export interface AdminOrderNotesSource {
  readonly rows: { id: string; actorId: string | null; after: Prisma.JsonValue; createdAt: Date }[];
  readonly authors: ReadonlyMap<string, string>;
}

export interface AdminOrderSnapshot {
  readonly detail: AdminOrderDetailSource;
  readonly ledger: AdminOrderLedgerSource[];
  readonly refundedTiyin: bigint;
  readonly notes: AdminOrderNotesSource;
}

@Injectable()
export class AdminOrdersReadRepository {
  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    return this.prisma.client;
  }

  /** One page of the filtered list, newest first, and how many orders match in all. */
  async list(
    query: AdminOrderListQuery,
    page: Page,
  ): Promise<{ rows: AdminOrderRowSource[]; total: number }> {
    const where = orderListWhere(query);
    const [ids, counted] = await Promise.all([
      this.db.$queryRaw<{ id: string }[]>`
        SELECT o."id" FROM "Order" o WHERE ${where}
        ORDER BY o."createdAt" DESC, o."id" DESC
        LIMIT ${page.take} OFFSET ${page.skip}`,
      this.db.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS "total" FROM "Order" o WHERE ${where}`,
    ]);
    return {
      rows: await this.rowsInOrder(ids.map((row) => row.id)),
      total: counted[0]?.total ?? 0,
    };
  }

  /** The rows of `ids`, in the order of `ids` (an id that vanished is skipped). */
  async rowsInOrder(ids: readonly string[]): Promise<AdminOrderRowSource[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.order.findMany({
      where: { id: { in: [...ids] } },
      select: ADMIN_ORDER_ROW_SELECT,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row === undefined ? [] : [row];
    });
  }

  /**
   * Everything the order page reads, from ONE snapshot (CR #2): the order, its ledger, what was
   * refunded and its notes are read in a single read-only REPEATABLE READ transaction, so a refund
   * committed between two reads can never show a ledger and a `refundedTiyin` that disagree.
   * Null when there is no such order.
   */
  detailSnapshot(orderId: string): Promise<AdminOrderSnapshot | null> {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        // `detail`, never `order`: the order-write scan of @repo/db reads an `order` value as
        // the Prisma delegate (terminal-refund-invariant.test.ts).
        const detail = await tx.order.findUnique({ where: { id: orderId }, select: DETAIL_SELECT });
        if (detail === null) return null;
        const ledger = await ledgerOf(tx, orderId);
        const refundedTiyin = await refundedOf(tx, orderId);
        const notes = await notesOf(tx, orderId);
        return { detail, ledger, refundedTiyin, notes };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

type Tx = Prisma.TransactionClient;

/**
 * The order's money movements: its own entries (`ORDER/<orderId>`: the PURCHASE, an automatic
 * or full refund) and the entries of its admin actions (`ADMIN_ACTION/<AuditLog.id>` of an audit
 * row on this order: partial refunds, D-78 (9)), oldest first.
 */
async function ledgerOf(tx: Tx, orderId: string): Promise<AdminOrderLedgerSource[]> {
  const audits = await tx.auditLog.findMany({
    where: { targetType: ORDER_TARGET, targetId: orderId },
    select: { id: true },
  });
  const auditIds = audits.map((row) => row.id);
  return tx.ledgerEntry.findMany({
    where: {
      OR: [
        { refType: 'ORDER', refId: orderId },
        ...(auditIds.length === 0 ? [] : [{ refType: 'ADMIN_ACTION', refId: { in: auditIds } }]),
      ],
    },
    select: LEDGER_SELECT,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

/**
 * What was returned to the wallet for this order (docs/04 `refundedTiyin`): the REFUND entries
 * on `ORDER/<orderId>` and those of its partial refunds (`ADMIN_ACTION/<id>` of an ORDER_REFUND
 * audit row on this order, the link the S10b guard G1 checks). Summed by the database.
 */
async function refundedOf(tx: Tx, orderId: string): Promise<bigint> {
  const rows = await tx.$queryRaw<{ total: string }[]>`
    SELECT COALESCE(SUM(l."amountTiyin"), 0)::text AS "total"
    FROM "LedgerEntry" l
    WHERE l."kind" = 'REFUND' AND (
      (l."refType" = 'ORDER' AND l."refId" = ${orderId})
      OR (l."refType" = 'ADMIN_ACTION' AND l."refId" IN (
        SELECT a."id" FROM "AuditLog" a
        WHERE a."targetType" = ${ORDER_TARGET} AND a."targetId" = ${orderId}
          AND a."action" = 'ORDER_REFUND')))`;
  return BigInt(rows[0]?.total ?? '0');
}

/** The newest admin notes on the order (`ORDER_NOTE` audit rows) with their authors. */
async function notesOf(tx: Tx, orderId: string): Promise<AdminOrderNotesSource> {
  const rows = await tx.auditLog.findMany({
    where: {
      action: 'ORDER_NOTE',
      actorType: 'ADMIN',
      targetType: ORDER_TARGET,
      targetId: orderId,
    },
    select: { id: true, actorId: true, after: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: ORDER_NOTES_SHOWN,
  });
  const authorIds = [
    ...new Set(rows.flatMap((row) => (row.actorId === null ? [] : [row.actorId]))),
  ];
  const authors =
    authorIds.length === 0
      ? []
      : await tx.adminUser.findMany({
          where: { id: { in: authorIds } },
          select: { id: true, name: true },
        });
  return { rows, authors: new Map(authors.map((a) => [a.id, a.name])) };
}
