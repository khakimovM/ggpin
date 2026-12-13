import { BROADCAST_STATUSES, type AdminBroadcastRow } from '@repo/shared';
import { Button, DataTable, Icon, type DataTableColumn } from '@repo/ui';
import { Image as ImageIcon, Megaphone, Plus, RefreshCw } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useTranslations } from 'use-intl';
import { formatCount, formatDateTime } from '../../lib/format';
import { useListParams } from '../../lib/list-params';
import { ClearFilters } from '../common/ClearFilters';
import { FilterPills } from '../common/FilterPills';
import { ListEmpty, LoadError } from '../common/ListStates';
import { PageHeader } from '../common/PageHeader';
import { Pager } from '../common/Pager';
import { SectionGate } from '../common/SectionGate';
import { tableState } from '../common/table-state';
import { Toolbar } from '../common/Toolbar';
import { ROW_LINK } from '../common/link-style';
import { useAdminAction } from '../common/use-admin-action';
import { BroadcastStatusTag } from './BroadcastStatusTag';
import { listRefreshMs, useBroadcastList } from './broadcast-queries';
import { useAudienceLabel } from './use-audience-label';

const STATUS_VIEWS = ['all', ...BROADCAST_STATUSES] as const;
const SPEC = { status: { default: 'all', values: STATUS_VIEWS } } as const;

const statusOf = (value: string) => BROADCAST_STATUSES.find((status) => status === value);

function NewButton() {
  const t = useTranslations();
  return (
    <Button asChild size="sm">
      <Link to="/broadcasts/new">
        <Icon icon={Plus} size={14} />
        {t('admin.broadcast.list.new')}
      </Link>
    </Button>
  );
}

function Broadcasts() {
  const t = useTranslations();
  const navigate = useNavigate();
  const act = useAdminAction();
  const audienceLabel = useAudienceLabel();
  const { values, page, set, setPage, reset } = useListParams(SPEC);
  const status = statusOf(values.status);
  const query = useBroadcastList({ status, page });
  const rows = query.data?.items;
  const canCreate = act.can('broadcasts.create');
  const columns: DataTableColumn<AdminBroadcastRow>[] = [
    {
      id: 'status',
      header: t('admin.broadcast.list.col.status'),
      cell: (row) => <BroadcastStatusTag status={row.status} />,
    },
    {
      id: 'text',
      header: t('admin.broadcast.list.col.text'),
      cell: (row) => (
        <Link to={`/broadcasts/${row.id}`} className={`${ROW_LINK} line-clamp-2 max-w-[360px]`}>
          {row.preview}
        </Link>
      ),
    },
    {
      id: 'audience',
      header: t('admin.broadcast.list.col.audience'),
      cell: (row) => audienceLabel(row.audience),
      className: 'whitespace-nowrap',
    },
    {
      id: 'image',
      header: t('admin.broadcast.list.col.image'),
      cell: (row) =>
        row.hasImage ? (
          <span className="inline-flex items-center gap-1 text-foreground-secondary">
            <Icon icon={ImageIcon} size={14} />
            <span className="sr-only">{t('admin.broadcast.list.hasImage')}</span>
          </span>
        ) : (
          <span className="text-foreground-muted">
            <span aria-hidden="true">—</span>
            <span className="sr-only">{t('admin.broadcast.list.noImage')}</span>
          </span>
        ),
    },
    {
      id: 'report',
      header: t('admin.broadcast.list.col.report'),
      cell: (row) =>
        row.startedAt === null ? (
          '—'
        ) : (
          <span
            className="whitespace-nowrap tabular-nums"
            title={t('admin.broadcast.list.report', {
              sent: row.sentCount,
              failed: row.failCount,
              blocked: row.blockedCount,
            })}
          >
            <span className="sr-only">
              {t('admin.broadcast.list.report', {
                sent: row.sentCount,
                failed: row.failCount,
                blocked: row.blockedCount,
              })}
            </span>
            <span aria-hidden="true">
              <span className="text-success-text">✓ {formatCount(row.sentCount)}</span>
              {' · '}
              <span className="text-danger-text">⚠ {formatCount(row.failCount)}</span>
              {' · '}
              <span className="text-foreground-muted">⛔ {formatCount(row.blockedCount)}</span>
            </span>
          </span>
        ),
    },
    {
      id: 'created',
      header: t('admin.broadcast.list.col.created'),
      cell: (row) => formatDateTime(row.createdAt),
      className: 'whitespace-nowrap',
    },
    {
      id: 'started',
      header: t('admin.broadcast.list.col.started'),
      cell: (row) => (row.startedAt === null ? '—' : formatDateTime(row.startedAt)),
      className: 'whitespace-nowrap text-foreground-secondary',
    },
    {
      id: 'finished',
      header: t('admin.broadcast.list.col.finished'),
      cell: (row) => (row.finishedAt === null ? '—' : formatDateTime(row.finishedAt)),
      className: 'whitespace-nowrap text-foreground-secondary',
    },
  ];
  const filtered = status !== undefined;
  return (
    <>
      <PageHeader title={t('admin.nav.broadcasts')} actions={canCreate ? <NewButton /> : null} />
      <Toolbar>
        <FilterPills
          label={t('admin.broadcast.list.statusFilter')}
          value={values.status}
          onChange={(next) => set({ status: next })}
          options={STATUS_VIEWS.map((value) => ({
            value,
            label: value === 'all' ? t('admin.list.all') : t(`admin.broadcast.status.${value}`),
          }))}
        />
        {listRefreshMs(rows) === false ? null : (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 text-xs leading-4 font-semibold text-info-text"
          >
            <Icon icon={RefreshCw} size={13} />
            {t('admin.broadcast.list.autoRefresh')}
          </span>
        )}
      </Toolbar>
      <DataTable
        label={t('admin.nav.broadcasts')}
        columns={columns}
        rows={rows ?? []}
        rowKey={(row) => row.id}
        state={tableState(query, rows?.length)}
        minWidth={980}
        onRowClick={(row) => void navigate(`/broadcasts/${row.id}`)}
        loadingLabel={t('admin.states.loading')}
        empty={
          filtered ? (
            <ListEmpty
              icon={Megaphone}
              title={t('admin.broadcast.list.emptyFiltered')}
              description={t('admin.list.emptyFiltered')}
              action={<ClearFilters onClear={reset} />}
            />
          ) : (
            <ListEmpty
              icon={Megaphone}
              title={t('admin.broadcast.list.empty')}
              description={t('admin.broadcast.list.emptyBody')}
              action={canCreate ? <NewButton /> : undefined}
            />
          )
        }
        error={
          <LoadError
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        }
        footer={query.data ? <Pager meta={query.data.meta} onPage={setPage} /> : null}
      />
    </>
  );
}

export function BroadcastsPage() {
  const t = useTranslations();
  return (
    <SectionGate permission="broadcasts.read" title={t('admin.nav.broadcasts')}>
      <Broadcasts />
    </SectionGate>
  );
}
