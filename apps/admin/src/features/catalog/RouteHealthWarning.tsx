import type { AdminProductDetailResponse } from '@repo/shared';
import { useTranslations } from 'use-intl';
import { enumKey } from '../../lib/enum-text';

type Route = AdminProductDetailResponse['routes'][number];

/**
 * «The supplier is not ready» inside a switch-on dialog (route-health.ts). Does not block: the owner
 * may switch on ahead of the supplier, and the API refuses only a product without an enabled route.
 */
export function RouteHealthWarning({ routes }: { routes: readonly Route[] }) {
  const t = useTranslations();
  if (routes.length === 0) return null;
  const list = routes
    .map((route) => `${route.adapter} — ${t(enumKey('routeHealth', route.health))}`)
    .join(', ');
  return (
    <p
      role="alert"
      className="m-0 rounded-[10px] bg-warning-soft px-3 py-2 text-xs leading-4 font-bold text-warning-text"
    >
      {t('admin.catalog.route.notReady', { routes: list })}
    </p>
  );
}
