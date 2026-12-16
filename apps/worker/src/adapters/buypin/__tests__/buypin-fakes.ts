import { BuypinApiKey } from '../../../config/buypin-env';
import { BuypinClient } from '../buypin-client';
import { BuypinHttp, type BuypinFetch } from '../buypin-http';
import { BuypinRateLimiter } from '../buypin-rate-limit';

/** A recognisable marker assembled at run time, not a credential. */
export const TEST_KEY = ['buypin', 'marker', 'not', 'a', 'real', 'key'].join('-');

export interface SeenRequest {
  readonly url: string;
  readonly init: RequestInit;
}

/** The body as text, also of the purchase (a stream, buypin-http.ts). */
export const bodyOf = ({ init }: SeenRequest): Promise<string> => new Response(init.body).text();

export type Reply = Response | Error | (() => Response);

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

/** A fake buypin.net: answers with the replies in order, then repeats the last one. */
export function fakeBuypin(...replies: readonly Reply[]) {
  const seen: SeenRequest[] = [];
  const fetch: BuypinFetch = (url, init) => {
    const reply = replies[Math.min(seen.length, replies.length - 1)];
    seen.push({ url, init });
    if (reply === undefined || reply instanceof Error) {
      return Promise.reject(reply ?? new Error('no reply'));
    }
    return Promise.resolve(typeof reply === 'function' ? reply() : reply.clone());
  };
  return { fetch, seen };
}

export function clientOver(
  fetch: BuypinFetch,
  now: () => number = Date.now,
  timeoutMs?: number,
  limiter: BuypinRateLimiter = new BuypinRateLimiter(now),
) {
  const http = new BuypinHttp({ fetch, key: new BuypinApiKey(TEST_KEY), timeoutMs });
  return new BuypinClient(http, limiter);
}

/** GET /me as documented; the name and the email stand for what must never be read or logged. */
export const meAnswer = (patch: { shop?: object; balance?: unknown } = {}) => ({
  success: true,
  data: {
    user: { id: 1, name: 'John Private', email: 'john@example.com' },
    shop: {
      id: 1,
      has_active_tariff: true,
      tariff: { id: 1, slug: 'reseller', expires_at: '2026-12-31T23:59:59+00:00' },
      has_active_validation_tariff: true,
      validation_tariff: { id: 2, slug: 'validation', expires_at: '2026-12-31T23:59:59+00:00' },
      ...patch.shop,
    },
    wallet: { balance: 'balance' in patch ? patch.balance : 100.5 },
  },
});

export const NOW = Date.parse('2026-12-15T12:00:00Z');
