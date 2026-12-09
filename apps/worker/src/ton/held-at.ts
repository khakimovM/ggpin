import type { PrismaService } from '../infra/prisma/prisma.service';

// K6 (S6 audit M-1 (a)): the grouped `held` / `tonDailyLimit` alert ids carry the hour / Tashkent
// day of the hold, read from the order's latest HELD OrderEvent (the database clock that wrote it),
// never from the clock of whoever queues the notice: the run that held the order and the
// reconciler's resend up to 24 h later (notice-resend.step.ts) name the same hour, so BullMQ drops
// the repeat and nobody hears it twice. An order with no HELD event (it cannot be HELD without
// one: every transition writes one) falls back to the database's now, so the alert still goes out.
// Read as epoch milliseconds, never as a timestamp value a driver could shift (docs/06 L1).

type Client = Pick<PrismaService['client'], '$queryRaw'>;

/** Epoch ms of the order's latest move into HELD (the database's now when there is none). */
export async function latestHeldAtMs(db: Client, orderId: string): Promise<number> {
  const rows = await db.$queryRaw<{ ms: string }[]>`
    SELECT floor(extract(epoch from COALESCE(
      (SELECT max(ev."createdAt") FROM "OrderEvent" ev
        WHERE ev."orderId" = ${orderId} AND ev."to" = 'HELD'::"OrderStatus"),
      timezone('UTC', now()))) * 1000)::bigint::text AS "ms"`;
  const ms = Number(rows[0]?.ms);
  if (!Number.isSafeInteger(ms)) throw new Error('the hold time could not be read');
  return ms;
}

/**
 * The hold time for the notices sent right after a hold committed: a failed read must not turn the
 * decided hold into a job error (the notices are best effort, like FulfillmentNotifier.send), so
 * it falls back to this process's clock. The alert still goes out; at worst a later resend names
 * another hour and the owner hears this reason once more.
 */
export async function heldAtOrNow(read: () => Promise<number>): Promise<number> {
  try {
    return await read();
  } catch {
    return Date.now();
  }
}
