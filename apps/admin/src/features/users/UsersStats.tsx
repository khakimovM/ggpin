import { useSearchParams } from 'react-router';
import { useTranslations } from 'use-intl';
import { readListParams } from '../../lib/list-params';
import { DashboardPeriodPicker } from '../dashboard/DashboardPeriodPicker';
import { DashboardSection } from '../dashboard/DashboardSection';
import { dashboardQuery } from '../dashboard/dashboard-period';
import { UsersPanel } from './UsersPanel';

/** The periods of the users block: whole days only, since one day draws no growth line. */
export const USER_STATS_PERIODS = ['week', 'month', 'quarter'] as const;
export type UserStatsPeriod = (typeof USER_STATS_PERIODS)[number];

// Its own URL param, outside the users list's filters: changing it keeps the list's page, and
// clearing the list's filters keeps it (PR #72 review).
const STATS_SPEC = { stats: { default: 'month', values: USER_STATS_PERIODS } } as const;

/**
 * "Foydalanuvchilar statistikasi" on the users screen (moved from the dashboard, owner
 * 2026-12-14): the dashboard's users block for 7, 30 or 90 days, with its own period pills.
 */
export function UsersStats() {
  const t = useTranslations();
  const [search, setSearch] = useSearchParams();
  const period: UserStatsPeriod =
    USER_STATS_PERIODS.find((id) => id === readListParams(search, STATS_SPEC).stats) ?? 'month';
  const onPeriod = (next: UserStatsPeriod) =>
    setSearch(
      (current) => {
        const out = new URLSearchParams(current);
        if (next === STATS_SPEC.stats.default) out.delete('stats');
        else out.set('stats', next);
        return out;
      },
      { replace: true },
    );
  const now = new Date();
  // A preset always makes a valid query; the fallback only satisfies the type.
  const query = dashboardQuery({ period, from: '', to: '' }, now) ?? { period: 'month' };
  const picker = (
    <DashboardPeriodPicker
      selection={{ period, from: '', to: '' }}
      onChange={(patch) =>
        onPeriod(USER_STATS_PERIODS.find((id) => id === patch.period) ?? 'month')
      }
      now={now}
      presets={USER_STATS_PERIODS}
      presetsOnly
      label={t('admin.dashboard.users.period')}
    />
  );
  return (
    <DashboardSection
      query={query}
      title={t('admin.dashboard.users.title')}
      aside={picker}
      skeletonHeight={300}
    >
      {(data) => (
        <UsersPanel users={data.users} newUsersCount={data.kpi.newUsersCount} aside={picker} />
      )}
    </DashboardSection>
  );
}
