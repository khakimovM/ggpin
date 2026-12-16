import type { BuypinApiKey } from '../../config/buypin-env';
import { routeOf, type BuypinCall, type BuypinOrderCall, type BuypinRoute } from './buypin-calls';
import { BuypinError } from './buypin-error';

export { BuypinError, type BuypinErrorCode } from './buypin-error';
export type { BuypinCall, BuypinOrderCall } from './buypin-calls';

// The one HTTP door to buypin.net (D-108). What can be asked is a closed list (buypin-calls.ts);
// there is no way to pass a path or a method in. `send` takes the calls that move no money;
// `placeOrder` is the one that does, and only buypin-orders.ts is given it.
//
// - one host and base path, in code; `redirect: 'manual'` and a 3xx is an error (a redirect would
//   carry the API key to another address);
// - a hard timeout on the whole exchange, body included, joined with the caller's signal; the body
//   is read up to BUYPIN_MAX_BODY_BYTES;
// - errors carry a fixed code: never the URL, the key, the player id or the answer's text.

export type BuypinFetch = (url: string, init: RequestInit) => Promise<Response>;

export const BUYPIN_BASE_URL = 'https://buypin.net/api/v1';
export const BUYPIN_HTTP_TIMEOUT_MS = 8_000;
/** The longest product list is a few kilobytes. */
export const BUYPIN_MAX_BODY_BYTES = 512 * 1024;

export interface BuypinAnswer {
  readonly status: number;
  /** The parsed body; undefined when it is not JSON. */
  readonly json: unknown;
  /** Seconds of a `Retry-After` header written as a number. */
  readonly retryAfterSec: number | null;
}

/** Rejects when `signal` aborts, so a body that never ends cannot outlive the timeout. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    void work
      .then(resolve, () => reject(new Error('failed')))
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export interface BuypinHttpOptions {
  readonly fetch: BuypinFetch;
  readonly key: BuypinApiKey;
  readonly timeoutMs?: number;
}

export class BuypinHttp {
  constructor(private readonly options: BuypinHttpOptions) {}

  async send(call: BuypinCall, caller?: AbortSignal): Promise<BuypinAnswer> {
    return this.exchange(routeOf(call), this.options.timeoutMs ?? BUYPIN_HTTP_TIMEOUT_MS, caller);
  }

  /**
   * One POST that spends the balance; never repeated here, and nothing below repeats it either
   * (buypin-one-post.spec.ts): a reset connection is an error, `redirect: 'manual'` follows nothing,
   * and the body is handed over as a stream. A body fetch could send again IS sent again by the fetch
   * standard when the answer is 421; a stream can be read once.
   * `timeoutMs`: BuyPin may answer only once the top-up is done, so the caller gives it longer.
   */
  async placeOrder(
    call: BuypinOrderCall,
    timeoutMs: number,
    caller?: AbortSignal,
  ): Promise<BuypinAnswer> {
    return this.exchange(routeOf(call), timeoutMs, caller, true);
  }

  private async exchange(
    route: BuypinRoute,
    timeoutMs: number,
    caller?: AbortSignal,
    once = false,
  ): Promise<BuypinAnswer> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = caller === undefined ? timeout : AbortSignal.any([timeout, caller]);
    const failure = (): BuypinError =>
      new BuypinError(timeout.aborted ? 'TIMEOUT' : signal.aborted ? 'ABORTED' : 'NETWORK');
    // An aborted caller gets its answer without a request going out.
    if (signal.aborted) throw failure();
    let response: Response;
    try {
      response = await untilAborted(
        this.options.fetch(`${BUYPIN_BASE_URL}${route.path}`, {
          method: route.method,
          headers: {
            accept: 'application/json',
            // Generic on purpose: a request names neither the project nor its owner.
            'user-agent': 'Mozilla/5.0',
            'x-api-key': this.options.key.headerValueForBuypin(),
            ...(route.body !== undefined && { 'content-type': 'application/json' }),
            // A stream has no length of its own; without this it would go out chunked.
            ...(once && { 'content-length': String(Buffer.byteLength(route.body ?? '')) }),
          },
          ...(once
            ? { body: new Blob([route.body ?? '']).stream(), duplex: 'half' }
            : { body: route.body }),
          redirect: 'manual',
          signal,
        }),
        signal,
      );
    } catch {
      throw failure();
    }
    const { status } = response;
    if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
      // Not awaited (here and below): closing a body may hang past the timeout.
      void response.body?.cancel().catch(() => undefined);
      throw new BuypinError('REDIRECT');
    }
    const retryAfter = response.headers.get('retry-after') ?? '';
    const retryAfterSec = /^\d{1,6}$/.test(retryAfter) ? Number(retryAfter) : null;
    if (status === 429) {
      // The status says it all: a body that is endless or too long must not hide the pause it asks for.
      void response.body?.cancel().catch(() => undefined);
      return { status, json: undefined, retryAfterSec };
    }
    const text = await readBody(response, signal, failure);
    return { status, json: parsedJson(text), retryAfterSec };
  }
}

async function readBody(
  response: Response,
  signal: AbortSignal,
  failure: () => BuypinError,
): Promise<string> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await untilAborted(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > BUYPIN_MAX_BODY_BYTES) throw new BuypinError('TOO_LARGE');
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error instanceof BuypinError ? error : failure();
  }
  return Buffer.concat(chunks).toString('utf8');
}
