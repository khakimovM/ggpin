import type { AdminDashboardResponse } from '@repo/shared';
import type { AreaSeries, AxisTick, ChartPoint } from '@repo/ui';
import { axisTicks } from '../../lib/chart-ticks';
import { formatCount, formatDay } from '../../lib/format';
import { dayTitle } from '../dashboard/dashboard-model';

type Rows = AdminDashboardResponse['charts']['revenue'];

/** The words of the readout (i18n), handed in so the mapping stays pure. */
export interface CountTipText {
  created: string;
  delivered: string;
  /** "12 ta" */
  count: (count: number) => string;
}

export interface OrdersCountChart {
  series: AreaSeries[];
  /** The top of the axis: the largest count rounded up (`niceCountTop`). */
  top: number;
  xTicks: AxisTick[];
  points: ChartPoint[];
}

/**
 * The axis top, always even so its half is a whole label: up to 10 the next even number
 * (0 -> 2, 3 -> 4, 7 -> 8), above it 1, 2 or 5 x 10^n (13 -> 20, 41 -> 50, 100 -> 100).
 */
export function niceCountTop(max: number): number {
  if (max <= 10) return Math.max(2, Math.ceil(max / 2) * 2);
  let step = 10;
  while (step * 10 <= max) step *= 10;
  for (const factor of [1, 2, 5]) {
    if (step * factor >= max) return step * factor;
  }
  return step * 10;
}

/** Orders created and delivered per day, as ratios of a round axis top, with a readout per day. */
export function ordersCountChart(rows: Rows, tip: CountTipText): OrdersCountChart {
  const top = niceCountTop(
    Math.max(0, ...rows.map((r) => Math.max(r.ordersCount, r.deliveredCount))),
  );
  const ratios = (pick: (row: Rows[number]) => number) => rows.map((row) => pick(row) / top);
  return {
    top,
    series: [
      { id: 'created', ratios: ratios((row) => row.ordersCount), tone: 4, fillOpacity: 0.16 },
      { id: 'delivered', ratios: ratios((row) => row.deliveredCount), tone: 2, fillOpacity: 0.22 },
    ],
    xTicks: axisTicks(rows.map((row) => formatDay(row.day))),
    points: rows.map((row) => ({
      title: dayTitle(row.day),
      rows: [
        { id: 'created', label: tip.created, value: tip.count(row.ordersCount), tone: 4 },
        { id: 'delivered', label: tip.delivered, value: tip.count(row.deliveredCount), tone: 2 },
      ],
    })),
  };
}

/** Axis texts top / middle / bottom ("20", "10", "0"). */
export function countAxis(top: number): string[] {
  return [formatCount(top), formatCount(top / 2), '0'];
}
