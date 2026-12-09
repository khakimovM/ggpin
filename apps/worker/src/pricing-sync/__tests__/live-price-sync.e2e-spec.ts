import { LIVE_FX_SOURCES, MANUAL_FX_SOURCE, derivedFxSource, multiplyRates } from '@repo/shared';
import { NOTIFY_FULFILLMENT_STUB } from '../../adapters/__tests__/notify-queue-stub';
import { FxSyncService } from '../fx-sync.service';
import { LivePriceRepository } from '../live-price.repository';
import { BINANCE_URL, binanceTickerDoc } from './fx-doc-fixtures';
import { useLivePriceE2e } from './live-price-e2e-harness';

// K1 on the real ggpin_test Postgres: the k1_live_price_db_clock trigger, the live sync's SQL
// and a whole live FX run on documented source answers (fx-doc-fixtures.ts). No network: the
// fetch is a fake. Run through the e2e lock (the shared FxRate table's "latest" rows). The K2
// Fragment cost on the same harness: fragment-live-cost.e2e-spec.ts.
const MINUTE = 60_000;

describe('live price sync on the real database (K1)', () => {
  const h = useLivePriceE2e();

  it('(g) the database stamps a live row with its own clock, whatever the writer sends', async () => {
    const prisma = h.prisma();
    const future = new Date(Date.now() + 3_600_000);
    const before = await h.dbNow();
    const live = await prisma.fxRate.create({
      data: {
        pair: 'USDT_UZS',
        rate: '12000',
        source: LIVE_FX_SOURCES.USDT_UZS,
        createdAt: future,
      },
    });
    const fixture = await prisma.fxRate.create({
      data: { pair: 'USDT_UZS', rate: '12000', source: 'e2e-fixture', createdAt: future },
    });
    h.ours.push(fixture.id);
    const after = await h.dbNow();
    expect(live.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1);
    expect(live.createdAt.getTime()).toBeLessThanOrEqual(after.getTime() + 1);
    expect(fixture.createdAt).toEqual(future); // other rows are unchanged (fixtures, manual, simulator)
    const cost = await prisma.costSnapshot.create({
      data: {
        productId: h.fixtures().starsId,
        adapter: 'FRAGMENT',
        currency: 'TON',
        basisQuantity: 1,
        costMinor: 1n,
        source: 'live:fragment-usd:15000',
        createdAt: future,
      },
    });
    expect(cost.createdAt.getTime()).toBeLessThanOrEqual((await h.dbNow()).getTime() + 1);
    // A derived row of two live parents is stamped too; of other parents it is not.
    const ton = await prisma.fxRate.create({
      data: { pair: 'TON_USDT', rate: '1.3', source: LIVE_FX_SOURCES.TON_USDT },
    });
    const derived = await prisma.fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: '15600',
        source: derivedFxSource(ton.id, live.id),
        createdAt: future,
      },
    });
    const mixed = await prisma.fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: '15600',
        source: derivedFxSource(ton.id, fixture.id),
        createdAt: future,
      },
    });
    h.ours.push(mixed.id);
    expect(derived.createdAt.getTime()).toBeLessThan(future.getTime() - MINUTE);
    expect(mixed.createdAt).toEqual(future);
    await prisma.fxRate.deleteMany({
      where: { id: { in: [derived.id, mixed.id, fixture.id, ton.id, live.id] } },
    });
    await prisma.costSnapshot.delete({ where: { id: cost.id } });
  });

  it('(SA L-3) a derived row is trusted only in the exact shape and when it recomputes', async () => {
    const prisma = h.prisma();
    await h.removeLiveRows();
    const ton = await prisma.fxRate.create({
      data: { pair: 'TON_USDT', rate: '1.3', source: LIVE_FX_SOURCES.TON_USDT },
    });
    const usdt = await prisma.fxRate.create({
      data: { pair: 'USDT_UZS', rate: '12000', source: LIVE_FX_SOURCES.USDT_UZS },
    });
    const derivedRow = (rate: string, source: string) =>
      prisma.fxRate.create({ data: { pair: 'TON_UZS', rate, source } });
    const exact = multiplyRates('1.3', '12000', 'up');
    const good = await derivedRow(exact, derivedFxSource(ton.id, usdt.id));
    // Two live parents, so the database stamps all three; only the exact, recomputing one counts.
    await derivedRow('1', derivedFxSource(ton.id, usdt.id));
    await derivedRow(exact, `${derivedFxSource(ton.id, usdt.id)}*x`);
    const repo = h.moduleRef().get(LivePriceRepository);
    const now = await h.dbNow();
    const since = new Date(now.getTime() - 3_600_000);
    const until = new Date(now.getTime() + MINUTE);
    expect((await repo.derived('live', since, until)).map((r) => r.id)).toEqual([good.id]);
    expect((await repo.latestCostTonUsdt(since, until))?.id).toBe(ton.id);
    await h.removeLiveRows();
  });

  it("a whole live run: NOREF without an anchor, then the owner's fx:set anchors it", async () => {
    const prisma = h.prisma();
    await h.removeLiveRows();
    NOTIFY_FULFILLMENT_STUB.add.mockClear();
    const sync = h.moduleRef().get(FxSyncService);
    // Other suites may have left owner rows in the 24 h window: ours are the newest anchors.
    const at = new Date((await h.dbNow()).getTime() - MINUTE);
    const manual = async (pair: 'TON_USDT' | 'USDT_UZS', rate: string) => {
      const row = await prisma.fxRate.create({
        data: { pair, rate, source: MANUAL_FX_SOURCE, createdAt: at },
      });
      h.ours.push(row.id);
      return row;
    };
    const mTon = await manual('TON_USDT', '1.36');
    const mUsdt = await manual('USDT_UZS', '12200');
    const mDerived = await prisma.fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: multiplyRates('1.36', '12200', 'up'),
        source: derivedFxSource(mTon.id, mUsdt.id),
        createdAt: at,
      },
    });
    h.ours.push(mDerived.id);

    const result = await sync.run(new Date());
    expect(result).toEqual({ written: ['USDT_UZS', 'TON_USDT', 'TON_UZS'], skipped: [] });
    const rows = await prisma.fxRate.findMany({
      where: { source: { startsWith: 'live:' } },
      orderBy: { pair: 'asc' },
    });
    expect(rows.map((r) => [r.pair, r.rate, r.source])).toEqual([
      ['TON_USDT', '1.37200000', LIVE_FX_SOURCES.TON_USDT], // binance's, the higher one
      ['USDT_UZS', '12222.9796', LIVE_FX_SOURCES.USDT_UZS], // 12101.96 × 1.01
    ]);

    // The repository's SQL: the live extremes and the live-derived row are found.
    const repo = h.moduleRef().get(LivePriceRepository);
    const now = await h.dbNow();
    const since = new Date(now.getTime() - 3_600_000);
    const until = new Date(now.getTime() + MINUTE);
    expect(
      (await repo.extremes('TON_USDT', LIVE_FX_SOURCES.TON_USDT, since, until)).map((r) => r.rate),
    ).toEqual(['1.37200000']);
    expect((await repo.derived('live', since, until)).map((r) => r.rate)).toEqual([
      multiplyRates('1.37200000', '12222.9796', 'up'),
    ]);
    expect((await repo.derived('owner', since, until, true)).map((r) => r.id)).toEqual([
      mDerived.id,
    ]);
    expect((await repo.latestManual('TON_USDT', since, until))?.id).toBe(mTon.id);

    // The sources now disagree: TON_USDT is refused and the owner is alerted; CBU still writes.
    h.answers()[BINANCE_URL] = binanceTickerDoc('1.60');
    expect(await sync.run(new Date())).toEqual({ written: ['USDT_UZS'], skipped: ['TON_USDT'] });
    const queued = (NOTIFY_FULFILLMENT_STUB.add.mock.calls as unknown[][]).map((call) =>
      JSON.stringify(call[1]),
    );
    expect(queued.some((job) => /"refId":"TONUSDT_DIVERGENCE_\d+"/.test(job))).toBe(true);
    expect(queued.every((job) => job.includes('"alert":"priceSourceRefused"'))).toBe(true);
    h.answers()[BINANCE_URL] = binanceTickerDoc();
  });
});
