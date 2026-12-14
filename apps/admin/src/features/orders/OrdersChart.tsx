import { useTranslations } from 'use-intl';
import { formatCount } from '../../lib/format';
import { Panel } from '../common/Panel';
import { DashboardSection } from '../dashboard/DashboardSection';
import { RevenueChart, RevenueLegend } from '../dashboard/RevenueChart';
import type { DashboardQuery } from '../dashboard/dashboard-period';

/**
 * The orders screen's analytics: daily revenue and profit with the period's order counts, from
 * the dashboard API (the only daily series there is; per-day order counts would need a new field
 * in docs/04). It follows the screen's date filter; "all" shows the last 30 days and says so.
 */
export function OrdersChart({ date }: { date: string }) {
  const t = useTranslations();
  const query: DashboardQuery = { period: date === 'today' || date === 'week' ? date : 'month' };
  const title = t('admin.orders.chart.title');
  return (
    <DashboardSection query={query} title={title} aside={<RevenueLegend />} skeletonHeight={200}>
      {(data) => (
        <Panel id="orders-chart" title={title} aside={<RevenueLegend />}>
          <p className="m-0 text-xs leading-4 font-semibold text-foreground-secondary tabular-nums">
            {t('admin.orders.chart.summary', {
              orders: formatCount(data.kpi.ordersCount),
              delivered: formatCount(data.kpi.deliveredCount),
            })}
            {date === 'all' ? (
              <span className="text-foreground-muted"> · {t('admin.orders.chart.allPeriod')}</span>
            ) : null}
          </p>
          <RevenueChart rows={data.charts.revenue} height={160} />
        </Panel>
      )}
    </DashboardSection>
  );
}
