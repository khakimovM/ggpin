import type { AdminOrderDetailResponse } from '@repo/shared';
import { FOCUS_RING, Icon, cn } from '@repo/ui';
import { Check, ChevronDown, Copy, History } from 'lucide-react';
import { Fragment, useState } from 'react';
import { useTranslations } from 'use-intl';
import { formatDateTime } from '../../lib/format';
import { enumKey } from '../../lib/enum-text';
import { ListEmpty } from '../common/ListStates';
import { Tag } from '../common/Tag';

type Attempt = AdminOrderDetailResponse['attempts'][number];

const HEAD =
  'bg-surface text-left text-[10px] leading-[14px] font-extrabold tracking-[.06em] text-foreground-muted uppercase';

/** A long id cut to its first 10 and last 6 characters; short ones stay whole. */
export function middleCut(value: string, head = 10, tail = 6): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function tone(status: Attempt['status']) {
  if (status === 'CONFIRMED') return 'ok';
  return status === 'FAILED' || status === 'UNKNOWN' ? 'bad' : 'info';
}

type CopyState = 'idle' | 'copied' | 'failed';

function FullRef({ id, value }: { id: string; value: string }) {
  const t = useTranslations();
  const [copy, setCopy] = useState<CopyState>('idle');
  const run = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopy('copied');
    } catch {
      // No clipboard permission (an http page, a denied prompt): the text is still selectable.
      setCopy('failed');
    }
  };
  return (
    <div id={id} className="flex flex-col gap-1.5">
      <span className="text-[10px] leading-[14px] font-extrabold tracking-[.06em] text-foreground-muted uppercase">
        {t('admin.orders.detail.externalRefFull')}
      </span>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 rounded-[9px] bg-card px-2.5 py-2 font-mono text-[11px] leading-4 [overflow-wrap:anywhere] select-all">
          {value}
        </code>
        <button
          type="button"
          onClick={() => void run()}
          className={cn(
            'inline-flex h-8 flex-none items-center gap-1.5 rounded-[9px] border-[1.5px] border-border bg-card px-2.5 text-[11px] font-extrabold',
            'transition-colors duration-fast ease-standard hover:bg-muted',
            FOCUS_RING,
          )}
        >
          <Icon icon={copy === 'copied' ? Check : Copy} size={13} />
          {t('admin.orders.detail.copy')}
        </button>
      </div>
      <span role="status" className="text-[11px] leading-[14px] font-bold text-foreground-muted">
        {copy === 'copied'
          ? t('admin.orders.detail.copied')
          : copy === 'failed'
            ? t('admin.orders.detail.copyFailed')
            : null}
      </span>
    </div>
  );
}

/**
 * The fulfilment attempts of one order. Fits its card without a sideways scroll: a long external
 * id (a Fragment hash) is cut in the middle, and the row's «To‘liq ko‘rish» (or a press on the
 * row) opens the whole value under it, with a copy button.
 */
export function AttemptsTable({ attempts }: { attempts: readonly Attempt[] }) {
  const t = useTranslations();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpen((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  if (attempts.length === 0) {
    return <ListEmpty icon={History} title={t('admin.orders.detail.noAttempts')} />;
  }
  return (
    <table
      aria-label={t('admin.orders.detail.attempts')}
      className="w-full table-fixed border-collapse text-xs leading-4 font-semibold tabular-nums"
    >
      <colgroup>
        <col className="w-8" />
        <col className="w-[84px]" />
        <col className="w-[104px]" />
        <col />
        <col className="w-[16%]" />
        <col className="w-[88px]" />
      </colgroup>
      <thead>
        <tr className={HEAD}>
          <th scope="col" className="py-2.5 pr-2 pl-3.5 font-extrabold">
            #
          </th>
          <th scope="col" className="px-2 py-2.5 font-extrabold">
            {t('admin.orders.col.adapter')}
          </th>
          <th scope="col" className="px-2 py-2.5 font-extrabold">
            {t('admin.orders.col.status')}
          </th>
          <th scope="col" className="px-2 py-2.5 font-extrabold">
            {t('admin.orders.detail.externalRef')}
          </th>
          <th scope="col" className="px-2 py-2.5 font-extrabold">
            {t('admin.orders.detail.error')}
          </th>
          <th scope="col" className="py-2.5 pr-3.5 pl-2 font-extrabold">
            {t('admin.orders.col.date')}
          </th>
        </tr>
      </thead>
      <tbody>
        {attempts.map((a) => {
          const ref = a.externalRef;
          const expanded = ref !== null && open.has(a.id);
          const panelId = `attempt-ref-${a.id}`;
          return (
            <Fragment key={a.id}>
              <tr
                data-testid="attempt-row"
                className={cn(
                  'border-t border-border align-top',
                  ref !== null && 'cursor-pointer hover:bg-surface',
                )}
                onClick={(event) => {
                  if (ref === null) return;
                  if (event.target instanceof Element && event.target.closest('button')) return;
                  toggle(a.id);
                }}
              >
                <td className="py-3 pr-2 pl-3.5">{a.attemptNo}</td>
                <td className="px-2 py-3 font-mono text-[11px] break-words">{a.adapter}</td>
                <td className="px-2 py-2.5">
                  <Tag tone={tone(a.status)}>{t(enumKey('attemptStatus', a.status))}</Tag>
                </td>
                <td className="px-2 py-2">
                  {ref === null ? (
                    <span className="inline-block py-1">—</span>
                  ) : (
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <code className="py-1 font-mono text-[11px] whitespace-nowrap" title={ref}>
                        {middleCut(ref)}
                      </code>
                      {ref.length > 17 ? (
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-controls={expanded ? panelId : undefined}
                          onClick={() => toggle(a.id)}
                          className={cn(
                            'inline-flex h-6 items-center gap-1 rounded-xs px-1 text-[11px] font-extrabold text-primary-soft-foreground hover:underline',
                            FOCUS_RING,
                          )}
                        >
                          {t(
                            expanded
                              ? 'admin.orders.detail.hideFull'
                              : 'admin.orders.detail.showFull',
                          )}
                          <Icon
                            icon={ChevronDown}
                            size={12}
                            className={cn(
                              'transition-transform duration-fast ease-standard motion-reduce:transition-none',
                              expanded && 'rotate-180',
                            )}
                          />
                        </button>
                      ) : null}
                    </span>
                  )}
                </td>
                <td className="px-2 py-3 break-words text-danger-text">{a.error ?? '—'}</td>
                <td className="py-3 pr-3.5 pl-2">{formatDateTime(a.createdAt)}</td>
              </tr>
              {expanded ? (
                <tr className="bg-surface">
                  <td colSpan={6} className="px-3.5 pt-1 pb-3">
                    <FullRef id={panelId} value={ref} />
                  </td>
                </tr>
              ) : null}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
