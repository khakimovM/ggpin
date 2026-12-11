import { RouteConfig } from '@nestjs/platform-fastify';
import { BODY_LIMIT_BYTES, MEDIA_UPLOAD_BODY_LIMIT_BYTES } from './http-limits';

// Key under Fastify's per-route `config`; read back by the onRoute hook below.
export const ROUTE_BODY_LIMIT_CONFIG_KEY = 'ggpinBodyLimit';

/** The larger limits a route may ask for (an allowlist: a typo cannot open a 1 GB body). */
const ALLOWED_LIMITS: readonly number[] = [MEDIA_UPLOAD_BODY_LIMIT_BYTES];

/**
 * Raises Fastify's body limit for ONE route above the global BODY_LIMIT_BYTES (D-105: the picture
 * upload). Method-only, like PublicCache: Nest reads the route `config` from the handler. Throws at
 * class definition (boot) for a limit that is not on the allowlist.
 */
export function RouteBodyLimit(bytes: number): MethodDecorator {
  if (!ALLOWED_LIMITS.includes(bytes)) {
    throw new RangeError(`RouteBodyLimit ${String(bytes)} is not an allowed route body limit`);
  }
  return RouteConfig({ [ROUTE_BODY_LIMIT_CONFIG_KEY]: bytes });
}

/** The body limit a route's `config` asks for; undefined = the global limit. */
export function routeBodyLimitOf(config: unknown): number | undefined {
  if (typeof config !== 'object' || config === null) return undefined;
  const value: unknown = (config as Record<string, unknown>)[ROUTE_BODY_LIMIT_CONFIG_KEY];
  return typeof value === 'number' && ALLOWED_LIMITS.includes(value) && value > BODY_LIMIT_BYTES
    ? value
    : undefined;
}
