import { isPlainPositiveRate } from '@repo/shared';

// One bounded GET of a public price source (K1): Node's own fetch (no new dependency), a timeout,
// no redirects, a size cap, JSON parsed and returned as `unknown` for the caller's Zod schema.
// Errors are coarse (`<source>: TIMEOUT|NETWORK|HTTP <status>|TOO_LARGE|NOT_JSON`) and never carry
// the URL's query or a header: the tonapi key travels in a header.

export type PriceFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The Nest token of the live sources' fetch; tests override it (no network in any test). */
export const PRICE_FETCH = Symbol('PRICE_FETCH');

export const PRICE_SOURCE_TIMEOUT_MS = 10_000;
/** A ticker or a rate list is a few kilobytes; CBU's full list well under 100 KiB. */
export const PRICE_SOURCE_MAX_BYTES = 256 * 1024;

export class PriceSourceError extends Error {
  constructor(source: string, reason: string) {
    super(`${source}: ${reason}`);
    this.name = 'PriceSourceError';
  }
}

export interface JsonGetOptions {
  readonly fetch: PriceFetch;
  readonly source: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

export async function getJson(url: string, options: JsonGetOptions): Promise<unknown> {
  const { source } = options;
  let response: Response;
  try {
    response = await options.fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json', ...options.headers },
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? PRICE_SOURCE_TIMEOUT_MS),
    });
  } catch (error) {
    throw new PriceSourceError(source, isTimeout(error) ? 'TIMEOUT' : 'NETWORK');
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new PriceSourceError(source, `HTTP ${String(response.status)}`);
  }
  const text = await boundedText(source, response);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PriceSourceError(source, 'NOT_JSON');
  }
}

async function boundedText(source: string, response: Response): Promise<string> {
  const body = response.body;
  if (body === null) throw new PriceSourceError(source, 'EMPTY');
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PRICE_SOURCE_MAX_BYTES) {
        await reader.cancel();
        throw new PriceSourceError(source, 'TOO_LARGE');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof PriceSourceError) throw error;
    throw new PriceSourceError(source, isTimeout(error) ? 'TIMEOUT' : 'NETWORK');
  }
  return Buffer.concat(chunks).toString('utf8');
}

// The abort of AbortSignal.timeout is a DOMException, which is not always `instanceof Error`
// (another realm): read its name structurally.
function isTimeout(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error)) return false;
  return error.name === 'TimeoutError' || error.name === 'AbortError';
}

/**
 * A rate as a plain decimal string, or null. A JSON number (tonapi) is printed with JavaScript's
 * shortest round-trip form; exponent forms (1e-7) and anything outside the FxRate shape are refused
 * rather than guessed. Trailing zeros of a string are kept (the stored shape allows them).
 */
export function decimalRate(value: unknown): string | null {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : null;
  if (text === null || !isPlainPositiveRate(text)) return null;
  return text;
}
