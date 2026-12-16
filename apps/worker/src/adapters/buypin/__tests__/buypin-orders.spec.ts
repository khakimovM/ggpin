import { CREATED, REFUSAL, listAnswer, row, statusAnswer } from '../__fixtures__/orders';
import { BuypinApiKey } from '../../../config/buypin-env';
import { BuypinClient } from '../buypin-client';
import { BuypinHttp } from '../buypin-http';
import { BUYPIN_MAX_ORDER_PAGES, BuypinOrders, type BuypinLookup } from '../buypin-orders';
import type { BuypinPlayer } from '../buypin-player';
import { BuypinRateLimiter } from '../buypin-rate-limit';
import { TEST_KEY, bodyOf, fakeBuypin, json, type Reply } from './buypin-fakes';

const SKU = { game: 'pubg-mobile-buykos-v2', productId: '60uc' } as const;
const PLAYER: BuypinPlayer = { playerId: '512345678', zone: null };
const MLBB = { game: 'mobile-legends-global', productId: '86' } as const;
const SENT = new Date('2026-12-16T10:00:00Z');
const LATER = new Date('2026-12-16T10:03:00Z');

function ordersOver(...replies: readonly Reply[]) {
  const { fetch, seen } = fakeBuypin(...replies);
  const http = new BuypinHttp({ fetch, key: new BuypinApiKey(TEST_KEY) });
  const limiter = new BuypinRateLimiter();
  const client = new BuypinClient(http, limiter);
  return { orders: new BuypinOrders(http, client, limiter), client, limiter, seen };
}
const place = (reply: Reply, player = PLAYER, sku: typeof SKU | typeof MLBB = SKU) => {
  const made = ordersOver(reply);
  return made.orders.place(sku, player, 1_000).then((placed) => ({ placed, ...made }));
};
const wanted = (over: Partial<BuypinLookup> = {}): BuypinLookup => ({
  sku: SKU,
  player: PLAYER,
  sentAfter: SENT,
  sentBefore: LATER,
  known: [],
  ...over,
});
const find = (...replies: readonly Reply[]) => ordersOver(...replies).orders.candidates(wanted());

describe('the purchase', () => {
  it('one documented POST; the id comes from the answer', async () => {
    const { placed, seen } = await place(json(CREATED, 201));
    expect(placed).toEqual({ kind: 'CREATED', orderId: 'S1-8F2KQ7' });
    expect(seen.map(({ url, init }) => [init.method, url, init.redirect])).toEqual([
      ['POST', 'https://buypin.net/api/v1/games/pubg-mobile-buykos-v2/order', 'manual'],
    ]);
    expect(await Promise.all(seen.map(bodyOf))).toEqual([
      '{"product_id":"60uc","user_id":"512345678"}',
    ]);
  });

  it('a game with zones gets `server`', async () => {
    const answer = { success: true, data: { order_id: 'S1-1', product_id: '86' } };
    const { seen } = await place(json(answer, 201), { playerId: '1', zone: '2001' }, MLBB);
    expect(await Promise.all(seen.map(bodyOf))).toEqual([
      '{"product_id":"86","user_id":"1","server":"2001"}',
    ]);
  });

  it.each<readonly [string, number, unknown]>([
    ['AUTH', 401, REFUSAL],
    ['AUTH', 403, REFUSAL],
    ['NOT_FOUND', 404, REFUSAL],
    ['REFUSED', 422, REFUSAL],
    ['RATE_LIMITED', 429, '<html>'],
  ])('a documented refusal (%s, HTTP %d) is one', async (code, status, body) => {
    const { placed, seen } = await place(json(body, status));
    expect(placed).toEqual({ kind: 'REFUSED', code });
    expect(seen).toHaveLength(1);
  });

  const moved = new Response('', { status: 302, headers: { location: 'https://evil.example' } });
  it.each<readonly [string, Reply]>([
    // "Don't create the order again": their guide about every 5xx, with any body.
    ['SERVER', json(REFUSAL, 500)],
    ['SERVER', json(CREATED, 502)],
    ['SERVER', json('<html>', 503)],
    ['NETWORK', new Error('socket hang up')],
    ['REDIRECT', moved],
    // The same status without BuyPin's error body: something in front of it answered.
    ['SHAPE', json('<html>', 403)],
    ['SHAPE', json({ error: 'blocked' }, 422)],
    ['SHAPE', json(CREATED, 202)],
    ['SHAPE', json('<html>', 201)],
    ['SHAPE', json({ success: true, data: { status: 'processing' } }, 201)],
    ['SHAPE', json({ success: false, data: CREATED.data }, 201)],
    ['SHAPE', json({ success: true, data: { ...CREATED.data, order_id: 'S1 8F' } }, 201)],
    // An answer about another pack does not name our order.
    ['SHAPE', json({ success: true, data: { ...CREATED.data, product_id: '325uc' } }, 201)],
  ])('anything else is UNKNOWN (%s): the order may exist', async (code, reply) => {
    const { placed, seen } = await place(reply);
    expect(placed).toEqual({ kind: 'UNKNOWN', code });
    expect(seen).toHaveLength(1);
  });

  it('a pack id that was never one leaves nothing', async () => {
    const bad = { game: SKU.game, productId: '../order' } as unknown as typeof SKU;
    const { placed, seen } = await place(json(CREATED, 201), PLAYER, bad);
    expect(placed).toEqual({ kind: 'REFUSED', code: 'BAD_CALL' });
    expect(seen).toEqual([]);
  });

  it('a 429 closes every lane, so the next order gets no token', async () => {
    const { orders, limiter } = await place(json('', 429));
    expect(limiter.take('LOOKUP')).toBe(false);
    expect(await orders.reserve()).toBe(false);
  });

  it('a 429 on a customer’s player check stops the purchase too, not its reads', async () => {
    const { orders, limiter } = ordersOver(json(statusAnswer('completed')));
    expect(await orders.reserve()).toBe(true);
    limiter.pause('LOOKUP', 30);
    const waited = jest.spyOn(limiter, 'waitFor');
    expect(await orders.reserve()).toBe(false);
    // No token is spent on an order that cannot go: the retries would starve the reads.
    expect(waited).not.toHaveBeenCalled();
    expect(await orders.status(SKU.game, 'S1-8F2KQ7')).toMatchObject({ state: 'COMPLETED' });
  });

  it('a 429 that comes while the purchase waits for its token stops it as well', async () => {
    const { orders, limiter } = ordersOver(json(CREATED, 201));
    const take = limiter.waitFor.bind(limiter);
    jest.spyOn(limiter, 'waitFor').mockImplementation(async (...args) => {
      const taken = await take(...args);
      limiter.pause('LOOKUP', 30);
      return taken;
    });
    expect(await orders.reserve()).toBe(false);
  });

  it('its token comes from the ORDER lane: customers and prices cannot use it up', async () => {
    const { orders, limiter } = ordersOver(json(CREATED, 201));
    while (limiter.take('LOOKUP'));
    while (limiter.take('READ'));
    expect(await orders.reserve()).toBe(true);
    while (limiter.take('ORDER'));
    expect(await orders.reserve(AbortSignal.timeout(20))).toBe(false);
  });
});

describe('the status of an order', () => {
  it.each([
    ['completed', 'COMPLETED'],
    ['delivered', 'COMPLETED'],
    ['failed', 'FAILED'],
    ['refunded', 'REFUNDED'],
    ['pending', 'PENDING'],
    ['processing', 'PENDING'],
    ['code_required', 'PENDING'],
    // "Treat any status you don't know as still in progress."
    ['COMPLETED', 'PENDING'],
    ['cancelled', 'PENDING'],
  ])('%s -> %s, about the order the answer names', async (status, state) => {
    const { orders, seen } = ordersOver(json(statusAnswer(status, 'S1-OTHER')));
    const read = await orders.status(SKU.game, 'S1-8F2KQ7');
    expect(read).toEqual({ orderId: 'S1-OTHER', state });
    expect([seen[0]?.url, seen[0]?.init.body]).toEqual([
      'https://buypin.net/api/v1/games/pubg-mobile-buykos-v2/order/status',
      '{"order_id":"S1-8F2KQ7"}',
    ]);
  });

  it.each([
    statusAnswer(7),
    statusAnswer('completed', null),
    { success: true, data: [] },
    { ...statusAnswer('completed'), success: false },
  ])('an unknown shape is no status (%j)', async (body) => {
    expect(await ordersOver(json(body)).orders.status(SKU.game, 'S1-8F2KQ7')).toBeNull();
  });

  it.each([404, 422, 500])('HTTP %d is a throw: asked again later', async (status) => {
    const { orders } = ordersOver(json(REFUSAL, status));
    await expect(orders.status(SKU.game, 'S1-8F2KQ7')).rejects.toThrow('buypin request failed');
  });
});

describe('the order list', () => {
  it('our pack, player and time only; the day filter is wide enough for any time zone', async () => {
    const { orders, seen } = ordersOver(
      json(
        listAnswer([
          row(),
          row({ order_id: 'S1-PACK', product_id: '325uc' }),
          row({ order_id: 'S1-PLAYER', game_user_id: '5123456789' }),
          row({ order_id: 'S1-EARLY', created_at: '2026-12-16T09:49:59Z' }),
          row({ order_id: 'S1-LATE', created_at: '2026-12-16T10:13:01Z' }),
          row({ order_id: 'S1-EDGE', created_at: '2026-12-16T09:50:00Z' }),
          // A number and leading zeros are the same player.
          row({ order_id: 'S1-NUMBER', game_user_id: 512345678 }),
        ]),
      ),
    );
    const found = await orders.candidates(wanted());
    expect(found).toEqual(['S1-8F2KQ7', 'S1-EDGE', 'S1-NUMBER']);
    expect(seen[0]?.url).toBe(
      'https://buypin.net/api/v1/orders?page=1&per_page=100&date_from=2026-12-15',
    );
  });

  it('every page is read; an empty list is an answer', async () => {
    const other = row({ product_id: '325uc' });
    expect(await find(json(listAnswer([other], 1, 2)), json(listAnswer([row()], 2, 2)))).toEqual([
      'S1-8F2KQ7',
    ]);
    expect(await find(json(listAnswer([])))).toEqual([]);
  });

  const noMeta = { success: true, data: [row()] };
  const without = (key: string) => {
    const { [key]: _gone, ...rest } = row();
    return rest;
  };
  it.each<readonly [string, readonly Reply[]]>([
    ['no page count', [json(noMeta)]],
    ['a page that fails', [json(listAnswer([row()], 1, 2)), json('', 503)]],
    ['the first page again', [json(listAnswer([row()], 1, 2))]],
    ['a row without a pack', [json(listAnswer([without('product_id')]))]],
    ['a row without a player', [json(listAnswer([without('game_user_id')]))]],
    ['our pack with an empty player', [json(listAnswer([row({ game_user_id: null })]))]],
    ['our row without a time', [json(listAnswer([without('created_at')]))]],
    [
      'our row with a time of no zone',
      [json(listAnswer([row({ created_at: '2026-12-16 10:00' })]))],
    ],
    ['our row without an id', [json(listAnswer([without('order_id')]))]],
    [
      'a row of somebody else without an id',
      [json(listAnswer([{ ...without('order_id'), product_id: '325uc' }]))],
    ],
  ])('not readable to the end (%s) is never "not there"', async (_name, replies) => {
    await expect(find(...replies)).rejects.toThrow('buypin request failed');
  });

  it('more pages than one lookup reads is "not read"', async () => {
    const pages = Array.from({ length: BUYPIN_MAX_ORDER_PAGES }, (_, i) =>
      json(listAnswer([], i + 1, 99)),
    );
    await expect(find(...pages)).rejects.toThrow('TOO_LARGE');
  });

  it('a zone game compares the zone, and cannot judge a row without one', async () => {
    const mine = (zone: unknown) =>
      ordersOver(
        json(listAnswer([row({ product_id: '86', game_user_id: '1', game_zone_id: zone })])),
      ).orders.candidates(wanted({ sku: MLBB, player: { playerId: '1', zone: '2001' } }));
    expect(await mine(2001)).toEqual(['S1-8F2KQ7']);
    expect(await mine('2002')).toEqual([]);
    await expect(mine(null)).rejects.toThrow('SHAPE');
  });
});

describe('our orders with a known id prove that the list says what we think', () => {
  const known = {
    orderId: 'S1-KNOWN',
    sku: { game: 'pubg-mobile-r2', productId: '325uc' },
    player: { playerId: '777', zone: null },
    sentAt: SENT,
  } as const;
  const theirs = (patch: Record<string, unknown> = {}) =>
    row({
      order_id: 'S1-KNOWN',
      product_id: '325uc',
      game_user_id: '777',
      created_at: '2026-12-16T10:00:20Z',
      ...patch,
    });
  const look = (shown: Record<string, unknown>) =>
    ordersOver(json(listAnswer([shown]))).orders.candidates(wanted({ known: [known] }));

  it('shown as we bought it: the list is believed', async () => {
    expect(await look(theirs())).toEqual([]);
  });

  it.each([
    ['another pack (a number of their own)', { product_id: 8841 }],
    ['another player (their user id?)', { game_user_id: '42' }],
    ['no player', { game_user_id: null }],
    ['a time long before we sent it', { created_at: '2026-12-16T09:49:59Z' }],
    ['a time long after it', { created_at: '2026-12-16T10:12:01Z' }],
    ['a time without a zone', { created_at: '2026-12-16 10:00:20' }],
  ])('shown with %s: not readable, never "not there"', async (_name, patch) => {
    await expect(look(theirs(patch))).rejects.toThrow('SHAPE');
  });

  it('a zone game: another zone is another account', async () => {
    const zoned = {
      ...known,
      sku: MLBB,
      player: { playerId: '777', zone: '2001' },
    };
    const shown = (zone: unknown) =>
      ordersOver(
        json(listAnswer([theirs({ product_id: '86', game_zone_id: zone })])),
      ).orders.candidates(wanted({ known: [zoned] }));
    expect(await shown(2001)).toEqual([]);
    await expect(shown('2002')).rejects.toThrow('SHAPE');
    await expect(shown(null)).rejects.toThrow('SHAPE');
  });
});
