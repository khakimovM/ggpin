import { cacheControlFor, type CachePolicyInput } from '../cache-policy';
import { BODY_LIMIT_BYTES, MEDIA_UPLOAD_BODY_LIMIT_BYTES } from '../http-limits';
import { IMMUTABLE_CACHE_CONFIG_KEY } from '../public-cache.decorator';
import { ROUTE_BODY_LIMIT_CONFIG_KEY, RouteBodyLimit, routeBodyLimitOf } from '../route-body-limit';

// D-105: the two HTTP policies the catalog pictures add.

const immutable: CachePolicyInput = {
  routeMatched: true,
  method: 'GET',
  statusCode: 200,
  routeConfig: { [IMMUTABLE_CACHE_CONFIG_KEY]: true },
  hasSetCookie: false,
};

describe('ImmutablePublicCache policy', () => {
  it('a found picture is public for a year, immutable', () => {
    expect(cacheControlFor(immutable)).toBe('public, max-age=31536000, immutable');
    expect(cacheControlFor({ ...immutable, method: 'HEAD' })).toBe(
      'public, max-age=31536000, immutable',
    );
  });

  it('a 404, a cookie or another method stays no-store', () => {
    expect(cacheControlFor({ ...immutable, statusCode: 404 })).toBe('no-store');
    expect(cacheControlFor({ ...immutable, hasSetCookie: true })).toBe('no-store');
    expect(cacheControlFor({ ...immutable, method: 'POST' })).toBe('no-store');
    expect(
      cacheControlFor({ ...immutable, routeConfig: { [IMMUTABLE_CACHE_CONFIG_KEY]: 1 } }),
    ).toBe('no-store');
  });
});

describe('RouteBodyLimit', () => {
  it('raises only the allowlisted upload limit, above the global one', () => {
    expect(MEDIA_UPLOAD_BODY_LIMIT_BYTES).toBeGreaterThan(BODY_LIMIT_BYTES);
    // 1 MiB as base64 + the JSON around it fits.
    expect(MEDIA_UPLOAD_BODY_LIMIT_BYTES).toBeGreaterThan(4 * Math.ceil(1_048_576 / 3) + 1024);
    expect(routeBodyLimitOf({ [ROUTE_BODY_LIMIT_CONFIG_KEY]: MEDIA_UPLOAD_BODY_LIMIT_BYTES })).toBe(
      MEDIA_UPLOAD_BODY_LIMIT_BYTES,
    );
    expect(routeBodyLimitOf({ [ROUTE_BODY_LIMIT_CONFIG_KEY]: 1_000_000_000 })).toBeUndefined();
    expect(routeBodyLimitOf({})).toBeUndefined();
    expect(routeBodyLimitOf(undefined)).toBeUndefined();
  });

  it('refuses a limit off the allowlist when the decorator is applied', () => {
    expect(() => RouteBodyLimit(10_000_000)).toThrow(RangeError);
  });
});
