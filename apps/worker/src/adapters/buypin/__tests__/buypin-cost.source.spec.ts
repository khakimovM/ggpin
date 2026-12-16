import { Logger } from '@nestjs/common';
import { LIVE_BUYPIN_COST_SOURCE } from '@repo/shared';
import products from '../__fixtures__/public-products.json';
import type { BuypinFetch } from '../buypin-http';
import type { CostProduct } from '../../../pricing-sync/cost-sources/cost-source';
import { BUYPIN_GAMES } from '../buypin-games';
import { BUYPIN_BUCKETS } from '../buypin-rate-limit';
import { BUYPIN_JUMP_WINDOW_MS, BuypinCostSource } from '../buypin-cost.source';
import { NOW, clientOver, fakeBuypin, json } from './buypin-fakes';

const UC = products.products['pubg-mobile-buykos-v2'];
const product = (...codes: readonly (string | null)[]): CostProduct => ({
  productId: 'p1',
  slug: 'pubg-mobile',
  allowCustomQty: false,
  skus: codes.map((supplierSku, i) => ({ id: `s${String(i)}`, quantity: 60, supplierSku })),
});

/** The source over a fake list, with the last known cost of each pack id. */
function sourceOver(
  fetch: BuypinFetch,
  surchargeBps = 0,
  previous: Readonly<Record<string, bigint>> = {},
) {
  const previousCost = jest.fn((_product: string, skuId: string | null, ..._rest: unknown[]) => {
    const costMinor = previous[skuId ?? ''];
    const row = costMinor === undefined ? null : { id: 'c', costMinor, createdAt: new Date(NOW) };
    return Promise.resolve(row);
  });
  const refused = jest.fn((..._args: unknown[]) => Promise.resolve());
  const reads = { dbNow: () => Promise.resolve(new Date(NOW)), previousCost };
  const source = new BuypinCostSource(clientOver(fetch), surchargeBps, reads, { refused });
  const alerts = () => refused.mock.calls.map(([scope, cause]) => [scope, cause]);
  return { source, previousCost, alerts };
}

beforeEach(() => void jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('BuypinCostSource (D-108)', () => {
  it('prices exactly the asked codes, the surcharge rounded up, one list per game', async () => {
    const { fetch, seen } = fakeBuypin(json(UC));
    const lines = await sourceOver(fetch, 333).source.costs(
      product('pubg-mobile-buykos-v2/60uc', 'pubg-mobile-buykos-v2/325uc'),
    );
    // 907000 x 1.0333 = 937203.1 and 4532000 x 1.0333 = 4682915.6: up, never down.
    const line = { basisQuantity: 60, currency: 'USDT', source: LIVE_BUYPIN_COST_SOURCE };
    expect(lines).toEqual([
      { ...line, skuId: 's0', costMinor: 937_204n },
      { ...line, skuId: 's1', costMinor: 4_682_916n },
    ]);
    expect(seen).toHaveLength(1);
  });

  it('one list per game for the whole sync run, read again in the next one; a failed one too', async () => {
    const { fetch, seen } = fakeBuypin(json(UC), json('', 503), json(UC));
    const { source } = sourceOver(fetch);
    const [pack, other] = [
      product('pubg-mobile-buykos-v2/60uc'),
      { ...product('pubg-mobile-buykos-v2/325uc'), productId: 'p2' },
    ];
    const first = { startedAtMs: 1 };
    expect(await source.costs(pack, first)).toHaveLength(1);
    expect(await source.costs(other, first)).toHaveLength(1);
    expect(seen).toHaveLength(1);
    // Compared by identity: another run never gets an old price, also at the same moment.
    const failed = { startedAtMs: 1 };
    for (const one of [pack, other]) {
      await expect(source.costs(one, failed)).rejects.toThrow('SERVER');
    }
    expect(seen).toHaveLength(2);
    expect(await source.costs(pack)).toHaveLength(1);
    expect(await source.costs(other)).toHaveLength(1);
    expect(seen).toHaveLength(4);
  });

  it('every game of the shop in one run fits the READ budget, the health look included', async () => {
    const { fetch, seen } = fakeBuypin(json(UC));
    const { source } = sourceOver(fetch);
    const run = { startedAtMs: 1 };
    // Two products of one game, as a catalog may have them.
    for (const game of [...BUYPIN_GAMES, ...BUYPIN_GAMES]) {
      await source.costs({ ...product(`${game}/60uc`), productId: game }, run);
    }
    expect(seen).toHaveLength(BUYPIN_GAMES.length);
    expect(BUYPIN_GAMES.length + 1).toBeLessThanOrEqual(BUYPIN_BUCKETS.READ.capacity);
  });

  it('a manual, unknown, foreign or missing code, or a price out of bounds, gets no row', async () => {
    const rows = [
      { id: 'tiny', price: '0.049', is_active: true },
      { id: 'huge', price: '1000.01', is_active: true },
    ];
    const { fetch } = fakeBuypin(json({ success: true, data: [...UC.data, ...rows] }));
    const lines = await sourceOver(fetch, 0).source.costs(
      product(
        'pubg-mobile-buykos-v2/3850uc',
        'pubg-mobile-buykos-v2/61uc',
        'steam/60uc',
        '60uc',
        null,
        'pubg-mobile-buykos-v2/tiny',
        'pubg-mobile-buykos-v2/huge',
      ),
    );
    expect(lines).toEqual([]);
  });

  it('Stars, Premium and a custom quantity are never asked about', async () => {
    const { fetch, seen } = fakeBuypin(json(UC));
    const { source } = sourceOver(fetch);
    const pack = product('pubg-mobile-buykos-v2/60uc');
    expect(await source.costs({ ...pack, slug: 'telegram-premium' })).toEqual([]);
    expect(await source.costs({ ...pack, allowCustomQty: true })).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('a failed list fails this product: no row is made up', async () => {
    const { source } = sourceOver(fakeBuypin(json({}, 503)).fetch);
    await expect(source.costs(product('oxide/p1'))).rejects.toThrow('SERVER');
  });

  it('a failed list leaves only its own game unpriced, and is asked once', async () => {
    const { fetch, seen } = fakeBuypin(json({}, 503), json(UC));
    const lines = await sourceOver(fetch, 0).source.costs(
      product('oxide/p1', 'oxide/p2', 'pubg-mobile-buykos-v2/60uc'),
    );
    expect(lines.map(({ skuId }) => skuId)).toEqual(['s2']);
    expect(seen).toHaveLength(2);
  });

  describe('a price that jumps (the last row of the same pack and code, 24 h)', () => {
    const CODE = 'pubg-mobile-buykos-v2/60uc';
    // The list says 907000 micro-USD.
    it.each([
      ['20 % up is allowed', 755_834n, []],
      ['more is not', 755_833n, [['BUYPIN', 'JUMP']]],
      ['20 % down is allowed', 1_133_750n, []],
      ['more is not', 1_133_751n, [['BUYPIN', 'JUMP']]],
    ])('%s', async (_name, before, alerts) => {
      const t = sourceOver(fakeBuypin(json(UC)).fetch, 0, { s0: before });
      expect(await t.source.costs(product(CODE))).toHaveLength(alerts.length === 0 ? 1 : 0);
      expect(t.alerts()).toEqual(alerts);
      expect(t.previousCost).toHaveBeenCalledWith(
        'p1',
        's0',
        LIVE_BUYPIN_COST_SOURCE,
        new Date(NOW - BUYPIN_JUMP_WINDOW_MS),
        expect.any(Date),
        CODE,
      );
    });

    it('one pack that jumps does not take the others with it', async () => {
      const t = sourceOver(fakeBuypin(json(UC)).fetch, 0, { s0: 9_000_000n, s1: 4_532_000n });
      const lines = await t.source.costs(product(CODE, 'pubg-mobile-buykos-v2/325uc'));
      expect(lines.map(({ skuId }) => skuId)).toEqual(['s1']);
    });
  });

  it('a list without any pack of the product: the owner hears; a failed list is not that', async () => {
    const empty = sourceOver(fakeBuypin(json({ success: true, data: [] })).fetch);
    expect(await empty.source.costs(product('oxide/p1'))).toEqual([]);
    expect(empty.alerts()).toEqual([['BUYPIN', 'EMPTY']]);

    const renamed = sourceOver(fakeBuypin(json(UC)).fetch);
    await renamed.source.costs(product('pubg-mobile-buykos-v2/61uc'));
    expect(renamed.alerts()).toEqual([['BUYPIN', 'EMPTY']]);

    const down = sourceOver(fakeBuypin(json({}, 503)).fetch);
    await expect(down.source.costs(product('oxide/p1'))).rejects.toThrow('SERVER');
    expect(down.alerts()).toEqual([]);
  });
});
