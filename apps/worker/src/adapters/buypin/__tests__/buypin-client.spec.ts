import { inspect } from 'node:util';
import { BuypinError, BUYPIN_MAX_BODY_BYTES } from '../buypin-http';
import { BuypinRateLimiter, type BuypinLane } from '../buypin-rate-limit';
import { NOW, TEST_KEY, clientOver, fakeBuypin, json, meAnswer, type Reply } from './buypin-fakes';

const PLAYER = { playerId: '512345678', zone: null };
const FOUND = { success: true, message: 'ok', data: { username: 'Player1' } };
const INVALID = { success: false, message: 'anything at all' };

async function failureOf(work: Promise<unknown>): Promise<BuypinError> {
  const error: unknown = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof BuypinError)) throw new Error('expected a BuypinError');
  return error;
}

describe('what goes out', () => {
  it('one fixed host, the key in X-API-Key, and only calls that cost nothing', async () => {
    const { fetch, seen } = fakeBuypin(
      json(meAnswer()),
      json({ success: true, data: [] }),
      json(FOUND),
    );
    const client = clientOver(fetch);
    await client.account();
    await client.prices('oxide');
    await client.validatePlayer('oxide', PLAYER);
    await client.validatePlayer('magic-chess', { playerId: '1234567', zone: '2001' });
    const base = 'https://buypin.net/api/v1';
    expect(seen.map(({ url, init }) => [init.method, url, init.body])).toEqual([
      ['GET', `${base}/me`, undefined],
      ['GET', `${base}/games/oxide/products`, undefined],
      ['POST', `${base}/games/oxide/validate-player`, '{"player_id":"512345678"}'],
      [
        'POST',
        `${base}/games/magic-chess/validate-player`,
        '{"player_id":"1234567","server_id":"2001"}',
      ],
    ]);
    for (const { init } of seen) {
      expect(init.redirect).toBe('manual');
      expect(new Headers(init.headers).get('x-api-key')).toBe(TEST_KEY);
      expect(new Headers(init.headers).get('user-agent')).toBe('Mozilla/5.0');
    }
  });

  it('a game outside the allowlist never becomes a path', async () => {
    const { fetch, seen } = fakeBuypin(json({ success: true, data: [] }));
    const game = '../orders' as 'oxide';
    expect((await failureOf(clientOver(fetch).prices(game))).code).toBe('BAD_CALL');
    expect(seen).toEqual([]);
  });

  it('an aborted caller sends nothing', async () => {
    const { fetch, seen } = fakeBuypin(json(FOUND));
    const result = await clientOver(fetch).validatePlayer('oxide', PLAYER, AbortSignal.abort());
    expect(result).toEqual({ status: 'UNAVAILABLE' });
    expect(seen).toEqual([]);
  });
});

describe('failures', () => {
  const moved = { status: 302, headers: { location: 'https://evil.example' } };
  const huge = (): Response => json(`"${'x'.repeat(BUYPIN_MAX_BODY_BYTES)}"`);
  it.each<readonly [string, Reply]>([
    ['REDIRECT', new Response(JSON.stringify(meAnswer()), moved)],
    ['NETWORK', new Error(`connect failed, key ${TEST_KEY}`)],
    ['TOO_LARGE', huge],
    ['AUTH', json({ success: false, message: TEST_KEY }, 401)],
    ['AUTH', json(INVALID, 403)],
    // A 403 that BuyPin did not write says nothing about the key.
    ['SERVER', json('<html>', 403)],
    ['SERVER', json({ error: 'blocked' }, 403)],
    ['NOT_FOUND', json(INVALID, 404)],
    ['REFUSED', json(INVALID, 422)],
    ['RATE_LIMITED', json(INVALID, 429)],
    ['SERVER', json('<html>', 503)],
    ['SHAPE', json('<html>')],
    ['SHAPE', json(meAnswer(), 201)],
  ])('%s: a fixed code, never the key or the answer', async (code, reply) => {
    const { fetch, seen } = fakeBuypin(reply);
    const error = await failureOf(clientOver(fetch).account());
    expect(error.code).toBe(code);
    const printed = `${inspect(error, { depth: 5, showHidden: true })}${String(error.stack)}`;
    expect(printed).not.toContain(TEST_KEY);
    // Never followed, never retried.
    expect(seen).toHaveLength(1);
  });

  it('a body that never ends is cut off by the timeout', async () => {
    const endless = (): Response =>
      new Response(new ReadableStream<Uint8Array>({ start: () => undefined }));
    const { fetch } = fakeBuypin(endless);
    expect((await failureOf(clientOver(fetch, Date.now, 30).account())).code).toBe('TIMEOUT');
  });
});

describe('the request budget', () => {
  it('player checks stay at 22 a minute, all under 60, and cannot starve reads or orders', async () => {
    let now = NOW;
    const { fetch, seen } = fakeBuypin(json(INVALID, 503));
    const limiter = new BuypinRateLimiter(() => now);
    const client = clientOver(fetch, () => now, undefined, limiter);
    let lookups = 0;
    let orders = 0;
    for (; now <= NOW + 60_000; now += 100) {
      const before = seen.length;
      await client.validatePlayer('oxide', PLAYER);
      lookups += seen.length - before;
      await client.account().catch(() => undefined);
      if (limiter.take('ORDER')) orders += 1;
    }
    expect(lookups).toBeLessThanOrEqual(22);
    expect(lookups).toBeGreaterThan(19);
    expect(seen.length - lookups).toBeGreaterThanOrEqual(13);
    expect(orders).toBeGreaterThanOrEqual(18);
    expect(seen.length + orders).toBeLessThanOrEqual(57);
  });

  it.each<readonly [Record<string, string>, number]>([
    [{ 'retry-after': '120' }, 120_000],
    [{}, 60_000],
    [{ 'retry-after': 'tomorrow' }, 60_000],
    [{ 'retry-after': '999999' }, 600_000],
  ])('a 429 (%j) on a read closes every lane for %d ms', async (headers, waitMs) => {
    let now = NOW;
    const { fetch, seen } = fakeBuypin(json(INVALID, 429, headers), json(meAnswer()));
    const client = clientOver(fetch, () => now);
    await failureOf(client.account());
    now += waitMs - 1;
    expect((await failureOf(client.account())).code).toBe('BUDGET');
    expect(await client.validatePlayer('oxide', PLAYER)).toEqual({ status: 'UNAVAILABLE' });
    expect(seen).toHaveLength(1);
    now += 1;
    await client.account();
    expect(seen).toHaveLength(2);
  });

  it('a 429 pauses even when its body never ends or is too long', async () => {
    const endless = new ReadableStream<Uint8Array>({ start: () => undefined });
    const long = 'x'.repeat(BUYPIN_MAX_BODY_BYTES + 1);
    for (const body of [endless, long]) {
      const { fetch, seen } = fakeBuypin(() => new Response(body, { status: 429 }));
      const client = clientOver(fetch, () => NOW, 30);
      expect((await failureOf(client.account())).code).toBe('RATE_LIMITED');
      expect((await failureOf(client.account())).code).toBe('BUDGET');
      expect(seen).toHaveLength(1);
    }
  });

  it('a 429 on a player check closes the player checks only', async () => {
    let now = NOW;
    const { fetch, seen } = fakeBuypin(json(INVALID, 429), json(meAnswer()), json(FOUND));
    const client = clientOver(fetch, () => now);
    await client.validatePlayer('oxide', PLAYER);
    await client.account();
    await client.validatePlayer('oxide', PLAYER);
    expect(seen).toHaveLength(2);
    now += 60_000;
    expect((await client.validatePlayer('oxide', PLAYER)).status).toBe('FOUND');
  });

  it.each<readonly BuypinLane[]>([
    ['READ', 'READ'],
    ['READ', 'LOOKUP'],
  ])('a later, shorter Retry-After never shortens a pause (%s, then %s)', (first, second) => {
    let now = NOW;
    const limiter = new BuypinRateLimiter(() => now);
    limiter.pause(first, 300);
    limiter.pause(second, 1);
    now += 299_999;
    expect([limiter.take('LOOKUP'), limiter.take('READ')]).toEqual([false, false]);
    now += 1;
    expect([limiter.take('LOOKUP'), limiter.take('READ')]).toEqual([true, true]);
  });
});
