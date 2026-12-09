import {
  PRICE_SOURCE_TIMEOUT_MS,
  decimalRate,
  getJson,
  type PriceFetch,
} from '../fx-sources/json-get';

// The bounded GET of the live price sources: a timeout and no redirects (CR minor 14). No network.
describe('getJson', () => {
  it('asks for no redirects and a timeout signal, and returns the parsed body', async () => {
    let seen: RequestInit | undefined;
    const fetch: PriceFetch = (_url, init) => {
      seen = init;
      return Promise.resolve(new Response('{"a":1}', { status: 200 }));
    };
    await expect(getJson('https://example.invalid/x', { fetch, source: 'src' })).resolves.toEqual({
      a: 1,
    });
    expect(seen?.redirect).toBe('error');
    expect(seen?.signal).toBeInstanceOf(AbortSignal);
    expect(PRICE_SOURCE_TIMEOUT_MS).toBe(10_000);
  });

  it('a timeout is TIMEOUT, a refused redirect or a reset is NETWORK, never the URL', async () => {
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    const timedOut: PriceFetch = () => Promise.reject(timeout);
    await expect(
      getJson('https://example.invalid/x?key=secret', { fetch: timedOut, source: 'src' }),
    ).rejects.toThrow(/^src: TIMEOUT$/);
    // Node's fetch with `redirect: 'error'` rejects a 3xx with a TypeError.
    const redirected: PriceFetch = () => Promise.reject(new TypeError('fetch failed: redirect'));
    await expect(
      getJson('https://example.invalid/x?key=secret', { fetch: redirected, source: 'src' }),
    ).rejects.toThrow(/^src: NETWORK$/);
  });

  it('a real timeout fires: a fetch that waits for the abort is cut off', async () => {
    const hanging: PriceFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        // What Node's fetch rejects with when its signal times out.
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
        );
      });
    await expect(
      getJson('https://example.invalid/x', { fetch: hanging, source: 'src', timeoutMs: 20 }),
    ).rejects.toThrow(/^src: TIMEOUT$/);
  });

  it('a non-200 is HTTP <status>, a non-JSON body NOT_JSON', async () => {
    const status: PriceFetch = () => Promise.resolve(new Response('x', { status: 302 }));
    await expect(getJson('https://e.invalid', { fetch: status, source: 's' })).rejects.toThrow(
      's: HTTP 302',
    );
    const text: PriceFetch = () => Promise.resolve(new Response('<html>', { status: 200 }));
    await expect(getJson('https://e.invalid', { fetch: text, source: 's' })).rejects.toThrow(
      's: NOT_JSON',
    );
  });
});

describe('decimalRate', () => {
  it('keeps plain positive decimals and refuses the rest', () => {
    expect(decimalRate(1.3710752873163712)).toBe('1.3710752873163712');
    expect(decimalRate('4.00000200')).toBe('4.00000200');
    for (const bad of [0, '0.00', 1e-7, -1, '1e3', ' 1', null, {}, Number.NaN]) {
      expect(decimalRate(bad)).toBeNull();
    }
  });
});
