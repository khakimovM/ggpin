import { useTranslations } from 'use-intl';
import { formatCount } from '../../lib/format';
import { Panel } from '../common/Panel';
import { DashboardSection } from '../dashboard/DashboardSection';
import { RevenueChart, RevenueLegend } from '../dashboard/RevenueChart';
import type { DashboardQuery } from '../dashboard/dashboard-period';
import { OrdersCountChart, OrdersCountLegend } from './OrdersCountChart';

/**
 * The orders screen's analytics from the dashboard API: daily revenue and profit beside the
 * orders created and delivered per day. It follows the screen's date filter; "all" shows the last
 * 30 days and says so. Each panel is its own section over the same query (one request, shared by
 * the query cache), so loading and error states keep the two-column layout. Stacked below 1024 px.
 */
export function OrdersChart({ date }: { date: string }) {
  const t = useTranslations();
  const query: DashboardQuery = { period: date === 'today' || date === 'week' ? date : 'month' };
  const revenueTitle = t('admin.orders.chart.title');
  const countTitle = t('admin.orders.chart.countTitle');
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <DashboardSection
        query={query}
        title={revenueTitle}
        aside={<RevenueLegend />}
        skeletonHeight={200}
      >
        {(data) => (
          <Panel id="orders-chart" title={revenueTitle} aside={<RevenueLegend />}>
            {date === 'all' ? (
              <p className="m-0 text-xs leading-4 font-semibold text-foreground-muted">
                {t('admin.orders.chart.allPeriod')}
              </p>
            ) : null}
            <RevenueChart rows={data.charts.revenue} height={160} />
          </Panel>
        )}
      </DashboardSection>
      <DashboardSection
        query={query}
        title={countTitle}
        aside={<OrdersCountLegend />}
        skeletonHeight={200}
      >
        {(data) => (
          <Panel id="orders-count-chart" title={countTitle} aside={<OrdersCountLegend />}>
            <p className="m-0 text-xs leading-4 font-semibold text-foreground-secondary tabular-nums">
              {t('admin.orders.chart.summary', {
                orders: formatCount(data.kpi.ordersCount),
                delivered: formatCount(data.kpi.deliveredCount),
              })}
            </p>
            <OrdersCountChart rows={data.charts.revenue} height={160} />
          </Panel>
        )}
      </DashboardSection>
    </div>
  );
}
