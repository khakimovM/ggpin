import { useTranslations } from 'use-intl';
import { formatCount } from '../../lib/format';
import type { TipText } from './dashboard-model';

/** The words of the dashboard chart readouts, from the admin catalog. */
export function useTipText(): TipText {
  const t = useTranslations();
  return {
    som: t('admin.money.som'),
    revenue: t('admin.dashboard.charts.revenueLegend'),
    profit: t('admin.dashboard.charts.profitLegend'),
    orders: t('admin.dashboard.charts.tip.orders'),
    amount: t('admin.dashboard.charts.tip.amount'),
    topups: t('admin.dashboard.charts.tip.topups'),
    count: (count) => t('admin.dashboard.charts.tip.count', { count: formatCount(count) }),
  };
}
