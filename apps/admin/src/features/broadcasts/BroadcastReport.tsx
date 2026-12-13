import type { AdminBroadcast } from '@repo/shared';
import { Icon } from '@repo/ui';
import { Moon, RefreshCw } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { formatCount, formatDateTime, formatTime } from '../../lib/format';
import { KeyValues } from '../common/KeyValues';
import { Panel } from '../common/Panel';
import { BroadcastStatusTag } from './BroadcastStatusTag';
import { useAudienceLabel } from './use-audience-label';

/** Processed recipients as a whole percent of `total` (0..100). */
export function progressPercent(processed: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.floor((processed * 100) / total));
}

/**
 * The broadcast's state (AdminOps.dc.html `broadcast` sending block): status, audience, who it
 * reaches, the test and the run times, then the report (delivered / failed / blocked the bot) with
 * the progress while SENDING and the quiet-hours pause when the server reports one.
 */
export function BroadcastReport({ broadcast }: { broadcast: AdminBroadcast }) {
  const t = useTranslations();
  const audienceLabel = useAudienceLabel();
  const when = (iso: string | null) => (iso === null ? '—' : formatDateTime(iso));
  const processed = broadcast.sentCount + broadcast.failCount + broadcast.blockedCount;
  const total = broadcast.recipientCount;
  const sending = broadcast.status === 'SENDING';
  const percent = total === null ? null : progressPercent(processed, total);
  return (
    <Panel title={t('admin.broadcast.detail.facts')}>
      <KeyValues
        rows={[
          {
            key: 'status',
            label: t('admin.broadcast.detail.facts'),
            value: <BroadcastStatusTag status={broadcast.status} />,
          },
          {
            key: 'audience',
            label: t('admin.broadcast.detail.audience'),
            value: audienceLabel(broadcast.audience),
          },
          {
            key: 'recipients',
            label: t('admin.broadcast.detail.recipients'),
            value: total === null ? '—' : formatCount(total),
          },
          {
            key: 'test',
            label: t('admin.broadcast.detail.testSentAt'),
            value:
              broadcast.testSentAt === null
                ? t('admin.broadcast.detail.notTested')
                : formatDateTime(broadcast.testSentAt),
          },
          {
            key: 'started',
            label: t('admin.broadcast.detail.started'),
            value: when(broadcast.startedAt),
          },
          {
            key: 'finished',
            label: t('admin.broadcast.detail.finished'),
            value: when(broadcast.finishedAt),
          },
        ]}
      />
      {broadcast.pausedUntil === null ? null : (
        <p
          role="status"
          className="m-0 flex items-center gap-2 rounded-[10px] bg-warning-soft px-3 py-2 text-xs leading-4 font-bold text-warning-text"
        >
          <Icon icon={Moon} size={14} />
          {t('admin.broadcast.detail.paused', {
            time: formatTime(broadcast.pausedUntil).slice(0, 5),
          })}
        </p>
      )}
      {broadcast.startedAt === null ? null : (
        <div className="flex flex-col gap-2 rounded-[10px] bg-muted p-3">
          <h3 className="m-0 text-xs leading-4 font-extrabold">
            {t('admin.broadcast.detail.report')}
          </h3>
          {sending && total !== null && percent !== null ? (
            <>
              <span className="flex justify-between gap-2 text-xs leading-4 font-extrabold tabular-nums">
                <span>{t('admin.broadcast.detail.progress', { done: processed, total })}</span>
                <span>{t('admin.broadcast.detail.percent', { percent })}</span>
              </span>
              <span
                role="progressbar"
                aria-label={t('admin.broadcast.detail.progress', { done: processed, total })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-2 overflow-hidden rounded-[4px] bg-card"
              >
                <span
                  className="block h-full bg-primary transition-[width] duration-base ease-standard motion-reduce:transition-none"
                  style={{ width: `${percent}%` }}
                />
              </span>
            </>
          ) : null}
          <dl className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-[11px] leading-[14px] font-semibold text-foreground-secondary tabular-nums">
            {(
              [
                ['sent', '✓', broadcast.sentCount],
                ['blocked', '⛔', broadcast.blockedCount],
                ['failed', '⚠', broadcast.failCount],
              ] as const
            ).map(([key, mark, value]) => (
              <div key={key} className="flex gap-1">
                <dt>
                  <span aria-hidden="true">{mark} </span>
                  {t(`admin.broadcast.detail.${key}`)}
                </dt>
                <dd className="m-0 font-extrabold text-foreground">{formatCount(value)}</dd>
              </div>
            ))}
          </dl>
          {sending ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] leading-[14px] font-semibold text-foreground-muted">
              <Icon icon={RefreshCw} size={12} />
              {t('admin.broadcast.detail.autoRefresh')}
            </span>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
