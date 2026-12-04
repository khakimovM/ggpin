import { Prisma } from '@repo/db';
import type { AdminOrderListQuery } from '@repo/shared';

// The WHERE of `GET /admin/orders` (docs/04 «Ro‘yxat filtrlari») as one parameterised SQL fragment
// over `"Order" o`: every value is a bind parameter, never spliced text. Raw SQL because two
// filters are not columns Prisma can filter on: the total (`price − discount`) and the
// case-insensitive `@username`, which must hit the `lower(username)` index (S10a), not ILIKE.

const INT4_MAX = 2_147_483_647;
const ORDER_NUMBER = /^#?(\d{1,10})$/;
const TX_HASH = /^[0-9a-fA-F]{64}$/;
const USERNAME = /^@(.+)$/;

/** `from` / `to` arrive as ISO 8601 UTC; the columns are UTC `timestamp(3)` without a zone. */
const utc = (iso: string): Prisma.Sql => Prisma.sql`(${iso}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * `q`: `#1042` or `1042` (the order number), `@username` (exact, any case), or a TON transaction
 * hash (64 hex) of one of the order's transfers. Anything else matches nothing: the search box
 * never falls back to a broader match.
 */
export function searchCondition(q: string): Prisma.Sql {
  if (TX_HASH.test(q)) {
    return Prisma.sql`o."id" IN (
      SELECT a."orderId" FROM "FulfillmentAttempt" a
      JOIN "TonTransfer" t ON t."attemptId" = a."id"
      WHERE t."txHash" = ${q.toLowerCase()})`;
  }
  const number = ORDER_NUMBER.exec(q)?.[1];
  if (number !== undefined) {
    const value = Number(number);
    return value >= 1 && value <= INT4_MAX ? Prisma.sql`o."number" = ${value}` : Prisma.sql`FALSE`;
  }
  const username = USERNAME.exec(q)?.[1];
  if (username !== undefined) {
    return Prisma.sql`o."userId" IN (
      SELECT u."id" FROM "User" u WHERE lower(u."username") = lower(${username}))`;
  }
  return Prisma.sql`FALSE`;
}

/** The filters of the list query, ANDed (TRUE when there is none). */
export function orderListWhere(query: AdminOrderListQuery): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (query.status !== undefined) {
    parts.push(Prisma.sql`o."status" = ANY(${query.status}::"OrderStatus"[])`);
  }
  if (query.productId !== undefined) parts.push(Prisma.sql`o."productId" = ${query.productId}`);
  if (query.userId !== undefined) parts.push(Prisma.sql`o."userId" = ${query.userId}`);
  if (query.adapter !== undefined) {
    // The row's `adapter` is the latest attempt's: the filter means the same thing.
    parts.push(Prisma.sql`(
      SELECT a."adapter" FROM "FulfillmentAttempt" a
      WHERE a."orderId" = o."id" ORDER BY a."attemptNo" DESC LIMIT 1) = ${query.adapter}`);
  }
  if (query.from !== undefined) parts.push(Prisma.sql`o."createdAt" >= ${utc(query.from)}`);
  if (query.to !== undefined) parts.push(Prisma.sql`o."createdAt" < ${utc(query.to)}`);
  if (query.minTiyin !== undefined) {
    parts.push(Prisma.sql`(o."priceTiyin" - o."discountTiyin") >= ${query.minTiyin}::bigint`);
  }
  if (query.maxTiyin !== undefined) {
    parts.push(Prisma.sql`(o."priceTiyin" - o."discountTiyin") <= ${query.maxTiyin}::bigint`);
  }
  if (query.q !== undefined) parts.push(searchCondition(query.q));
  return parts.length === 0 ? Prisma.sql`TRUE` : Prisma.join(parts, ' AND ');
}
