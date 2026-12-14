import type { AdminDashboardResponse } from '@repo/shared';
import { AreaChart, KpiCard, cn, type ChartTone } from '@repo/ui';
import { ArrowDownToLine, ShoppingCart, UserPlus, Users, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { formatCount } from '../../lib/format';
import { Panel } from '../common/Panel';
import { ChartLegend } from '../dashboard/ChartLegend';
import { ChartNote } from '../dashboard/ChartNote';
import {
  growthPoints,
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

function GrowthChart({ growth }: { growth: AdminDashboardResponse['users']['growth'] }) {
  const t = useTranslations();
  // The day under the crosshair, so its bar lifts with it (one readout for both marks).
  const [active, setActive] = useState<number | null>(null);
  const chart = userGrowthChart(growth);
  const last = growth[growth.length - 1];
  const newTotal = growth.reduce((sum, row) => sum + row.newCount, 0);
  const totalLabel = t('admin.dashboard.users.totalLegend');
  const newLabel = t('admin.dashboard.users.newLegend');
  return (
    <div className="flex flex-col gap-2">
      <ChartLegend
        items={[
          { label: totalLabel, tone: 7 },
          { label: newLabel, tone: 2 },
        ]}
      />
      <AreaChart
        label={t('admin.dashboard.users.chartLabel', {
          total: formatCount(last?.totalCount ?? 0),
          count: formatCount(newTotal),
        })}
        series={chart.series}
        yLabels={chart.yLabels}
        xTicks={chart.xTicks}
        points={growthPoints(growth, { total: totalLabel, new: newLabel })}
        onActiveChange={setActive}
        height={150}
      />
      {/* Daily new users under the same days; their figures are in the chart's readout. */}
      <div aria-hidden="true" className="grid grid-cols-[40px_minmax(0,1fr)] gap-1.5">
        <span className="text-right text-[10px] leading-3 font-semibold text-foreground-muted tabular-nums">
          {formatCount(chart.barTop)}
        </span>
        <div
          className={cn(
            'flex h-12 items-end border-b border-border',
            chart.bars.length <= DENSE_BARS && 'gap-px',
          )}
        >
          {chart.bars.map((bar, index) => (
            <span
              key={bar.day}
              data-active={active === index ? '' : undefined}
              className={cn(
                'min-w-0 flex-1 rounded-t-[2px] bg-chart-2 transition-opacity duration-150',
                active !== null && active !== index && 'opacity-40',
              )}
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
  /** The title row's right side (the period picker of the users screen). */
  aside?: ReactNode;
}

/**
 * "Foydalanuvchilar statistikasi" (users screen): the users tiles, the change against the
 * previous window, and the growth chart with its readout. A one-day period has a single point, so
 * the chart gives way to the hint (as the revenue one).
 */
export function UsersPanel({ users, newUsersCount, aside }: Props) {
  const t = useTranslations();
  const empty = users.totalCount === 0 || users.growth.length === 0;
  return (
    <Panel id="users-stats" title={t('admin.dashboard.users.title')} aside={aside}>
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
      {empty || users.growth.length === 1 ? (
        <ChartNote oneDay={!empty} />
      ) : (
        <GrowthChart growth={users.growth} />
      )}
    </Panel>
  );
}
