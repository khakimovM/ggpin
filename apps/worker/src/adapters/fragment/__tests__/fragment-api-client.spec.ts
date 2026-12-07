import { AesGcmError } from '../../../crypto/aes-gcm';
import {
  SYNTHETIC_LOGGED_IN_PAGE,
  SYNTHETIC_LOGGED_OUT_PAGE,
  SYNTHETIC_PAGE_HASH,
} from '../../simulator/synthetic-fragment-pages';
import type { RawAnswer } from '../fragment-answers';
import { FragmentApiClient, FragmentUnavailableError } from '../fragment-api-client';
import type { FragmentJar } from '../fragment-cookie-jar';
import { FRAGMENT_PRODUCT_SPECS } from '../fragment-forms';
import { FragmentHttp, type FragmentFetch } from '../fragment-http';
import { FragmentRateLimiter } from '../fragment-rate-limit';
import type { SessionRow } from '../fragment-session.repository';
import { FragmentSessionKeyMissingError } from '../fragment-session.store';

// The real adapter's door to the internal API (phase 5 S8) with a FAKE fetch and SYNTHETIC
// pages: the order of the checks (deadline, ready session, token, request), the Set-Cookie
// refresh, the stale-hash page read, and fixed error codes. No Fragment answer shape is assumed:
// the parse function here is the test's own.

const NOW = new Date('2030-03-01T10:00:00Z');
const HASH = 'feedfacefeedface';
const STARS = FRAGMENT_PRODUCT_SPECS.STARS;
const PREMIUM = FRAGMENT_PRODUCT_SPECS.PREMIUM;

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

function sessionRow(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 'sess1',
    status: 'ACTIVE',
    cookiesEnc: 'blob-1',
    lastOkAt: new Date(NOW.getTime() - 60_000),
    deadAt: null,
    lastError: null,
    createdAt: new Date(NOW.getTime() - 86_400_000),
    ...overrides,
  };
}

function setup(answers: (() => Response)[], row: SessionRow | null = sessionRow()) {
  const sent: Sent[] = [];
  const fetch: FragmentFetch = (url, init) => {
    sent.push({ url, init });
    const next = answers.shift();
    return next === undefined ? Promise.reject(new Error('no answer')) : Promise.resolve(next());
  };
  let jar: FragmentJar = { cookies: new Map([['stel_ssid', 'one']]), pageHash: HASH };
  const saves: FragmentJar[] = [];
  const store = {
    open: jest.fn((_blob: string): FragmentJar => jar),
    save: jest.fn((_read: unknown, next: FragmentJar) => {
      saves.push(next);
      jar = next;
      return Promise.resolve(true);
    }),
  };
  const sessions = { active: jest.fn(() => Promise.resolve(row)) };
  const limiter = new FragmentRateLimiter(
    {
      LOOKUP: { capacity: 2, refillEveryMs: 60_000 },
      PAYMENT: { capacity: 5, refillEveryMs: 60_000 },
    },
    () => NOW.getTime(),
  );
  const client = new FragmentApiClient({
    http: new FragmentHttp({ fetch, timeoutMs: 200 }),
    sessions,
    store,
    limiter,
    maxOkAgeMs: 3_600_000,
    now: () => NOW,
  });
  return { client, sent, saves, store, sessions, limiter, setJar: (j: FragmentJar) => (jar = j) };
}

function respond(body: string, status = 200, setCookies: string[] = []) {
  return () => {
    const headers = new Headers();
    for (const line of setCookies) headers.append('set-cookie', line);
    return new Response(body, { status, headers });
  };
}

/** The test's own parse: the body text is the answer; `stale` stands for a stale-hash answer. */
const parse = (raw: RawAnswer): string => `${String(raw.status)}:${raw.body}`;
const stale = (answer: string): boolean => answer.endsWith(':stale');
const SIGNAL = new AbortController().signal;

describe('FragmentApiClient', () => {
  it('posts the method and fields to /api?hash with the page identity; Set-Cookie is stored', async () => {
    const { client, sent, saves } = setup([respond('fine', 200, ['stel_ssid=two; Path=/'])]);
    const answer = await client.call(
      STARS,
      'searchStarsRecipient',
      { query: 'u_name', quantity: '' },
      'LOOKUP',
      SIGNAL,
      parse,
      stale,
    );
    expect(answer).toBe('200:fine');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`https://fragment.com/api?hash=${HASH}`);
    const init = sent[0]?.init;
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('manual');
    expect(typeof init?.body === 'string' ? init.body : null).toBe(
      'query=u_name&quantity=&method=searchStarsRecipient',
    );
    const headers = init?.headers as Record<string, string>;
    expect(headers['referer']).toBe('https://fragment.com/stars/buy');
    expect(headers['origin']).toBe('https://fragment.com');
    expect(headers['x-requested-with']).toBe('XMLHttpRequest');
    expect(headers['cookie']).toBe('stel_ssid=one');
    expect(saves.map((j) => j.cookies.get('stel_ssid'))).toEqual(['two']);
  });

  it.each([
    ['no session', null, 'NO_SESSION'],
    ['imported, never probed (N9)', sessionRow({ lastOkAt: null }), 'NEVER_CHECKED'],
    ['failing', sessionRow({ lastError: 'TIMEOUT' }), 'FAILING'],
    [
      'a stale keep-alive',
      sessionRow({ lastOkAt: new Date(NOW.getTime() - 3_600_001) }),
      'STALE_CHECK',
    ],
  ])('%s: refused before any request and without a token', async (_, row, code) => {
    const { client, sent, limiter, store } = setup([respond('fine')], row);
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', SIGNAL, parse, stale),
    ).rejects.toMatchObject({ code });
    expect(sent).toHaveLength(0);
    expect(store.open).not.toHaveBeenCalled();
    expect(limiter.available('LOOKUP')).toBe(2);
  });

  it('an aborted signal: ABORTED, the session is not even read', async () => {
    const { client, sent, sessions } = setup([respond('fine')]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', controller.signal, parse, stale),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(sent).toHaveLength(0);
    expect(sessions.active).not.toHaveBeenCalled();
  });

  it('an empty bucket: RATE_LIMITED, no request', async () => {
    const { client, sent } = setup([respond('a'), respond('b'), respond('c')]);
    await client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', SIGNAL, parse, stale);
    await client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', SIGNAL, parse, stale);
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', SIGNAL, parse, stale),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(sent).toHaveLength(2);
  });

  it.each([
    [() => new FragmentSessionKeyMissingError(), 'NO_KEY'],
    [() => new AesGcmError('BAD_BLOB'), 'BAD_BLOB'],
  ])('a blob that does not open: %s', async (error, code) => {
    const { client, store, sent } = setup([respond('fine')]);
    store.open.mockImplementation(() => {
      throw error();
    });
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', SIGNAL, parse, stale),
    ).rejects.toMatchObject({ code });
    expect(sent).toHaveLength(0);
  });

  it.each([429, 500, 502])('HTTP %d is BUSY (transient), whatever the body', async (status) => {
    const { client } = setup([respond('{"ok":true}', status)]);
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'PAYMENT', SIGNAL, parse, stale),
    ).rejects.toMatchObject({ code: 'BUSY' });
  });

  it('a network failure or a redirect is a fixed code, never a value', async () => {
    const { client } = setup([respond('', 302)]);
    const error = await client
      .call(
        STARS,
        'searchStarsRecipient',
        { query: 'secret_user' },
        'PAYMENT',
        SIGNAL,
        parse,
        stale,
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FragmentUnavailableError);
    expect((error as FragmentUnavailableError).code).toBe('REDIRECT');
    expect(String(error)).not.toContain('secret_user');
    expect(String(error)).not.toContain(HASH);
  });

  it('a stale hash: the product page is read once, the new hash stored, the call repeated', async () => {
    const { client, sent, saves } = setup([
      respond('stale'),
      respond(SYNTHETIC_LOGGED_IN_PAGE),
      respond('fresh'),
    ]);
    const answer = await client.call(
      PREMIUM,
      'searchPremiumGiftRecipient',
      {},
      'PAYMENT',
      SIGNAL,
      parse,
      stale,
    );
    expect(answer).toBe('200:fresh');
    expect(sent.map((s) => s.url)).toEqual([
      `https://fragment.com/api?hash=${HASH}`,
      'https://fragment.com/premium/gift',
      `https://fragment.com/api?hash=${SYNTHETIC_PAGE_HASH}`,
    ]);
    expect(saves.at(-1)?.pageHash).toBe(SYNTHETIC_PAGE_HASH);
  });

  it('stale twice: the second stale answer is returned (no third call)', async () => {
    const { client, sent } = setup([
      respond('stale'),
      respond(SYNTHETIC_LOGGED_IN_PAGE),
      respond('stale'),
    ]);
    await expect(
      client.call(STARS, 'initBuyStarsRequest', {}, 'PAYMENT', SIGNAL, parse, stale),
    ).resolves.toBe('200:stale');
    expect(sent).toHaveLength(3);
  });

  it('a jar without a hash reads the page first', async () => {
    const { client, sent, setJar } = setup([respond(SYNTHETIC_LOGGED_IN_PAGE), respond('fine')]);
    setJar({ cookies: new Map([['stel_ssid', 'one']]), pageHash: null });
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'PAYMENT', SIGNAL, parse, stale),
    ).resolves.toBe('200:fine');
    expect(sent.map((s) => s.url)).toEqual([
      'https://fragment.com/stars/buy',
      `https://fragment.com/api?hash=${SYNTHETIC_PAGE_HASH}`,
    ]);
  });

  it.each([
    [SYNTHETIC_LOGGED_OUT_PAGE, 200, 'LOGGED_OUT'],
    ['<html>maintenance</html>', 200, 'BAD_PAGE'],
    [SYNTHETIC_LOGGED_IN_PAGE, 403, 'HTTP_STATUS'],
  ])('a page that gives no hash (%#): %s', async (page, status, code) => {
    const { client } = setup([respond('stale'), respond(page, status)]);
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'PAYMENT', SIGNAL, parse, stale),
    ).rejects.toMatchObject({ code });
  });

  it('a failed jar store does not fail the call', async () => {
    const { client, store } = setup([respond('fine', 200, ['stel_ssid=two'])]);
    store.save.mockImplementation(() => Promise.reject(new Error('db down')));
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'PAYMENT', SIGNAL, parse, stale),
    ).resolves.toBe('200:fine');
  });
});
