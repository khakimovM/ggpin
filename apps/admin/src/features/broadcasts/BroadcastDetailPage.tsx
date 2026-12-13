import type { AdminBroadcast } from '@repo/shared';
import { Skeleton } from '@repo/ui';
import { ArrowLeft, MessageSquareOff } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { useTranslations } from 'use-intl';
import { isApiError } from '../../lib/api/errors';
import { formatDateTime } from '../../lib/format';
import { adminMediaSrc } from '../catalog/product-image-file';
import { ListEmpty, LoadError } from '../common/ListStates';
import { PageHeader } from '../common/PageHeader';
import { SectionGate } from '../common/SectionGate';
import { TEXT_LINK } from '../common/link-style';
import { useAdminAction } from '../common/use-admin-action';
import { BroadcastActions } from './BroadcastActions';
import { BroadcastComposer } from './BroadcastComposer';
import { BroadcastPreview } from './BroadcastPreview';
import { BroadcastReport } from './BroadcastReport';
import { BroadcastStatusTag } from './BroadcastStatusTag';
import { useBroadcast } from './broadcast-queries';

/**
 * What the saved draft says: the editor restarts from the server when this changes (a save), not
 * on a test or a refresh that only moves `updatedAt` / `testSentAt`.
 */
function contentKey(broadcast: AdminBroadcast): string {
  return JSON.stringify([
    broadcast.id,
    broadcast.textUz,
    broadcast.textRu,
    broadcast.button,
    broadcast.audience,
    broadcast.image?.sha256 ?? null,
  ]);
}

function Detail({ broadcast }: { broadcast: AdminBroadcast }) {
  const t = useTranslations();
  const act = useAdminAction();
  const editable = broadcast.status === 'DRAFT' && act.can('broadcasts.update');
  const side = (dirty: boolean) => (
    <>
      <BroadcastReport broadcast={broadcast} />
      <BroadcastActions broadcast={broadcast} dirty={dirty} />
    </>
  );
  return (
    <>
      <PageHeader
        title={t('admin.broadcast.detail.title')}
        badges={<BroadcastStatusTag status={broadcast.status} />}
        sub={t('admin.broadcast.detail.createdBy', {
          name: broadcast.createdBy.name,
          time: formatDateTime(broadcast.createdAt),
        })}
      />
      {act.can('broadcasts.update') ? null : (
        <p className="m-0 -mt-1 text-xs leading-4 font-semibold text-foreground-muted">
          {t('admin.broadcast.detail.readOnly')}
        </p>
      )}
      {editable ? (
        <BroadcastComposer key={contentKey(broadcast)} broadcast={broadcast} aside={side} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-3">{side(false)}</div>
          <BroadcastPreview
            message={{
              textUz: broadcast.textUz,
              textRu: broadcast.textRu,
              button: broadcast.button,
              imageSrc: broadcast.image === null ? undefined : adminMediaSrc(broadcast.image.url),
            }}
          />
        </div>
      )}
    </>
  );
}

function BroadcastDetail({ broadcastId }: { broadcastId: string }) {
  const t = useTranslations();
  const query = useBroadcast(broadcastId);
  let body;
  if (query.data) body = <Detail broadcast={query.data} />;
  else if (query.isError) {
    body = (
      <div className="rounded-md border border-border bg-card py-6">
        {isApiError(query.error) && query.error.code === 'NOT_FOUND' ? (
          <ListEmpty icon={MessageSquareOff} title={t('admin.broadcast.detail.notFound')} />
        ) : (
          <LoadError
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        )}
      </div>
    );
  } else {
    body = (
      <div role="status" aria-label={t('admin.states.loading')} className="flex flex-col gap-3">
        <Skeleton className="h-10 w-64 rounded-[10px]" />
        <Skeleton className="h-[320px] rounded-md" />
      </div>
    );
  }
  return (
    <>
      <Link
        to="/broadcasts"
        className={`inline-flex items-center gap-1 self-start text-xs ${TEXT_LINK}`}
      >
        <ArrowLeft size={14} aria-hidden="true" />
        {t('admin.nav.broadcasts')}
      </Link>
      {body}
    </>
  );
}

export function BroadcastDetailPage() {
  const t = useTranslations();
  const { id = '' } = useParams();
  return (
    <SectionGate permission="broadcasts.read" title={t('admin.nav.broadcasts')}>
      <BroadcastDetail key={id} broadcastId={id} />
    </SectionGate>
  );
}
