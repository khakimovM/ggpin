'use client';

import { ErrorState, FadeIn, Icon } from '@repo/ui';
import { CloudOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import type { Feed } from './history-feed';
import { HistorySkeleton } from './HistorySkeleton';

/**
 * The four states of a history list (Account.dc.html `historyState`): skeleton while the first
 * page loads, an error with "Qayta urinish" when there is nothing to show, the empty state, and
 * the rows. A failed refetch behind rows that are already there keeps the rows.
 */
export function FeedFrame<T>({
  feed,
  empty,
  children,
}: {
  feed: Feed<T>;
  /** Shown when the list is empty (icon, text and, where the design has one, a call to action). */
  empty: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('account.history');
  const common = useTranslations('common');
  // Skeleton → content: only content that replaces a skeleton this mount showed fades in. Fixed
  // at mount on purpose (accepted): a later hard reload of the data inside this mount does not fade.
  const [hadSkeleton] = useState(() => feed.status === 'pending');
  if (feed.status === 'pending') return <HistorySkeleton label={t('loading')} />;
  if (feed.status === 'error') {
    return (
      <ErrorState
        icon={<Icon icon={CloudOff} size={24} />}
        title={t('error.title')}
        description={t('error.body')}
        retryLabel={common('retry')}
        retrying={feed.fetching}
        onRetry={feed.refetch}
      />
    );
  }
  // Skeleton → rows: a 140 ms fade; paging keeps this box mounted, so it plays once per list.
  return feed.items.length === 0 ? (
    empty
  ) : (
    // The day sections of the Mini App are siblings in a gap-4 column: the box keeps that column.
    <FadeIn animate={hadSkeleton} className="flex flex-col gap-4">
      {children}
    </FadeIn>
  );
}
