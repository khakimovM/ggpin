'use client';

import type { IntentStatus, TopupIntent } from '@repo/shared';
import {
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useEffect } from 'react';
import { isApiError } from '../../lib/api/errors';
import {
  getTopupIntent,
  getTopupIntentStatus,
  listTopupIntentStatuses,
  type TopupIntentStatus,
} from '../../lib/api/payments';
import { qk } from '../../lib/query-keys';

/** docs/04: at least 5 seconds between two polls of a waiting request. */
export const INTENT_POLL_MS = 5000;
/**
 * An EXPIRED request can still turn PAID for 24 hours (a late transfer, docs/04), so it is asked
 * about slowly while its screen is open instead of being declared final.
 */
export const EXPIRED_POLL_MS = 30_000;

export function intentPollInterval(
  status: IntentStatus | undefined,
  error: unknown,
): number | false {
  if (isApiError(error) && error.status === 404) return false;
  if (status === undefined || status === 'PENDING') return INTENT_POLL_MS;
  return status === 'EXPIRED' ? EXPIRED_POLL_MS : false;
}

export const PENDING_FILTER = { status: 'PENDING', limit: 1 } as const;

/**
 * Polls one request of the signed-in user (the session, not a pay token) while it waits; asks
 * again at once when the visitor comes back from the browser (`visibilitychange`), together with
 * the wallet. A request that has ended refreshes the waiting one and the wallet: a PAID or EXPIRED
 * one may have credited it (a late transfer).
 */
function usePolledIntent<T extends { status: IntentStatus }>(
  id: string,
  keyOf: (id: string) => QueryKey,
  fetchOne: (id: string, signal: AbortSignal) => Promise<T>,
): UseQueryResult<T> {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: keyOf(id),
    queryFn: ({ signal }) => fetchOne(id, signal),
    staleTime: 0,
    refetchInterval: (q) => intentPollInterval(q.state.data?.status, q.state.error),
  });

  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState !== 'visible') return;
      void queryClient.invalidateQueries({ queryKey: keyOf(id) });
      void queryClient.invalidateQueries({ queryKey: qk.wallet.all });
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [queryClient, id, keyOf]);

  const status = query.data?.status;
  useEffect(() => {
    if (status === 'PAID' || status === 'EXPIRED' || status === 'CANCELLED') {
      void queryClient.invalidateQueries({ queryKey: qk.payments.intents(PENDING_FILTER) });
      void queryClient.invalidateQueries({ queryKey: qk.payments.tgPending() });
      void queryClient.invalidateQueries({ queryKey: qk.wallet.all });
    }
  }, [status, queryClient]);

  return query;
}

/** The web store's view of one request (`GET /payments/intents/:id`), card included. */
export function useTopupIntent(id: string): UseQueryResult<TopupIntent> {
  return usePolledIntent(id, qk.payments.intent, getTopupIntent);
}

/**
 * The Mini App's view of one request: status, amounts and time, never the card (Telegram blocks
 * bots that show card numbers; the card is only on the site's pay page).
 */
export function useTopupIntentStatus(id: string): UseQueryResult<TopupIntentStatus> {
  return usePolledIntent(id, qk.payments.tgIntent, getTopupIntentStatus);
}

/**
 * The Mini App user's waiting request, if any (`GET /payments/intents?status=PENDING&limit=1`,
 * card dropped): behind the "you have an unfinished payment" sheet and the pill on the home screen.
 * A request whose `expiresAt` has passed is not waiting any more, whatever a stale answer says.
 */
export function usePendingIntent(): UseQueryResult<TopupIntentStatus | null> {
  return useQuery({
    queryKey: qk.payments.tgPending(),
    queryFn: async ({ signal }) =>
      (await listTopupIntentStatuses(PENDING_FILTER, signal))[0] ?? null,
    staleTime: 15_000,
  });
}
