import { useTranslations } from 'use-intl';

/**
 * The text a chart shows instead of its plot: no data in the period, or (`oneDay`) a single day,
 * which a daily line cannot draw, with the hint to pick a longer period.
 */
export function ChartNote({ oneDay = false }: { oneDay?: boolean }) {
  const t = useTranslations();
  return (
    <p className="m-0 py-8 text-center text-xs leading-4 font-semibold text-foreground-muted">
      {oneDay ? t('admin.dashboard.charts.todayHint') : t('admin.dashboard.charts.noData')}
    </p>
  );
}
