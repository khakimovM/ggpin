import type { AdminDashboardResponse } from '@repo/shared';
import { iso } from '../read/admin-read-view';
import { periodDays, type DashboardPeriod } from './admin-dashboard-period';

export type DashboardUsers = AdminDashboardResponse['users'];

/** What the database counted for the users block (admin-dashboard.repository.ts). */
export interface UserCounts {
  /** Users registered before the period's start. */
  readonly before: number;
  /** New users of the period per Tashkent day; days without one have no row. */
  readonly byDay: readonly { day: string; count: number }[];
  readonly previousNew: number;
  readonly buyers: number;
  readonly toppedUp: number;
}

/**
 * The users block: one growth row per day of the period (the revenue chart's days, from the same
 * `periodDays`), each with its new users and the running total at its end. The period's new users
 * and the total are derived from the same rows, so the KPI, the bars and the line always agree.
 * A database day outside the period means the SQL and JS day buckets disagree: that is refused,
 * never silently dropped (a wrong count on the owner's screen).
 */
export function usersFigures(
  period: DashboardPeriod,
  previous: DashboardPeriod,
  counts: UserCounts,
): { users: DashboardUsers; newUsersCount: number } {
  const perDay = new Map(periodDays(period).map((day): [string, number] => [day, 0]));
  for (const row of counts.byDay) {
    const current = perDay.get(row.day);
    if (current === undefined) {
      throw new Error(`dashboard users: day ${row.day} is outside the period`);
    }
    perDay.set(row.day, current + row.count);
  }
  let total = counts.before;
  const growth = [...perDay].map(([day, newCount]) => {
    total += newCount;
    return { day, newCount, totalCount: total };
  });
  return {
    newUsersCount: total - counts.before,
    users: {
      totalCount: total,
      previousPeriod: { from: iso(previous.from), to: iso(previous.to) },
      previousNewCount: counts.previousNew,
      buyersCount: counts.buyers,
      toppedUpCount: counts.toppedUp,
      growth,
    },
  };
}
