import type { PrismaClient } from '@repo/db';
import {
  heldAlertRef,
  tonDailyLimitAlertRef,
  type NotifyJob,
  type OrderStatusReason,
} from '@repo/shared';
import { latestHeldAtMs } from '../../ton/held-at';

// K6: the grouped owner alerts of an order's latest hold, as the worker builds them (the hour /
// Tashkent day of its HELD event, read the same way: latestHeldAtMs).

/** The `held` alert job of the order's latest hold for `reason`. */
export async function heldAlertJob(
  db: PrismaClient,
  orderId: string,
  reason: OrderStatusReason,
): Promise<NotifyJob> {
  const refId = heldAlertRef(reason, await latestHeldAtMs(db, orderId));
  return { kind: 'OWNER_ALERT', alert: 'held', refId };
}

/** The `tonDailyLimit` alert job of the order's latest (LIMIT_DAILY) hold. */
export async function dailyLimitAlertJob(db: PrismaClient, orderId: string): Promise<NotifyJob> {
  const refId = tonDailyLimitAlertRef(await latestHeldAtMs(db, orderId));
  return { kind: 'OWNER_ALERT', alert: 'tonDailyLimit', refId };
}

/** The customer's "being checked" notice and the owner's grouped `held` alert of the hold. */
export async function heldJobs(
  db: PrismaClient,
  orderId: string,
  reason: OrderStatusReason,
): Promise<NotifyJob[]> {
  return [{ kind: 'ORDER_REVIEW', refId: orderId }, await heldAlertJob(db, orderId, reason)];
}
