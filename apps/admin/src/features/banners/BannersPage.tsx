import { BANNER_MAX_COUNT, isBannerHref, type AdminBanner } from '@repo/shared';
import { Button, DataTable, Icon, type DataTableColumn } from '@repo/ui';
import { GalleryHorizontal, Pencil, Plus, Power, PowerOff, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { formatCount } from '../../lib/format';
import { ListEmpty, LoadError } from '../common/ListStates';
import { PageHeader } from '../common/PageHeader';
import { SectionGate } from '../common/SectionGate';
import { Tag } from '../common/Tag';
import { tableState } from '../common/table-state';
import { useAdminAction } from '../common/use-admin-action';
import { BannerDeleteDialog, BannerToggleDialog } from './BannerActionDialogs';
import { BannerEditDialog } from './BannerEditDialog';
import { BannerThumb } from './BannerThumb';
import { nextSortOrder, useBannerList } from './banner-queries';

type Open =
  { kind: 'new' } | { kind: 'edit' | 'toggle' | 'delete'; banner: AdminBanner } | { kind: 'none' };

const byOrder = (a: AdminBanner, b: AdminBanner) =>
  a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);

function Banners() {
  const t = useTranslations();
  const act = useAdminAction();
  const query = useBannerList();
  const [open, setOpen] = useState<Open>({ kind: 'none' });
  const rows = query.data === undefined ? undefined : [...query.data].sort(byOrder);
  const canCreate = act.can('banners.create');
  const canEdit = act.can('banners.update');
  const canDelete = act.can('banners.delete');
  const full = rows !== undefined && rows.length >= BANNER_MAX_COUNT;
  const close = (next: boolean) => {
    if (!next) setOpen({ kind: 'none' });
  };
  const newButton = canCreate ? (
    <Button
      size="sm"
      disabled={full || rows === undefined}
      onClick={() => setOpen({ kind: 'new' })}
    >
      <Icon icon={Plus} size={14} />
      {t('admin.banner.list.new')}
    </Button>
  ) : null;
  const columns: DataTableColumn<AdminBanner>[] = [
    {
      id: 'order',
      header: t('admin.banner.list.col.order'),
      cell: (row) => <span className="font-mono font-bold tabular-nums">{row.sortOrder}</span>,
    },
    {
      id: 'preview',
      header: t('admin.banner.list.col.preview'),
      cell: (row) => <BannerThumb banner={row} />,
    },
    {
      id: 'title',
      header: t('admin.banner.list.col.title'),
      cell: (row) => (
        <span className="flex max-w-[360px] flex-col gap-0.5">
          <span className="line-clamp-2 font-bold">{row.titleUz}</span>
          {row.textUz === null ? null : (
            <span className="line-clamp-1 text-xs text-foreground-muted">{row.textUz}</span>
          )}
        </span>
      ),
    },
    {
      id: 'status',
      header: t('admin.banner.list.col.status'),
      cell: (row) => (
        <Tag tone={row.isActive ? 'ok' : 'mute'}>
          {t(row.isActive ? 'admin.banner.list.active' : 'admin.banner.list.inactive')}
        </Tag>
      ),
    },
    {
      id: 'link',
      header: t('admin.banner.list.col.link'),
      cell: (row) =>
        row.button === null ? (
          <span className="text-foreground-muted">
            <span aria-hidden="true">—</span>
            <span className="sr-only">{t('admin.banner.list.noButton')}</span>
          </span>
        ) : (
          <span className="flex max-w-[240px] flex-col gap-0.5">
            <span className="text-xs font-bold">{row.button.textUz}</span>
            <code className="truncate text-xs text-foreground-secondary">{row.button.href}</code>
            {/* A link saved under an older, looser rule: the editor refuses it until fixed. */}
            {isBannerHref(row.button.href) ? null : (
              <Tag tone="bad">{t('admin.banner.list.hrefBroken')}</Tag>
            )}
          </span>
        ),
    },
  ];
  if (canEdit || canDelete) {
    columns.push({
      id: 'actions',
      header: t('admin.banner.list.col.actions'),
      cell: (row) => (
        <span className="flex flex-wrap gap-1.5">
          {canEdit ? (
            <>
              <Button
                variant="outline"
                size="sm"
                aria-label={t('admin.banner.list.editOf', { title: row.titleUz })}
                onClick={() => setOpen({ kind: 'edit', banner: row })}
              >
                <Icon icon={Pencil} size={14} />
                {t('admin.banner.list.edit')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-label={t(
                  row.isActive ? 'admin.banner.list.turnOffOf' : 'admin.banner.list.turnOnOf',
                  { title: row.titleUz },
                )}
                onClick={() => setOpen({ kind: 'toggle', banner: row })}
              >
                <Icon icon={row.isActive ? PowerOff : Power} size={14} />
                {t(row.isActive ? 'admin.banner.list.turnOff' : 'admin.banner.list.turnOn')}
              </Button>
            </>
          ) : null}
          {canDelete ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('admin.banner.list.deleteOf', { title: row.titleUz })}
              onClick={() => setOpen({ kind: 'delete', banner: row })}
            >
              <Icon icon={Trash2} size={14} />
              {t('admin.banner.list.delete')}
            </Button>
          ) : null}
        </span>
      ),
    });
  }
  const activeCount = rows?.filter((row) => row.isActive).length ?? 0;
  return (
    <>
      <PageHeader
        title={t('admin.nav.banners')}
        sub={
          rows === undefined
            ? undefined
            : t('admin.banner.list.sub', {
                count: formatCount(rows.length),
                max: BANNER_MAX_COUNT,
                active: formatCount(activeCount),
              })
        }
        actions={newButton}
      />
      <p className="m-0 -mt-1 text-xs leading-4 font-semibold text-foreground-muted">
        {canCreate
          ? full
            ? t('admin.banner.list.full', { max: BANNER_MAX_COUNT })
            : t('admin.banner.list.siteNote')
          : t('admin.banner.list.readOnly')}
      </p>
      <DataTable
        label={t('admin.nav.banners')}
        columns={columns}
        rows={rows ?? []}
        rowKey={(row) => row.id}
        state={tableState(query, rows?.length)}
        minWidth={canEdit ? 980 : 760}
        loadingLabel={t('admin.states.loading')}
        empty={
          <ListEmpty
            icon={GalleryHorizontal}
            title={t('admin.banner.list.empty')}
            description={t('admin.banner.list.emptyBody')}
            action={newButton ?? undefined}
          />
        }
        error={
          <LoadError
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        }
      />
      <BannerEditDialog
        banner={open.kind === 'edit' ? open.banner : null}
        nextSort={nextSortOrder(rows ?? [])}
        open={open.kind === 'new' || open.kind === 'edit'}
        onOpenChange={close}
      />
      {open.kind === 'toggle' ? (
        <BannerToggleDialog banner={open.banner} open onOpenChange={close} />
      ) : null}
      {open.kind === 'delete' ? (
        <BannerDeleteDialog banner={open.banner} open onOpenChange={close} />
      ) : null}
    </>
  );
}

export function BannersPage() {
  const t = useTranslations();
  return (
    <SectionGate permission="banners.read" title={t('admin.nav.banners')}>
      <Banners />
    </SectionGate>
  );
}
