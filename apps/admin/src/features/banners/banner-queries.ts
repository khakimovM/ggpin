import { BANNER_SORT_MAX, type AdminBanner } from '@repo/shared';
import { useQuery } from '@tanstack/react-query';
import { listBanners } from '../../lib/api/banners';
import { qk } from '../../lib/query-keys';

/** Every banner (at most BANNER_MAX_COUNT), in the store's order. */
export function useBannerList() {
  return useQuery({
    queryKey: qk.banners.list(),
    queryFn: ({ signal }) => listBanners(signal),
  });
}

/** The step between banners' order numbers a new banner is placed with (room to slot between). */
export const SORT_STEP = 10;

/** The order number that places a new banner after every existing one. */
export function nextSortOrder(banners: readonly Pick<AdminBanner, 'sortOrder'>[]): number {
  const last = banners.reduce((max, banner) => Math.max(max, banner.sortOrder), -SORT_STEP);
  return Math.min(last + SORT_STEP, BANNER_SORT_MAX);
}
