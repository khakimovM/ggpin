import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infra/prisma/prisma.service';

// When an order entered the status it is in now: its last OrderEvent INTO that status (every
// transition writes one, transitionOrder in @repo/db). `Order.updatedAt` is not that time: any
// write to the row moves it. Times come back as epoch milliseconds (text), never as a timestamp
// value the driver could shift by a time zone (docs/06 L1).

export type QueueStatus = 'NEEDS_REVIEW' | 'HELD';
export const QUEUE_STATUSES: readonly QueueStatus[] = ['NEEDS_REVIEW', 'HELD'];

export interface QueueEntry {
  readonly id: string;
  readonly enteredAt: Date;
}

/** Epoch milliseconds (as text) to a Date; a malformed value is a broken invariant. */
function epochDate(ms: string): Date {
  const value = Number(ms);
  if (!Number.isSafeInteger(value)) throw new Error('an order event time could not be read');
  return new Date(value);
}

@Injectable()
export class AdminReviewQueueRepository {
  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    return this.prisma.client;
  }

  /** One page of the orders in `statuses`, the longest waiting first (then by id). */
  async page(
    statuses: readonly QueueStatus[],
    page: { skip: number; take: number },
  ): Promise<{ entries: QueueEntry[]; total: number }> {
    const list = [...statuses];
    const [rows, counted] = await Promise.all([
      this.db.$queryRaw<{ id: string; enteredMs: string }[]>`
        SELECT o."id",
          floor(extract(epoch from COALESCE(e."entered", o."updatedAt")) * 1000)::bigint::text
            AS "enteredMs"
        FROM "Order" o
        CROSS JOIN LATERAL (
          SELECT max(ev."createdAt") AS "entered" FROM "OrderEvent" ev
          WHERE ev."orderId" = o."id" AND ev."to" = o."status"
        ) e
        WHERE o."status" = ANY(${list}::"OrderStatus"[])
        ORDER BY COALESCE(e."entered", o."updatedAt") ASC, o."id" ASC
        LIMIT ${page.take} OFFSET ${page.skip}`,
      this.db.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS "total" FROM "Order" o
        WHERE o."status" = ANY(${list}::"OrderStatus"[])`,
    ]);
    return {
      entries: rows.map((row) => ({ id: row.id, enteredAt: epochDate(row.enteredMs) })),
      total: counted[0]?.total ?? 0,
    };
  }

  /**
   * How many orders sit in `status` now, and since when the longest waiting one has been there
   * (docs/04 «Dashboard» alerts `since`); `since` is null when there is none.
   */
  async waitingSince(status: QueueStatus): Promise<{ count: number; since: Date | null }> {
    const rows = await this.db.$queryRaw<{ count: number; sinceMs: string | null }[]>`
      SELECT count(*)::int AS "count",
        floor(extract(epoch from min(COALESCE(e."entered", o."updatedAt"))) * 1000)::bigint::text
          AS "sinceMs"
      FROM "Order" o
      CROSS JOIN LATERAL (
        SELECT max(ev."createdAt") AS "entered" FROM "OrderEvent" ev
        WHERE ev."orderId" = o."id" AND ev."to" = o."status"
      ) e
      WHERE o."status" = ${status}::"OrderStatus"`;
    const row = rows[0];
    if (row === undefined) return { count: 0, since: null };
    return { count: row.count, since: row.sinceMs === null ? null : epochDate(row.sinceMs) };
  }
}
