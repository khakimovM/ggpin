'use client';

import type { CatalogBanner } from '@repo/shared';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useLocale } from 'next-intl';
import { getBanners } from '../../lib/api/catalog';
import { qk } from '../../lib/query-keys';

// The API serves the banners with `Cache-Control: public, max-age=60`; the client keeps them for
// the same minute, so an admin's change reaches the store within ~2 minutes (docs/04).
const BANNERS_STALE_MS = 60_000;

/** The store banners in the language of the screen (only asked when `enabled`). Public data. */
export function useBanners(enabled = true): UseQueryResult<CatalogBanner[]> {
  const locale = useLocale();
  return useQuery({
    queryKey: qk.catalog.banners(locale),
    queryFn: ({ signal }) => getBanners(locale, signal),
    staleTime: BANNERS_STALE_MS,
    enabled,
    // The default banners stand in at once when the API fails: no retries to wait for.
    retry: false,
  });
}
