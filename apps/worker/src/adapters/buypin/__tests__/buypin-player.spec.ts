import { MAX_RAW_NAME_LENGTH, recipientResult, visibleName } from '../buypin-player';
import { clientOver, fakeBuypin, json, type Reply } from './buypin-fakes';

// D-108 (5): the player check. The table's one rule: never a false FOUND, and NOT_FOUND only with
// evidence (docs/suppliers/buypin.md, 422 has two documented meanings).

const PLAYER = { playerId: '512345678', zone: null };
const FOUND = { success: true, message: 'ok', data: { username: 'Player1' } };
const INVALID = { success: false, message: 'anything at all' };
const named = (username: unknown): Response => json({ success: true, data: { username } });

describe('validatePlayer', () => {
  it('a name is FOUND, with a handle of the game and the whole player', async () => {
    const client = clientOver(fakeBuypin(json(FOUND)).fetch);
    expect(await client.validatePlayer('oxide', PLAYER)).toEqual({
      status: 'FOUND',
      providerRef: 'oxide/512345678',
      displayName: 'Player1',
    });
    const zoned = { playerId: '1234567', zone: '2001' };
    expect(await client.validatePlayer('mobile-legends-global', zoned)).toMatchObject({
      providerRef: 'mobile-legends-global/1234567/2001',
    });
  });

  it.each<readonly [string, Reply]>([
    ['success: false with a name', json({ ...FOUND, success: false })],
    ['success as text', json({ ...FOUND, success: 'true' })],
    ['no name', json({ success: true, data: {} })],
    ['a null name', named(null)],
    ['an empty name', named('  ')],
    ['an invisible name', named('​ㅤ⠀')],
    ...[
      'N/A',
      'NA',
      'null',
      '(null)',
      'undefined',
      'Unknown',
      'NONE',
      'Not found',
      ' - ',
      '--',
    ].map((filler) => [`the filler "${filler}"`, named(filler)] as const),
    ['the id sent back as the name', named('512345678')],
    ['the id sent back with a label', named('ID: 512345678')],
    ['a name with another status', json(FOUND, 201)],
    ['a name in a 422', json(FOUND, 422)],
    ['not JSON', json('<html>')],
    ['a 422 before any name was seen', json(INVALID, 422)],
    ['no Validation plan', json(INVALID, 403)],
    ['a refused key', json(INVALID, 401)],
    ['an unknown game', json(INVALID, 404)],
    ['a 429', json(INVALID, 429)],
    ['an outage', json(INVALID, 503)],
    ['a redirect', new Response(null, { status: 302 })],
    ['a network failure', new Error('down')],
  ])('%s is UNAVAILABLE', async (_name, reply) => {
    const client = clientOver(fakeBuypin(reply).fetch);
    expect(await client.validatePlayer('oxide', PLAYER)).toEqual({ status: 'UNAVAILABLE' });
  });

  it('an echo of the id and the zone, or a filler, is no name and proves no validator', async () => {
    const zoned = { playerId: '1234567', zone: '2001' };
    const replies = ['1234567 (2001)', '12345672001', 'null'].map(named);
    const client = clientOver(fakeBuypin(...replies, json(INVALID, 422)).fetch);
    for (let i = 0; i < replies.length + 1; i += 1) {
      const answer = await client.validatePlayer('magic-chess', zoned);
      expect(answer).toEqual({ status: 'UNAVAILABLE' });
    }
  });

  it('a 422 is NOT_RECOGNIZED only once THIS game is known to have a validator', async () => {
    const refused = json(INVALID, 422);
    const { fetch } = fakeBuypin(json(FOUND), refused, refused, json('<html>', 422));
    const client = clientOver(fetch);
    await client.validatePlayer('oxide', PLAYER);
    expect(await client.validatePlayer('oxide', PLAYER)).toEqual({ status: 'NOT_RECOGNIZED' });
    expect(await client.validatePlayer('delta-force', PLAYER)).toEqual({ status: 'UNAVAILABLE' });
    // Not BuyPin's documented error body: a proxy's page says nothing about a player.
    expect(await client.validatePlayer('oxide', PLAYER)).toEqual({ status: 'UNAVAILABLE' });
  });

  it('NOT_RECOGNIZED is "not found" before the payment only; a paid order is never failed by it', () => {
    const unsure = { status: 'NOT_RECOGNIZED' } as const;
    expect(recipientResult(unsure, 'BEFORE_PAYMENT')).toEqual({ status: 'NOT_FOUND' });
    expect(recipientResult(unsure, 'AFTER_PAYMENT')).toEqual({ status: 'UNAVAILABLE' });
    const found = { status: 'FOUND', providerRef: 'oxide/1', displayName: 'Ali' } as const;
    for (const check of [found, { status: 'UNAVAILABLE' } as const]) {
      expect(recipientResult(check, 'BEFORE_PAYMENT')).toBe(check);
      expect(recipientResult(check, 'AFTER_PAYMENT')).toBe(check);
    }
  });

  it('a form that does not fit the game asks nothing', async () => {
    const { fetch, seen } = fakeBuypin(json(FOUND));
    const client = clientOver(fetch);
    const answers = [
      await client.validatePlayer('oxide', { playerId: '1', zone: '2' }),
      await client.validatePlayer('magic-chess', PLAYER),
      await client.validatePlayer('oxide', { playerId: '', zone: null }),
      await client.validatePlayer('oxide', { playerId: '12 34', zone: null }),
    ];
    expect(answers.filter(({ status }) => status !== 'UNAVAILABLE')).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('visibleName: what draws nothing is removed, what is left is the name', () => {
    expect(visibleName('‮Ali​ \t Vali\u0000ㅤ')).toBe('Ali Vali');
    expect(visibleName('Игрок ★')).toBe('Игрок ★');
    expect(visibleName('́')).toBeNull();
    expect(visibleName('a'.repeat(129))).toBeNull();
    // The raw length is bounded before any cleaning: one over it is refused unread.
    const padded = `Ali${'\u200b'.repeat(MAX_RAW_NAME_LENGTH - 3)}`;
    expect(visibleName(padded)).toBe('Ali');
    expect(visibleName(`${padded}\u200b`)).toBeNull();
  });
});
