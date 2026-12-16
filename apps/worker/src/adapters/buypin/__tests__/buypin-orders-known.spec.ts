import { listAnswer, row } from '../__fixtures__/orders';
import { json, type Reply } from './buypin-fakes';
import { MLBB, SENT, ordersOver, wanted } from './buypin-orders.fixtures';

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

  describe('none of them is in the list (D-4)', () => {
    const none = (known_: readonly (typeof known | { sentAt: Date })[], ...replies: Reply[]) =>
      ordersOver(...(replies.length > 0 ? replies : [json(listAnswer([row()]))])).orders.candidates(
        wanted({ known: known_.map((over) => ({ ...known, ...over })) }),
      );
    const sentAt = (iso: string) => ({ sentAt: new Date(iso) });

    it.each([
      ['five minutes before', '2026-12-16T09:58:00Z'],
      // date_from=2026-12-15 begins at noon UTC in the last time zone, and 10 minutes of clock skew.
      ['at the beginning of the asked days', '2026-12-15T12:10:00Z'],
    ])('one sent %s must be there: not readable', async (_name, iso) => {
      await expect(none([sentAt(iso)])).rejects.toThrow('LIST_NOT_OURS');
      // Also when the list is empty, and beside orders that need not be there.
      await expect(none([sentAt(iso)], json(listAnswer([])))).rejects.toThrow('LIST_NOT_OURS');
      await expect(none([sentAt('2026-12-16T10:02:59Z'), sentAt(iso)])).rejects.toThrow(
        'LIST_NOT_OURS',
      );
    });

    it.each([
      ['a moment ago: the list may lag behind', '2026-12-16T09:58:00.001Z'],
      ['before the asked days, in some time zone', '2026-12-15T12:09:59Z'],
    ])('one sent %s need not be there', async (_name, iso) => {
      expect(await none([sentAt(iso)])).toEqual(['S1-8F2KQ7']);
    });

    it('one of them on any page is enough', async () => {
      const pages = [json(listAnswer([theirs()], 1, 2)), json(listAnswer([row()], 2, 2))];
      const old = { orderId: 'S1-GONE', ...sentAt('2026-12-16T09:00:00Z') };
      expect(await none([known, old], ...pages)).toEqual(['S1-8F2KQ7']);
      await expect(none([old], ...pages)).rejects.toThrow('LIST_NOT_OURS');
    });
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
