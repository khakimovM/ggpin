import { KpiCard, Skeleton, cn } from '@repo/ui';
import {
  ArrowDownToLine,
  CircleCheck,
  ShoppingBag,
  Timer,
  TrendingUp,
  UserPlus,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useListParams } from '../../lib/list-params';
import { LoadError } from '../common/ListStates';
import { PageHeader } from '../common/PageHeader';
import { SectionGate } from '../common/SectionGate';
import { AlertsPanel } from './AlertsPanel';
import { DashboardCharts } from './DashboardCharts';
import { DashboardPeriodPicker } from './DashboardPeriodPicker';
import { REFETCH_DIM } from './DashboardSection';
import { durationParts, kpiViews, type KpiView } from './dashboard-model';
import {
  DASHBOARD_PERIOD_IDS,
  DEFAULT_DASHBOARD_PERIOD,
  dashboardQuery,
  type DashboardPeriodId,
  type DashboardQuery,
} from './dashboard-period';
import { useDashboard } from './use-dashboard';

// The period lives in the URL (a reload and a shared link keep it); 30 days when there is none.
export const DASHBOARD_SPEC = {
  period: { default: DEFAULT_DASHBOARD_PERIOD, values: DASHBOARD_PERIOD_IDS },
  from: { default: '', maxLength: 10 },
  to: { default: '', maxLength: 10 },
} as const;

const asPeriod = (value: string): DashboardPeriodId =>
  DASHBOARD_PERIOD_IDS.find((id) => id === value) ?? DEFAULT_DASHBOARD_PERIOD;

const KPI_ICON: Record<KpiView['id'], LucideIcon> = {
  revenue: TrendingUp,
  profit: Wallet,
  orders: ShoppingBag,
  deliveryRate: CircleCheck,
  avgDelivery: Timer,
  newUsers: UserPlus,
  topups: ArrowDownToLine,
};

function Dashboard() {
  const t = useTranslations();
  const { values, set } = useListParams(DASHBOARD_SPEC);
  const now = new Date();
  const selection = { period: asPeriod(values.period), from: values.from, to: values.to };
  const apiQuery = dashboardQuery(selection, now);
  // A range still being typed (or wrong) asks nothing new: the last good period's figures and the
  // alerts stay in view, dimmed, while the picker says what is wrong with the range.
  const [lastGood, setLastGood] = useState<DashboardQuery>({ period: 'month' });
  if (apiQuery !== null && JSON.stringify(apiQuery) !== JSON.stringify(lastGood)) {
    setLastGood(apiQuery);
  }
  const query = useDashboard(apiQuery ?? lastGood, 60_000);
  const data = query.data;
  const dim = apiQuery === null || query.isPlaceholderData;
  const avg = data?.kpi.avgDeliverySec;
  const avgText =
    avg === null || avg === undefined ? '—' : t('admin.dashboard.duration', durationParts(avg));
  return (
    <>
      <PageHeader
        title={t('admin.nav.dashboard')}
        actions={<DashboardPeriodPicker selection={selection} onChange={set} now={now} />}
      />
      {data === undefined ? (
        query.isError ? (
          <div className="rounded-md border border-border bg-card">
            <LoadError
              error={query.error}
              onRetry={() => void query.refetch()}
              retrying={query.isFetching}
            />
          </div>
        ) : (
          <div role="status" aria-label={t('admin.states.loading')} className="flex flex-col gap-3">
            <Skeleton className="h-[100px] rounded-md" />
            <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5">
              {Array.from({ length: 7 }, (_, index) => (
                <Skeleton key={index} className="h-[76px] rounded-md" />
              ))}
            </div>
            <Skeleton className="h-[260px] rounded-md" />
          </div>
        )
      ) : (
        <div
          aria-busy={query.isPlaceholderData}
          className={cn('flex flex-col gap-4', dim && REFETCH_DIM)}
        >
          <AlertsPanel alerts={data.alerts} updatedAt={query.dataUpdatedAt} />
          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5">
            {kpiViews(data.kpi).map((kpi) => (
              <KpiCard
                key={kpi.id}
                label={t(`admin.dashboard.kpi.${kpi.id}`)}
                icon={KPI_ICON[kpi.id]}
                tone={kpi.tone}
                value={kpi.id === 'avgDelivery' ? avgText : kpi.value}
                unit={
                  kpi.unit === 'som'
                    ? ` ${t('admin.money.som')}`
                    : kpi.unit === 'percent'
                      ? '%'
                      : undefined
                }
              />
            ))}
          </div>
          <DashboardCharts charts={data.charts} />
        </div>
      )}
    </>
  );
}

export function DashboardPage() {
  const t = useTranslations();
  return (
    <SectionGate permission="dashboard.read" title={t('admin.nav.dashboard')}>
      <Dashboard />
    </SectionGate>
  );
}
