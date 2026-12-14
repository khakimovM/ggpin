import type { AdminDashboardResponse } from '@repo/shared';
import { BarChart, DonutChart } from '@repo/ui';
import { useTranslations } from 'use-intl';
import { formatCount } from '../../lib/format';
import { Panel } from '../common/Panel';
import { ChartNote } from './ChartNote';
import { RevenueChart, RevenueLegend } from './RevenueChart';
import { bankBars, productSlices } from './dashboard-model';
import { useTipText } from './use-tip-text';

interface Props {
  charts: AdminDashboardResponse['charts'];
}

/**
 * The chart row of the dashboard: revenue and profit, product share, top-ups by bank. Each chart
 * reads out its day / product / bank on hover and on keyboard focus (so'm through formatMoney).
 */
export function DashboardCharts({ charts }: Props) {
  const t = useTranslations();
  const tip = useTipText();
  const products = productSlices(charts.productShare, tip);
  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Panel title={t('admin.dashboard.charts.revenue')} aside={<RevenueLegend />}>
        <RevenueChart rows={charts.revenue} />
      </Panel>
      <Panel title={t('admin.dashboard.charts.products')}>
        {products.total === 0 ? (
          <ChartNote />
        ) : (
          <DonutChart
            label={t('admin.dashboard.charts.products')}
            slices={products.slices}
            total={formatCount(products.total)}
            totalCaption={t('admin.dashboard.charts.ordersCaption')}
          />
        )}
      </Panel>
      <Panel title={t('admin.dashboard.charts.banks')}>
        {charts.topupBankShare.length === 0 ? (
          <ChartNote />
        ) : (
          <BarChart
            label={t('admin.dashboard.charts.banks')}
            rows={bankBars(charts.topupBankShare, tip.som, tip)}
          />
        )}
      </Panel>
    </div>
  );
}
