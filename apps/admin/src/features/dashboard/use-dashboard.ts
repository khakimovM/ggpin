import { keepPreviousData, skipToken, useQuery } from '@tanstack/react-query';
import { getDashboard } from '../../lib/api/reads';
import { qk } from '../../lib/query-keys';
import type { DashboardQuery } from './dashboard-period';

/**
 * `GET /admin/dashboard` for one period (dashboard, users and orders screens share the cache).
 * A null query (a range still being typed) asks nothing. A new period keeps the last figures on
 * screen until its own arrive, so the charts do not flash back to skeletons.
 */
export function useDashboard(query: DashboardQuery | null, refetchInterval?: number) {
  return useQuery({
    queryKey: qk.dashboard.summary(query ?? { period: 'none' }),
    queryFn: query === null ? skipToken : ({ signal }) => getDashboard(query, signal),
    placeholderData: keepPreviousData,
    refetchInterval,
  });
}
