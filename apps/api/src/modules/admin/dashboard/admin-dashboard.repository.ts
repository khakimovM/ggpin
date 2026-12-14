import { Injectable } from '@nestjs/common';
import { Prisma } from '@repo/db';
import { CARD_BANKS, TASHKENT_UTC_OFFSET_MINUTES } from '@repo/shared';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import type { TopupTotals } from './admin-dashboard-figures';
import type { DashboardPeriod } from './admin-dashboard-period';

/** Final states the delivery rate is measured against (docs/04 «Dashboard»). */
export const FINAL_ORDER_STATES = ['DELIVERED', 'FAILED', 'REFUNDED', 'CANCELLED'] as const;

/** Only what the profit formula and the charts need (narrow rows, read in keyset batches). */
const DELIVERED_SELECT = {
  id: true,
  priceTiyin: true,
  discountTiyin: true,
  costCurrency: true,
  costMinor: true,
  createdAt: true,
  deliveredAt: true,
  productId: true,
  fxRate: { select: { pair: true, rate: true } },
} as const satisfies Prisma.OrderSelect;
export type DeliveredOrderSource = Prisma.OrderGetPayload<{ select: typeof DELIVERED_SELECT }>;
/** A delivered order and what its admin partial refunds already returned (0 when none). */
export type DeliveredOrder = DeliveredOrderSource & { readonly partialRefundTiyin: bigint };

export interface DeliveredCursor {
  readonly deliveredAt: Date;
  readonly id: string;
}

const range = (period: DashboardPeriod) => ({ gte: period.from, lt: period.to });
/** The columns are UTC `timestamp(3)` without a zone (admin-order-search.ts). */
const utc = (at: Date): Prisma.Sql =>
  Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * The Tashkent day (`YYYY-MM-DD`) of a UTC timestamp column, as `tashkentDay` gives it: the stamp
 * moved by the fixed offset. One expression for every per-day query, so the users edge e2e
 * (admin-dashboard-users) guards the orders buckets too.
 */
export const tashkentDaySql = (column: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`to_char(${column} + make_interval(mins => ${TASHKENT_UTC_OFFSET_MINUTES}::int), 'YYYY-MM-DD')`;

// The dashboard's reads (all users: the panel is the owner's view of the whole shop). Sums and
// counts are done by the database; the per-order profit is not (it needs money-pricing.ts), so
// those rows come in bounded keyset batches. Indexes `Order(status, deliveredAt)` and
// `Payment(status, confirmedAt)` arrive with the 9-B migration.
@Injectable()
export class AdminDashboardRepository {
  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    return this.prisma.client;
  }

  /**
   * One batch of the orders delivered in the period and still DELIVERED (a refunded one has left
   * that state), oldest first, strictly after `cursor`, each with its partial refunds.
   */
  async deliveredBatch(
    period: DashboardPeriod,
    cursor: DeliveredCursor | null,
    take: number,
  ): Promise<DeliveredOrder[]> {
    const after: Prisma.OrderWhereInput =
      cursor === null
        ? {}
        : {
            OR: [
              { deliveredAt: { gt: cursor.deliveredAt } },
              { deliveredAt: cursor.deliveredAt, id: { gt: cursor.id } },
            ],
          };
    const orders = await this.db.order.findMany({
      where: { AND: [{ status: 'DELIVERED', deliveredAt: range(period) }, after] },
      select: DELIVERED_SELECT,
      orderBy: [{ deliveredAt: 'asc' }, { id: 'asc' }],
      take,
    });
    const returned = await this.partialRefunds(orders.map((order) => order.id));
    return orders.map((order) => ({ ...order, partialRefundTiyin: returned.get(order.id) ?? 0n }));
  }

  /**
   * The admin partial refunds of these orders, summed per order by the database: REFUND entries on
   * `ADMIN_ACTION/<AuditLog.id>` of an ORDER_REFUND audit row on the order (the link the S10b
   * guard G1 checks; D-78 (6)). A full refund moves the order to REFUNDED, so it is never here.
   */
  private async partialRefunds(orderIds: readonly string[]): Promise<Map<string, bigint>> {
    if (orderIds.length === 0) return new Map();
    const rows = await this.db.$queryRaw<{ orderId: string; total: string }[]>`
      SELECT a."targetId" AS "orderId", SUM(l."amountTiyin")::text AS "total"
      FROM "LedgerEntry" l
      JOIN "AuditLog" a ON a."id" = l."refId"
      WHERE l."kind" = 'REFUND' AND l."refType" = 'ADMIN_ACTION'
        AND a."targetType" = 'Order' AND a."action" = 'ORDER_REFUND'
        AND a."targetId" = ANY(${[...orderIds]})
      GROUP BY a."targetId"`;
    return new Map(rows.map((row) => [row.orderId, BigInt(row.total)]));
  }

  async productNames(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.product.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, nameUz: true },
    });
    return new Map(rows.map((row) => [row.id, row.nameUz]));
  }

  /**
   * Orders created in the period per Tashkent day (the `newUsersByDay` buckets); days without an
   * order have no row. Their sum is the period's `ordersCount`.
   */
  ordersByDay(period: DashboardPeriod): Promise<{ day: string; count: number }[]> {
    return this.db.$queryRaw<{ day: string; count: number }[]>`
      SELECT ${tashkentDaySql(Prisma.raw('o."createdAt"'))} AS "day", COUNT(*)::int AS "count"
      FROM "Order" o
      WHERE o."createdAt" >= ${utc(period.from)} AND o."createdAt" < ${utc(period.to)}
      GROUP BY 1`;
  }

  /** Orders created in the period that have reached a final state, per state. */
  async finalStates(period: DashboardPeriod) {
    const rows = await this.db.order.groupBy({
      by: ['status'],
      where: { createdAt: range(period), status: { in: [...FINAL_ORDER_STATES] } },
      _count: { _all: true },
    });
    return rows.map((row) => ({ status: row.status, count: row._count._all }));
  }

  newUsers(period: DashboardPeriod): Promise<number> {
    return this.db.user.count({ where: { createdAt: range(period) } });
  }

  /** Users registered strictly before `instant` (index `User(createdAt)`). */
  usersBefore(instant: Date): Promise<number> {
    return this.db.user.count({ where: { createdAt: { lt: instant } } });
  }

  /**
   * New users of the period per Tashkent day (`YYYY-MM-DD`, the day `tashkentDay` gives: the UTC
   * stamp moved by the fixed offset). Days without a user have no row. Index `User(createdAt)`.
   */
  newUsersByDay(period: DashboardPeriod): Promise<{ day: string; count: number }[]> {
    return this.db.$queryRaw<{ day: string; count: number }[]>`
      SELECT ${tashkentDaySql(Prisma.raw('u."createdAt"'))} AS "day", COUNT(*)::int AS "count"
      FROM "User" u
      WHERE u."createdAt" >= ${utc(period.from)} AND u."createdAt" < ${utc(period.to)}
      GROUP BY 1`;
  }

  /** Distinct users with an order delivered in the period and still DELIVERED (as `deliveredCount`). */
  async buyers(period: DashboardPeriod): Promise<number> {
    const rows = await this.db.$queryRaw<{ count: number }[]>`
      SELECT COUNT(DISTINCT o."userId")::int AS "count"
      FROM "Order" o
      WHERE o."status" = ${'DELIVERED'}::"OrderStatus"
        AND o."deliveredAt" >= ${utc(period.from)} AND o."deliveredAt" < ${utc(period.to)}`;
    return rows[0]?.count ?? 0;
  }

  /** Distinct users with a top-up confirmed in the period (as `topupsCount`). */
  async toppedUp(period: DashboardPeriod): Promise<number> {
    const rows = await this.db.$queryRaw<{ count: number }[]>`
      SELECT COUNT(DISTINCT p."userId")::int AS "count"
      FROM "Payment" p
      WHERE p."status" = ${'CONFIRMED'}::"PaymentStatus"
        AND p."confirmedAt" >= ${utc(period.from)} AND p."confirmedAt" < ${utc(period.to)}`;
    return rows[0]?.count ?? 0;
  }

  /** Confirmed top-ups of the period: the total and one aggregate per bank of the card reached. */
  async topupTotals(period: DashboardPeriod): Promise<TopupTotals> {
    const where = { status: 'CONFIRMED', confirmedAt: range(period) } as const;
    const [total, ...banks] = await Promise.all([
      this.db.payment.aggregate({ where, _sum: { amountTiyin: true }, _count: { _all: true } }),
      ...CARD_BANKS.map((bank) =>
        this.db.payment.aggregate({
          where: { ...where, bankMessage: { card: { bank } } },
          _sum: { amountTiyin: true },
          _count: { _all: true },
        }),
      ),
    ]);
    return {
      amountTiyin: total._sum.amountTiyin ?? 0n,
      count: total._count._all,
      byBank: CARD_BANKS.map((bank, i) => ({
        bank,
        amountTiyin: banks[i]?._sum.amountTiyin ?? 0n,
        count: banks[i]?._count._all ?? 0,
      })),
    };
  }

  async openPaymentReviews() {
    const row = await this.db.paymentReview.aggregate({
      where: { status: 'OPEN' },
      _count: { _all: true },
      _min: { createdAt: true },
    });
    return { count: row._count._all, since: row._min.createdAt };
  }
}
