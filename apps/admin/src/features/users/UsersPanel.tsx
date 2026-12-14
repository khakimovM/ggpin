import type { AdminDashboardResponse } from '@repo/shared';
import { AreaChart, KpiCard, type ChartTone } from '@repo/ui';
import { ArrowDownToLine, ShoppingCart, UserPlus, Users, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { formatCount, formatDay } from '../../lib/format';
import { Panel } from '../common/Panel';
import {
  newUsersChange,
  userGrowthChart,
  userTiles,
  type UserChange,
  type UserTileView,
} from './user-growth-model';

const TILE: Record<UserTileView['id'], { icon: LucideIcon; tone: ChartTone }> = {
  total: { icon: Users, tone: 7 },
  new: { icon: UserPlus, tone: 2 },
  buyers: { icon: ShoppingCart, tone: 4 },
  toppedUp: { icon: ArrowDownToLine, tone: 1 },
};

const CHANGE_TONE: Record<UserChange['kind'], string> = {
  up: 'text-success-text',
  down: 'text-danger-text',
  flat: 'text-foreground-secondary',
  fromZero: 'text-foreground-secondary',
};

function ChangeNote({ change }: { change: UserChange }) {
  const t = useTranslations();
  const text =
    change.kind === 'fromZero'
      ? t('admin.dashboard.users.change.fromZero')
      : change.kind === 'flat'
        ? t('admin.dashboard.users.change.flat', { previous: formatCount(change.previous) })
        : t(`admin.dashboard.users.change.${change.kind}`, {
            percent: formatCount(change.percent),
            previous: formatCount(change.previous),
          });
  return (
    <p
      className={`m-0 text-[11px] leading-[14px] font-bold tabular-nums ${CHANGE_TONE[change.kind]}`}
    >
      {text}
    </p>
  );
}

/** Above this many days the bars touch: a 1 px gap each would not fit a phone-wide panel. */
const DENSE_BARS = 60;

function Legend({ label, tone }: { label: string; tone: 'bg-chart-7' | 'bg-chart-2' }) {
  return (
    <span className="flex items-center gap-[5px]">
      <span className={`h-[3px] w-2.5 rounded-[2px] ${tone}`} />
      {label}
    </span>
  );
}

function GrowthChart({ growth }: { growth: AdminDashboardResponse['users']['growth'] }) {
  const t = useTranslations();
  const chart = userGrowthChart(growth);
  const last = growth[growth.length - 1];
  const newTotal = growth.reduce((sum, row) => sum + row.newCount, 0);
  return (
    <div className="flex flex-col gap-2">
      <AreaChart
        label={t('admin.dashboard.users.chartLabel', {
          total: formatCount(last?.totalCount ?? 0),
          count: formatCount(newTotal),
        })}
        series={chart.series}
        yLabels={chart.yLabels}
        xLabels={chart.xLabels}
        height={150}
      />
      {/* Daily new users under the same days; the area chart's label already says the totals. */}
      <div aria-hidden="true" className="grid grid-cols-[40px_minmax(0,1fr)] gap-1.5">
        <span className="text-right text-[10px] leading-3 font-semibold text-foreground-muted tabular-nums">
          {formatCount(chart.barTop)}
        </span>
        <div
          className={`flex h-12 items-end border-b border-border ${chart.bars.length <= DENSE_BARS ? 'gap-px' : ''}`}
        >
          {chart.bars.map((bar) => (
            <span
              key={bar.day}
              title={`${formatDay(bar.day)}: ${formatCount(bar.count)}`}
              className="min-w-0 flex-1 rounded-t-[2px] bg-chart-2"
              style={{ height: `${(Math.min(1, bar.ratio) * 100).toFixed(1)}%` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

interface Props {
  users: AdminDashboardResponse['users'];
  newUsersCount: number;
  /** The "today" period: one daily point, so the chart gives way to a hint (as the revenue one). */
  today: boolean;
}

/** "Foydalanuvchilar statistikasi": the users tiles, the change, and the growth chart. */
export function UsersPanel({ users, newUsersCount, today }: Props) {
  const t = useTranslations();
  const empty = users.totalCount === 0;
  return (
    <Panel
      id="dashboard-users"
      title={t('admin.dashboard.users.title')}
      aside={
        today || empty ? null : (
          <span className="flex gap-3 text-[11px] leading-[14px] font-bold text-foreground-secondary">
            <Legend label={t('admin.dashboard.users.totalLegend')} tone="bg-chart-7" />
            <Legend label={t('admin.dashboard.users.newLegend')} tone="bg-chart-2" />
          </span>
        )
      }
    >
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5">
        {userTiles(users, newUsersCount).map((tile) => (
          <KpiCard
            key={tile.id}
            label={t(`admin.dashboard.users.kpi.${tile.id}`)}
            icon={TILE[tile.id].icon}
            tone={TILE[tile.id].tone}
            value={tile.value}
          />
        ))}
      </div>
      <ChangeNote change={newUsersChange(newUsersCount, users.previousNewCount)} />
      {empty ? (
        <p className="m-0 py-6 text-center text-xs leading-4 font-semibold text-foreground-muted">
          {t('admin.dashboard.charts.noData')}
        </p>
      ) : today ? (
        <p className="m-0 py-6 text-center text-xs leading-4 font-semibold text-foreground-muted">
          {t('admin.dashboard.charts.todayHint')}
        </p>
      ) : (
        <GrowthChart growth={users.growth} />
      )}
    </Panel>
  );
}
