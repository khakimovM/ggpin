import type { AdminDashboardResponse } from '@repo/shared';
import { AreaChart } from '@repo/ui';
import { useTranslations } from 'use-intl';
import type { CompactSom } from '../../lib/format';
import { ChartLegend } from './ChartLegend';
import { ChartNote } from './ChartNote';
import { axisValues, lossDays, revenueChart, revenuePoints } from './dashboard-model';
import { useTipText } from './use-tip-text';

type Rows = AdminDashboardResponse['charts']['revenue'];

/** The legend of the revenue chart, for the title row of its panel. */
export function RevenueLegend() {
  const t = useTranslations();
  return (
    <ChartLegend
      items={[
        { label: t('admin.dashboard.charts.revenueLegend'), tone: 1 },
        { label: t('admin.dashboard.charts.profitLegend'), tone: 3 },
      ]}
    />
  );
}

/**
 * Daily revenue and profit (dashboard, orders screen). The API's series is daily, so a one-day
 * period gets the hint to pick a longer one (R-3); a loss day is listed under the chart, which
 * starts at 0 (R-14), and its signed figure is in the day's readout.
 */
export function RevenueChart({ rows, height }: { rows: Rows; height?: number }) {
  const t = useTranslations();
  const tip = useTipText();
  if (rows.length < 2) return <ChartNote oneDay={rows.length === 1} />;
  const axis = (value: CompactSom) =>
    value.unit === 'none'
      ? value.value
      : t(`admin.dashboard.charts.${value.unit}`, { value: value.value });
  const chart = revenueChart(rows);
  const losses = lossDays(rows);
  const [top, middle] = axisValues(chart.top);
  return (
    <>
      <AreaChart
        label={t('admin.dashboard.charts.revenue')}
        series={chart.series}
        yLabels={[axis(top), axis(middle), '0']}
        xTicks={chart.xTicks}
        points={revenuePoints(rows, tip)}
        height={height}
      />
      {losses.length > 0 ? (
        <p className="m-0 text-[11px] leading-[14px] font-semibold text-danger-text tabular-nums">
          {t('admin.dashboard.charts.lossDays', { days: losses.join(' · '), som: tip.som })}
        </p>
      ) : null}
    </>
  );
}
