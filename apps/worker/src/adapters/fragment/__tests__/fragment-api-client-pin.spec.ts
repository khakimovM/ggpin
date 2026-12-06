import type { RawAnswer } from '../fragment-answers';
import {
  FragmentApiClient,
  FragmentShapeError,
  FragmentUnavailableError,
  type SessionPin,
} from '../fragment-api-client';
import type { FragmentJar } from '../fragment-cookie-jar';
import { FRAGMENT_PRODUCT_SPECS } from '../fragment-forms';
import { FragmentHttp, type FragmentFetch } from '../fragment-http';
import { FragmentRateLimiter } from '../fragment-rate-limit';
import type { SessionRow } from '../fragment-session.repository';

// S8 round 2 in the client (FAKE fetch, no Fragment shape assumed):
// - CR #6: one prepare pins the session row it started with; another row in between (a re-import,
//   a failover) is SESSION_CHANGED (transient), never a payment link from a second session.
// - CR #7: a parse function that throws is FragmentShapeError of that method (not a crash, not a
//   transient retry): the adapter turns it into SHAPE.

const NOW = new Date('2030-03-01T10:00:00Z');
const STARS = FRAGMENT_PRODUCT_SPECS.STARS;
const SIGNAL = new AbortController().signal;
const parse = (raw: RawAnswer): string => raw.body;
const never = (): boolean => false;

function row(id: string): SessionRow {
  return {
    id,
    status: 'ACTIVE',
    cookiesEnc: `blob-${id}`,
    lastOkAt: new Date(NOW.getTime() - 60_000),
    deadAt: null,
    lastError: null,
    createdAt: new Date(NOW.getTime() - 86_400_000),
  };
}

function setup(rows: SessionRow[]) {
  let fetched = 0;
  const fetch: FragmentFetch = () => {
    fetched += 1;
    return Promise.resolve(new Response('fine', { status: 200 }));
  };
  const jar: FragmentJar = { cookies: new Map([['stel_ssid', 'one']]), pageHash: 'feedface' };
  const store = { open: jest.fn(() => jar), save: jest.fn(() => Promise.resolve(true)) };
  const sessions = { active: jest.fn(() => Promise.resolve(rows.shift() ?? null)) };
  const client = new FragmentApiClient({
    http: new FragmentHttp({ fetch, timeoutMs: 200 }),
    sessions,
    store,
    limiter: new FragmentRateLimiter(
      {
        LOOKUP: { capacity: 5, refillEveryMs: 60_000 },
        PAYMENT: { capacity: 5, refillEveryMs: 60_000 },
      },
      () => NOW.getTime(),
    ),
    maxOkAgeMs: 3_600_000,
    now: () => NOW,
  });
  return { client, fetched: () => fetched };
}

describe('FragmentApiClient: the pinned session (CR #6)', () => {
  it('the same row for every step: all answered; the pin holds the first id', async () => {
    const { client, fetched } = setup([row('s1'), row('s1'), row('s1')]);
    const pin: SessionPin = { id: null };
    for (const method of [
      'searchStarsRecipient',
      'initBuyStarsRequest',
      'getBuyStarsLink',
    ] as const) {
      await expect(
        client.call(STARS, method, {}, 'PAYMENT', SIGNAL, parse, never, pin),
      ).resolves.toBe('fine');
    }
    expect(pin.id).toBe('s1');
    expect(fetched()).toBe(3);
  });

  it('another row in the middle: SESSION_CHANGED before any request on it', async () => {
    const { client, fetched } = setup([row('s1'), row('s2')]);
    const pin: SessionPin = { id: null };
    await client.call(STARS, 'searchStarsRecipient', {}, 'PAYMENT', SIGNAL, parse, never, pin);
    const error: unknown = await client
      .call(STARS, 'initBuyStarsRequest', {}, 'PAYMENT', SIGNAL, parse, never, pin)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FragmentUnavailableError);
    expect(error).toMatchObject({ code: 'SESSION_CHANGED' });
    expect(fetched()).toBe(1);
  });

  it('without a pin (a lookup) a new row is simply used', async () => {
    const { client } = setup([row('s1'), row('s2')]);
    await client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', SIGNAL, parse, never);
    await expect(
      client.call(STARS, 'searchStarsRecipient', {}, 'LOOKUP', SIGNAL, parse, never),
    ).resolves.toBe('fine');
  });
});

describe('FragmentApiClient: a parse that throws (CR #7)', () => {
  it('is FragmentShapeError of the method, not transient', async () => {
    const { client } = setup([row('s1')]);
    const broken = (): string => {
      throw new Error('unexpected token');
    };
    const error: unknown = await client
      .call(STARS, 'getBuyStarsLink', {}, 'PAYMENT', SIGNAL, broken, never)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FragmentShapeError);
    expect(error).not.toBeInstanceOf(FragmentUnavailableError);
    expect(error).toMatchObject({ method: 'getBuyStarsLink' });
  });
});
