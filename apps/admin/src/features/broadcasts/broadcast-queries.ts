import type {
  AdminBroadcast,
  AdminBroadcastRow,
  BroadcastAudience,
  BroadcastStatus,
} from '@repo/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  audienceQuery,
  getBroadcast,
  getBroadcastAudience,
  listBroadcasts,
} from '../../lib/api/broadcasts';
import { qk } from '../../lib/query-keys';
import { useDebounced } from '../../lib/use-debounced';

/** While a broadcast is SENDING its list refreshes this often (docs/07: progress in the panel). */
export const LIST_REFRESH_MS = 5_000;
/** The detail of a SENDING broadcast refreshes faster: it is the screen that watches it. */
export const DETAIL_REFRESH_MS = 3_000;
/** A pause in typing the days before the recipient count is asked again. */
export const AUDIENCE_DEBOUNCE_MS = 400;

export function listRefreshMs(rows: readonly Pick<AdminBroadcastRow, 'status'>[] | undefined) {
  return rows?.some((row) => row.status === 'SENDING') ? LIST_REFRESH_MS : false;
}

export function detailRefreshMs(broadcast: Pick<AdminBroadcast, 'status'> | undefined) {
  return broadcast?.status === 'SENDING' ? DETAIL_REFRESH_MS : false;
}

export function useBroadcastList(params: { status: BroadcastStatus | undefined; page: number }) {
  return useQuery({
    queryKey: qk.broadcasts.list(params),
    queryFn: ({ signal }) => listBroadcasts(params, signal),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => listRefreshMs(query.state.data?.items),
  });
}

export function useBroadcast(broadcastId: string) {
  return useQuery({
    queryKey: qk.broadcasts.detail(broadcastId),
    queryFn: ({ signal }) => getBroadcast(broadcastId, signal),
    refetchInterval: (query) => detailRefreshMs(query.state.data),
  });
}

/**
 * Who the audience reaches now (`GET /admin/broadcasts/audience`), asked once the choice has
 * stayed the same for a moment; null (no request) while the draft's audience is not valid.
 */
export function useAudienceCount(audience: BroadcastAudience | null, enabled = true) {
  const settled = useDebounced(audience, AUDIENCE_DEBOUNCE_MS);
  // The settled value is shown only while it is still the current choice (no stale count).
  const current =
    settled !== null && audience !== null && JSON.stringify(settled) === JSON.stringify(audience)
      ? settled
      : null;
  const query = useQuery({
    queryKey: qk.broadcasts.audience(current === null ? {} : audienceQuery(current)),
    queryFn: ({ signal }) => {
      if (current === null) throw new Error('no audience');
      return getBroadcastAudience(current, signal);
    },
    enabled: enabled && current !== null,
  });
  return {
    /** The count of the current choice; undefined while waiting, loading or failed. */
    count: current === null ? undefined : query.data?.recipientCount,
    loading: audience !== null && (current === null || query.isPending),
    failed: current !== null && query.isError,
    retrying: query.isFetching,
    retry: () => void query.refetch(),
  };
}
