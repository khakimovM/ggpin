import { HEALTH_PUBLISHING_ADAPTERS, type AdminProductDetailResponse } from '@repo/shared';

type Route = AdminProductDetailResponse['routes'][number];

const PUBLISHING: readonly string[] = HEALTH_PUBLISHING_ADAPTERS;

/**
 * Whether switching this route (or a product selling through it) on deserves a warning: its supplier
 * is DOWN or DEGRADED (BuyPin `readonly` looks and never sells), or it is an adapter whose worker
 * publishes a health and none is known (no worker: UNKNOWN). UNKNOWN of an adapter that publishes
 * nothing (Fragment today) says nothing, so it does not warn. A warning only: the API decides.
 */
export function routeHealthWarns(route: Route): boolean {
  if (route.health === 'OK') return false;
  if (route.health === 'UNKNOWN') return PUBLISHING.includes(route.adapter);
  return true;
}

/** The enabled routes of a product being switched on whose supplier is not ready. */
export function unreadyEnabledRoutes(product: AdminProductDetailResponse): Route[] {
  return product.routes.filter((route) => route.isEnabled && routeHealthWarns(route));
}
