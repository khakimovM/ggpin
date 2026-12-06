import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { OrdersCatalog } from '../../orders/__tests__/orders-e2e.fixtures';
import { heldOrder, processing } from './admin-read-orders.fixtures';

// HELD orders whose times pin the review queue and the dashboard `since` (S10c, CR #3). The
// ancient `updatedAt` values lie before any order another fixture writes, so the oldest HELD
// order of the database is one of these and the dashboard's `since` is a known instant.

type Db = PrismaService['client'];

/**
 * A HELD order with NO OrderEvent into HELD: its status written directly, as an old row or a
 * manual fix could have left it (the database allows the PROCESSING -> HELD edge without an
 * event). The queue and the dashboard then fall back to `updatedAt`, the instant given here.
 */
export async function heldWithoutEvent(
  db: Db,
  catalog: OrdersCatalog,
  userId: string,
  updatedAt: Date,
): Promise<string> {
  const orderId = await processing(db, catalog, userId);
  await db.$executeRaw`
    UPDATE "Order" SET "status" = 'HELD', "statusReason" = 'LOW_BALANCE', "updatedAt" = ${updatedAt}
    WHERE "id" = ${orderId}`;
  return orderId;
}

/**
 * A HELD order that entered HELD through transitionOrder (its event is now) whose row was then
 * stamped with an `updatedAt` older than every other HELD order: a query that read `updatedAt`
 * instead of the event would report this instant.
 */
export async function heldWithAncientUpdate(
  db: Db,
  catalog: OrdersCatalog,
  userId: string,
  updatedAt: Date,
): Promise<string> {
  const orderId = await heldOrder(db, catalog, userId);
  await db.$executeRaw`UPDATE "Order" SET "updatedAt" = ${updatedAt} WHERE "id" = ${orderId}`;
  return orderId;
}
