import type { AdminDashboardResponse } from '@repo/shared';
import { AreaChart } from '@repo/ui';
import { useTranslations } from 'use-intl';
import { formatCount } from '../../lib/format';
import { ChartLegend } from '../dashboard/ChartLegend';
import { ChartNote } from '../dashboard/ChartNote';
import { countAxis, ordersCountChart } from './orders-count-model';

type Rows = AdminDashboardResponse['charts']['revenue'];

/** The legend of the orders-count chart, for the title row of its panel. */
export function OrdersCountLegend() {
  const t = useTranslations();
  return (
    <ChartLegend
      items={[
        { label: t('admin.orders.chart.createdLegend'), tone: 4 },
        { label: t('admin.orders.chart.deliveredLegend'), tone: 2 },
      ]}
    />
  );
}

/**
 * Orders created and delivered per Tashkent day (orders screen). Like the revenue chart, a
 * one-day period gets the hint to pick a longer one.
 */
export function OrdersCountChart({ rows, height }: { rows: Rows; height?: number }) {
  const t = useTranslations();
  if (rows.length < 2) return <ChartNote oneDay={rows.length === 1} />;
  const chart = ordersCountChart(rows, {
    created: t('admin.orders.chart.createdLegend'),
    delivered: t('admin.orders.chart.deliveredLegend'),
    count: (count) => t('admin.dashboard.charts.tip.count', { count: formatCount(count) }),
  });
  return (
    <AreaChart
      label={t('admin.orders.chart.countTitle')}
      series={chart.series}
      yLabels={countAxis(chart.top)}
      xTicks={chart.xTicks}
      points={chart.points}
      height={height}
    />
  );
}
