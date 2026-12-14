import type { AdminDashboardResponse } from '@repo/shared';
import { Skeleton, cn } from '@repo/ui';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { useAdmin } from '../../app/admin-context';
import { LoadError } from '../common/ListStates';
import { Panel } from '../common/Panel';
import type { DashboardQuery } from './dashboard-period';
import { useDashboard } from './use-dashboard';

/**
 * While a new period loads, the last figures stay with their plotted marks dimmed (dataviz: refetch
 * keeps the frame). Only the graphics fade: text keeps its full contrast (axe, WCAG 1.4.3).
 */
export const REFETCH_DIM = '[&_svg]:opacity-50';

interface Props {
  query: DashboardQuery;
  /** Title and right side of the panel the loading and error states are drawn in. */
  title: string;
  aside?: ReactNode;
  skeletonHeight: number;
  children: (data: AdminDashboardResponse) => ReactNode;
}

function Section({ query, title, aside, skeletonHeight, children }: Props) {
  const t = useTranslations();
  const result = useDashboard(query);
  if (result.data === undefined) {
    return (
      <Panel title={title} aside={aside}>
        {result.isError ? (
          <LoadError
            error={result.error}
            onRetry={() => void result.refetch()}
            retrying={result.isFetching}
          />
        ) : (
          <div role="status" aria-label={t('admin.states.loading')}>
            <Skeleton className="rounded-md" style={{ height: skeletonHeight }} />
          </div>
        )}
      </Panel>
    );
  }
  return (
    <div
      aria-busy={result.isPlaceholderData}
      className={cn(result.isPlaceholderData && REFETCH_DIM)}
    >
      {children(result.data)}
    </div>
  );
}

/**
 * Dashboard figures on another screen (users, orders). Only for the roles that may read the
 * dashboard (OWNER, OPERATOR): SUPPORT sees the screen without the block and asks nothing,
 * since the API would answer 404.
 */
export function DashboardSection(props: Props) {
  const me = useAdmin();
  if (!me.permissions.includes('dashboard.read')) return null;
  return <Section {...props} />;
}
