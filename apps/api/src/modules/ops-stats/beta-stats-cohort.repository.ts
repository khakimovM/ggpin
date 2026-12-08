import { Prisma } from '@repo/db';
import { ORDER_STATUSES, type OrderStatus } from '@repo/shared';
import type { Db } from '../../infra/prisma/db';
import { MAY_ENTER_REVIEW, MAY_STILL_DELIVER } from './beta-states';

// The order reads of `stats:beta` as plain functions on the caller's read-only transaction
// (BetaStatsRepository opens it). SELECT only; the status lists come from the state machine
// (beta-states.ts), never typed into the SQL. Every Order filter names the statuses, so the
// `Order(status, createdAt)` index serves the period.

export interface StatsPeriod {
  /** Inclusive start. */
  readonly from: Date;
  /** Exclusive end. */
  readonly to: Date;
}

export interface CohortRow {
  readonly total: number;
  readonly buyers: number;
  readonly deliveredInSla: number;
  readonly deliveredLate: number;
  readonly pendingSla: number;
  readonly mayEnterReview: number;
  readonly avgSec: number | null;
  readonly p50Sec: number | null;
  readonly p95Sec: number | null;
}

export interface Counted {
  readonly key: string;
  readonly count: number;
  readonly sumTiyin: bigint;
}

const DELIVERED_MONEY_SELECT = {
  id: true,
  createdAt: true,
  priceTiyin: true,
  discountTiyin: true,
  costCurrency: true,
  costMinor: true,
  fxRate: { select: { pair: true, rate: true } },
} as const satisfies Prisma.OrderSelect;
/** `id` and `createdAt` are the keyset cursor only: the service never prints them. */
export type DeliveredMoneyRow = Prisma.OrderGetPayload<{ select: typeof DELIVERED_MONEY_SELECT }>;

/** The columns are UTC `timestamp(3)` without a zone (admin-order-search.ts). */
const utc = (at: Date): Prisma.Sql =>
  Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/** `o."status" IN (...)` with each value cast to the enum, so the comparison stays indexable. */
const statusIn = (statuses: readonly OrderStatus[]): Prisma.Sql =>
  Prisma.sql`o."status" IN (${Prisma.join(statuses.map((s) => Prisma.sql`${s}::"OrderStatus"`))})`;

const inPeriod = (p: StatsPeriod): Prisma.Sql =>
  Prisma.sql`${statusIn(ORDER_STATUSES)} AND o."createdAt" >= ${utc(p.from)} AND o."createdAt" < ${utc(p.to)}`;

/**
 * The period's orders (by creation; an order is born PAID) in one pass. The delivery time is the
 * database's own stamps (`createdAt`, `deliveredAt`, both stamped by the DB clock and never
 * changed; a delivered order refunded later keeps its `deliveredAt`).
 */
export async function cohortOf(
  tx: Db,
  period: StatsPeriod,
  now: Date,
  slaMs: number,
): Promise<CohortRow> {
  const sla = Prisma.sql`(${`${String(slaMs)} milliseconds`}::interval)`;
  const delay = Prisma.sql`EXTRACT(EPOCH FROM (o."deliveredAt" - o."createdAt"))`;
  const rows = await tx.$queryRaw<CohortRow[]>`
    SELECT
      COUNT(*)::int AS "total",
      COUNT(DISTINCT o."userId")::int AS "buyers",
      COUNT(*) FILTER (WHERE o."deliveredAt" <= o."createdAt" + ${sla})::int AS "deliveredInSla",
      COUNT(*) FILTER (WHERE o."deliveredAt" > o."createdAt" + ${sla})::int AS "deliveredLate",
      COUNT(*) FILTER (
        WHERE o."deliveredAt" IS NULL AND ${statusIn(MAY_STILL_DELIVER)}
          AND o."createdAt" + ${sla} > ${utc(now)}
      )::int AS "pendingSla",
      COUNT(*) FILTER (
        WHERE ${statusIn(MAY_ENTER_REVIEW)}
          AND NOT EXISTS (
            SELECT 1 FROM "OrderEvent" e
            WHERE e."orderId" = o."id" AND e."to" = ${'NEEDS_REVIEW'}::"OrderStatus"
          )
      )::int AS "mayEnterReview",
      ROUND(AVG(${delay}))::int AS "avgSec",
      ROUND(percentile_disc(0.5) WITHIN GROUP (ORDER BY ${delay}))::int AS "p50Sec",
      ROUND(percentile_disc(0.95) WITHIN GROUP (ORDER BY ${delay}))::int AS "p95Sec"
    FROM "Order" o
    WHERE ${inPeriod(period)}`;
  const row = rows[0];
  if (row === undefined) throw new Error('stats: the cohort aggregate returned no row');
  return row;
}

/** Orders of the period that entered each status at least once (their OrderEvent history). */
export async function everEnteredOf(tx: Db, period: StatsPeriod): Promise<Counted[]> {
  const rows = await tx.$queryRaw<{ status: string; count: number }[]>`
    SELECT e."to"::text AS "status", COUNT(DISTINCT e."orderId")::int AS "count"
    FROM "OrderEvent" e
    JOIN "Order" o ON o."id" = e."orderId"
    WHERE ${inPeriod(period)}
    GROUP BY e."to"`;
  return rows.map((r) => ({ key: r.status, count: r.count, sumTiyin: 0n }));
}

/**
 * The period's DELIVERED orders in `(createdAt, id)` keyset batches (the `Order(status,
 * createdAt)` index walks them in order): memory is one batch, never the period.
 */
export async function deliveredBatches(
  tx: Db,
  period: StatsPeriod,
  batchSize: number,
  onBatch: (rows: readonly DeliveredMoneyRow[]) => void,
): Promise<void> {
  let after: { readonly createdAt: Date; readonly id: string } | null = null;
  for (;;) {
    const cursor: Prisma.OrderWhereInput =
      after === null
        ? {}
        : {
            OR: [
              { createdAt: { gt: after.createdAt } },
              { createdAt: after.createdAt, id: { gt: after.id } },
            ],
          };
    const rows: DeliveredMoneyRow[] = await tx.order.findMany({
      where: {
        AND: [{ status: 'DELIVERED', createdAt: { gte: period.from, lt: period.to } }, cursor],
      },
      select: DELIVERED_MONEY_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: batchSize,
    });
    if (rows.length > 0) onBatch(rows);
    const last = rows.at(-1);
    if (rows.length < batchSize || last === undefined) return;
    after = { createdAt: last.createdAt, id: last.id };
  }
}
