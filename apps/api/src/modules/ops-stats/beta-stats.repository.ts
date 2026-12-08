import { Injectable } from '@nestjs/common';
import type { PrismaClient } from '@repo/db';
import {
  INTENT_STATUSES,
  LEDGER_KINDS,
  ORDER_STATUSES,
  PAYMENT_REVIEW_STATUSES,
} from '@repo/shared';
import type { Db } from '../../infra/prisma/db';
import { PrismaService } from '../../infra/prisma/prisma.service';
import {
  cohortOf,
  deliveredBatches,
  everEnteredOf,
  type CohortRow,
  type Counted,
  type DeliveredMoneyRow,
  type StatsPeriod,
} from './beta-stats-cohort.repository';

export type { CohortRow, Counted, DeliveredMoneyRow, StatsPeriod };

// The reads of `stats:beta` (owner CLI, D-73 (13)): SELECT only, all users, aggregates only. No
// row identity ever leaves the repositories except the keyset cursor of the delivered-money
// batches (the service never prints it). Everything is read in ONE read-only REPEATABLE READ
// transaction, so the counts of one report agree with each other. Every filter names its enum
// values (statuses, kinds) next to the period, so the `(status|kind, createdAt)` indexes serve it.

export interface StatsSnapshot {
  readonly cohort: CohortRow;
  readonly byStatus: readonly Counted[];
  readonly everEntered: readonly Counted[];
  readonly intents: readonly Counted[];
  readonly paymentsConfirmed: Counted;
  readonly paymentsCancelled: Counted;
  readonly reviewsOpened: number;
  readonly ledger: readonly Counted[];
}

export interface SnapshotInput {
  readonly period: StatsPeriod;
  /** The report's "now" (the app clock): which undelivered orders are still inside the SLA. */
  readonly now: Date;
  readonly slaMs: number;
  /** Called with each batch of the period's DELIVERED orders (money columns only). */
  readonly onDelivered: (rows: readonly DeliveredMoneyRow[]) => void;
  /** Rows per delivered-money batch; the default suits production, tests pass a small one. */
  readonly batchSize?: number;
}

export const STATS_BATCH_SIZE = 500;
const range = (p: StatsPeriod) => ({ gte: p.from, lt: p.to });

/**
 * Runs `read` in a READ ONLY, REPEATABLE READ transaction: PostgreSQL itself refuses any write in
 * it (SQLSTATE 25006). Exported so the e2e can prove the guard, not only trust it.
 */
export function readOnlySnapshot<T>(
  client: PrismaClient,
  read: (tx: Db) => Promise<T>,
): Promise<T> {
  return client.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return read(tx);
    },
    { isolationLevel: 'RepeatableRead', timeout: 120_000, maxWait: 5_000 },
  );
}

function counted(key: string, count: number, sum: bigint | null): Counted {
  return { key, count, sumTiyin: sum ?? 0n };
}

@Injectable()
export class BetaStatsRepository {
  constructor(private readonly prisma: PrismaService) {}

  snapshot(input: SnapshotInput): Promise<StatsSnapshot> {
    const { period } = input;
    return readOnlySnapshot(this.prisma.client, async (tx) => {
      const cohort = await cohortOf(tx, period, input.now, input.slaMs);
      const everEntered = await everEnteredOf(tx, period);
      const statuses = await tx.order.groupBy({
        by: ['status'],
        where: { status: { in: [...ORDER_STATUSES] }, createdAt: range(period) },
        _count: { _all: true },
      });
      const intents = await tx.paymentIntent.groupBy({
        by: ['status'],
        where: { status: { in: [...INTENT_STATUSES] }, createdAt: range(period) },
        _count: { _all: true },
        _sum: { amountTiyin: true },
      });
      const confirmed = await tx.payment.aggregate({
        where: { status: 'CONFIRMED', confirmedAt: range(period) },
        _count: { _all: true },
        _sum: { amountTiyin: true },
      });
      const cancelled = await tx.payment.aggregate({
        where: { status: 'CANCELLED', cancelledAt: range(period) },
        _count: { _all: true },
        _sum: { amountTiyin: true },
      });
      const reviewsOpened = await tx.paymentReview.count({
        where: { status: { in: [...PAYMENT_REVIEW_STATUSES] }, createdAt: range(period) },
      });
      const ledger = await tx.ledgerEntry.groupBy({
        by: ['kind'],
        where: { kind: { in: [...LEDGER_KINDS] }, createdAt: range(period) },
        _count: { _all: true },
        _sum: { amountTiyin: true },
      });
      await deliveredBatches(tx, period, input.batchSize ?? STATS_BATCH_SIZE, input.onDelivered);
      return {
        cohort,
        byStatus: statuses.map((r) => counted(r.status, r._count._all, null)),
        everEntered,
        intents: intents.map((r) => counted(r.status, r._count._all, r._sum.amountTiyin)),
        paymentsConfirmed: counted('CONFIRMED', confirmed._count._all, confirmed._sum.amountTiyin),
        paymentsCancelled: counted('CANCELLED', cancelled._count._all, cancelled._sum.amountTiyin),
        reviewsOpened,
        ledger: ledger.map((r) => counted(r.kind, r._count._all, r._sum.amountTiyin)),
      };
    });
  }
}
