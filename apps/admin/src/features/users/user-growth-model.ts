import type { AdminDashboardResponse } from '@repo/shared';
import type { AreaSeries, AxisTick, ChartPoint } from '@repo/ui';
import { axisTicks } from '../../lib/chart-ticks';
import { formatCount, formatDay } from '../../lib/format';
import { dayTitle } from '../dashboard/dashboard-model';

// Pure mapping of the dashboard's users block to what the screen draws (counts, not money).

type Users = AdminDashboardResponse['users'];
type GrowthRow = Users['growth'][number];

export interface UserTileView {
  id: 'total' | 'new' | 'buyers' | 'toppedUp';
  value: string;
}

export function userTiles(users: Users, newUsersCount: number): UserTileView[] {
  return [
    { id: 'total', value: formatCount(users.totalCount) },
    { id: 'new', value: formatCount(newUsersCount) },
    { id: 'buyers', value: formatCount(users.buyersCount) },
    { id: 'toppedUp', value: formatCount(users.toppedUpCount) },
  ];
}

/** New users against the previous window: a whole percent, or why there is none. */
export type UserChange =
  | { kind: 'up' | 'down'; percent: number; previous: number }
  | { kind: 'flat'; previous: number }
  | { kind: 'fromZero' };

export function newUsersChange(current: number, previous: number): UserChange {
  if (previous === 0) return current === 0 ? { kind: 'flat', previous } : { kind: 'fromZero' };
  const percent = Math.round((Math.abs(current - previous) * 100) / previous);
  if (current === previous || percent === 0) return { kind: 'flat', previous };
  return { kind: current > previous ? 'up' : 'down', percent, previous };
}

/** The axis step: the smallest 1, 2 or 5 x 10^n at or above `value` (at least 1). */
export function niceCount(value: number): number {
  if (value <= 1) return 1;
  let step = 1;
  while (step * 10 < value) step *= 10;
  for (const factor of [1, 2, 5]) {
    if (step * factor >= value) return step * factor;
  }
  return step * 10;
}

export interface UserGrowthChart {
  /** The running total as a line over the band [floor, top] (the line would be flat from 0). */
  series: AreaSeries[];
  /** Axis texts top, middle, bottom of the total line. */
  yLabels: [string, string, string];
  xTicks: AxisTick[];
  /** Daily new users as bar heights 0..1 of `barTop`, oldest first. */
  bars: { day: string; ratio: number; count: number }[];
  barTop: number;
}

/**
 * The growth chart. The total's axis starts at the users before the period (the floor), so a
 * period's growth is visible on a large base; the bottom label says where it starts. Bars have
 * their own scale (the busiest day, rounded up to a nice count).
 */
export function userGrowthChart(rows: readonly GrowthRow[]): UserGrowthChart {
  const first = rows[0];
  const floor = first === undefined ? 0 : first.totalCount - first.newCount;
  const last = rows[rows.length - 1];
  const span = niceCount((last?.totalCount ?? 0) - floor);
  const barTop = niceCount(Math.max(0, ...rows.map((row) => row.newCount)));
  return {
    series: [
      {
        id: 'total',
        ratios: rows.map((row) => (row.totalCount - floor) / span),
        tone: 7,
        fillOpacity: 0.16,
      },
    ],
    yLabels: [
      formatCount(floor + span),
      // A span of 1 has no whole middle: an empty label, not a second copy of the bottom one.
      span < 2 ? '' : formatCount(floor + Math.floor(span / 2)),
      formatCount(floor),
    ],
    xTicks: axisTicks(rows.map((row) => formatDay(row.day))),
    bars: rows.map((row) => ({ day: row.day, ratio: row.newCount / barTop, count: row.newCount })),
    barTop,
  };
}

/** The readout of each day: the running total and the day's new users (counts, not money). */
export function growthPoints(
  rows: readonly GrowthRow[],
  labels: { total: string; new: string },
): ChartPoint[] {
  return rows.map((row) => ({
    title: dayTitle(row.day),
    rows: [
      { id: 'total', label: labels.total, value: formatCount(row.totalCount), tone: 7 },
      { id: 'new', label: labels.new, value: `+${formatCount(row.newCount)}`, tone: 2 },
    ],
  }));
}
