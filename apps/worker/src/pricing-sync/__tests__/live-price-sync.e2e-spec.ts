import { Test, type TestingModule } from '@nestjs/testing';
import { createPrismaClient, type PrismaClient } from '@repo/db';
import {
  LIVE_FX_SOURCES,
  MANUAL_FX_SOURCE,
  derivedFxSource,
  multiplyRates,
  type PriceAlertCause,
  type PriceAlertScope,
} from '@repo/shared';
import { FragmentCostSource } from '../../adapters/fragment/fragment-cost.source';
import {
  NOTIFY_FULFILLMENT_STUB,
  NotifyQueueStub,
} from '../../adapters/__tests__/notify-queue-stub';
import { WorkerConfigModule } from '../../config/config.module';
import { buildE2eEnv } from '../../config/__tests__/e2e-env';
import { PrismaModule } from '../../infra/prisma/prisma.module';
import { RedisModule } from '../../infra/redis/redis.module';
import { PRICE_FETCH } from '../fx-sources/json-get';
import { tashkentDay } from '../fx-sources/public-rate-clients';
import { FxSyncService } from '../fx-sync.service';
import { LivePriceRepository } from '../live-price.repository';
import { PriceSyncProcessor } from '../price-sync.processor';
import { PriceSyncScheduler } from '../price-sync.scheduler';
import { PricingSyncModule } from '../pricing-sync.module';
import {
  BINANCE_URL,
  CBU_URL_PREFIX,
  TONAPI_RATES_DOC,
  TONAPI_URL,
  binanceTickerDoc,
  cbuUsdDoc,
  fakePriceFetch,
} from './fx-doc-fixtures';
import { LIVE_PRICING_CONFIG } from './live-price-e2e-config';
import { createFixtures, deleteFixtures, type Fixtures } from './price-sync-e2e-fixtures';

// K1/K2 on the real ggpin_test Postgres: the k1_live_price_db_clock trigger, the live sync's SQL
// and a whole live FX run on documented source answers (fx-doc-fixtures.ts). No network: the
// fetch is a fake. Run through the e2e lock (the shared FxRate table's "latest" rows).
const MINUTE = 60_000;

describe('live price sync on the real database (K1/K2)', () => {
  const env = { ...buildE2eEnv(), ...LIVE_PRICING_CONFIG, FULFILLMENT_DRY_RUN: false };
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let fixtures: Fixtures;
  let answers: Record<string, unknown>;
  const ours: string[] = [];

  const dbNow = async () => {
    const [row] = await prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS "now"`;
    return row?.now ?? new Date(0);
  };
  const removeLiveRows = async () => {
    // Derived rows first (they name their parents by id only; no FK).
    await prisma.fxRate.deleteMany({
      where: {
        pair: 'TON_UZS',
        source: { startsWith: 'derived:' },
        quotes: { none: {} },
        createdAt: { gte: new Date(Date.now() - 2 * 3_600_000) },
      },
    });
    await prisma.fxRate.deleteMany({
      where: { source: { startsWith: 'live:' }, quotes: { none: {} } },
    });
    await prisma.costSnapshot.deleteMany({
      where: { source: { startsWith: 'live:' }, quotes: { none: {} } },
    });
  };

  beforeAll(async () => {
    prisma = createPrismaClient(env.DATABASE_URL);
    await removeLiveRows();
    fixtures = await createFixtures(prisma);
    // Minor 13: the CBU day is the DATABASE clock's Tashkent day (the live source asks for it), and
    // the fake answers only that exact URL, so a day mismatch fails loudly instead of passing.
    const day = tashkentDay(await dbNow());
    answers = {
      [TONAPI_URL]: TONAPI_RATES_DOC,
      [BINANCE_URL]: binanceTickerDoc(),
      [`${CBU_URL_PREFIX}${day}/`]: cbuUsdDoc(day.split('-').reverse().join('.')),
    };
    moduleRef = await Test.createTestingModule({
      imports: [
        WorkerConfigModule.forRoot(env),
        PrismaModule,
        RedisModule,
        NotifyQueueStub,
        PricingSyncModule,
      ],
    })
      .overrideProvider(PriceSyncProcessor)
      .useValue({})
      .overrideProvider(PriceSyncScheduler)
      .useValue({})
      .overrideProvider(PRICE_FETCH)
      .useValue((url: string, init: RequestInit) => fakePriceFetch(answers)(url, init))
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef.close();
    await removeLiveRows();
    await prisma.fxRate.deleteMany({ where: { id: { in: ours } } });
    await deleteFixtures(prisma, fixtures);
    await prisma.$disconnect();
  });

  it('(g) the database stamps a live row with its own clock, whatever the writer sends', async () => {
    const future = new Date(Date.now() + 3_600_000);
    const before = await dbNow();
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
    ours.push(fixture.id);
    const after = await dbNow();
    expect(live.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1);
    expect(live.createdAt.getTime()).toBeLessThanOrEqual(after.getTime() + 1);
    expect(fixture.createdAt).toEqual(future); // other rows are unchanged (fixtures, manual, simulator)
    const cost = await prisma.costSnapshot.create({
      data: {
        productId: fixtures.starsId,
        adapter: 'FRAGMENT',
        currency: 'TON',
        basisQuantity: 1,
        costMinor: 1n,
        source: 'live:fragment-usd:15000',
        createdAt: future,
      },
    });
    expect(cost.createdAt.getTime()).toBeLessThanOrEqual((await dbNow()).getTime() + 1);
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
    ours.push(mixed.id);
    expect(derived.createdAt.getTime()).toBeLessThan(future.getTime() - MINUTE);
    expect(mixed.createdAt).toEqual(future);
    await prisma.fxRate.deleteMany({
      where: { id: { in: [derived.id, mixed.id, fixture.id, ton.id, live.id] } },
    });
    await prisma.costSnapshot.delete({ where: { id: cost.id } });
  });

  it("a whole live run: NOREF without an anchor, then the owner's fx:set anchors it", async () => {
    await removeLiveRows();
    NOTIFY_FULFILLMENT_STUB.add.mockClear();
    const sync = moduleRef.get(FxSyncService);
    // Other suites may have left owner rows in the 24 h window: ours are the newest anchors.
    const at = new Date((await dbNow()).getTime() - MINUTE);
    const manual = async (pair: 'TON_USDT' | 'USDT_UZS', rate: string) => {
      const row = await prisma.fxRate.create({
        data: { pair, rate, source: MANUAL_FX_SOURCE, createdAt: at },
      });
      ours.push(row.id);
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
    ours.push(mDerived.id);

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
    const repo = moduleRef.get(LivePriceRepository);
    const now = await dbNow();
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
    answers[BINANCE_URL] = binanceTickerDoc('1.60');
    expect(await sync.run(new Date())).toEqual({ written: ['USDT_UZS'], skipped: ['TON_USDT'] });
    const queued = (NOTIFY_FULFILLMENT_STUB.add.mock.calls as unknown[][]).map((call) =>
      JSON.stringify(call[1]),
    );
    expect(queued.some((job) => /"refId":"TONUSDT_DIVERGENCE_\d+"/.test(job))).toBe(true);
    expect(queued.every((job) => job.includes('"alert":"priceSourceRefused"'))).toBe(true);
    answers[BINANCE_URL] = binanceTickerDoc();
  });

  it('K2: the Fragment cost is the USD price × the live TON_USDT, guarded by the previous snapshot', async () => {
    const raised: string[] = [];
    const alerts = {
      refused: (s: PriceAlertScope, c: PriceAlertCause) =>
        Promise.resolve(void raised.push(`${s}_${c}`)),
    };
    const source = new FragmentCostSource(
      {
        starMicroUsd: 15_000n,
        premiumMicroUsd: { 3: 12_000_000n, 6: 16_000_000n, 12: 29_000_000n },
      },
      moduleRef.get(LivePriceRepository),
      alerts,
      200,
    );
    const stars = {
      productId: fixtures.starsId,
      slug: 'telegram-stars',
      allowCustomQty: true,
      skus: [],
    };
    // 0.015 × 1.02 / 1.372 TON = 11 151.6034… µTON, rounded up to the nanoTON (CR2 margin).
    expect(await source.costs(stars)).toEqual([
      {
        skuId: null,
        basisQuantity: 1,
        currency: 'TON',
        costMinor: 11_151_604n,
        source: 'live:fragment-usd:15000',
      },
    ]);
    const previous = await prisma.costSnapshot.create({
      data: {
        productId: fixtures.starsId,
        adapter: 'FRAGMENT',
        currency: 'TON',
        basisQuantity: 1,
        costMinor: 9_000_000n,
        source: 'live:fragment-usd:15000',
      },
    });
    expect(await source.costs(stars)).toEqual([]);
    expect(raised).toEqual(['COST_JUMP']);
    await prisma.costSnapshot.delete({ where: { id: previous.id } });

    // SA L-a: the cost's TON_USDT is the parent of the newest trusted derived TON_UZS. A lone
    // manual TON_USDT without its derived row changes nothing.
    const liveUsdt = await prisma.fxRate.findFirstOrThrow({
      where: { pair: 'USDT_UZS', source: LIVE_FX_SOURCES.USDT_UZS },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const owner = await prisma.fxRate.create({
      data: { pair: 'TON_USDT', rate: '1.5', source: MANUAL_FX_SOURCE },
    });
    ours.push(owner.id);
    expect((await source.costs(stars))[0]?.costMinor).toBe(11_151_604n);
    // CR3 through decision 1c: fx:set TON_USDT writes the derived row (manual × live USDT_UZS).
    const ownerDerived = await prisma.fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: multiplyRates('1.5', liveUsdt.rate, 'up'),
        source: derivedFxSource(owner.id, liveUsdt.id),
      },
    });
    ours.push(ownerDerived.id);
    expect((await source.costs(stars))[0]?.costMinor).toBe(10_200_000n); // 15 300 / 1.5 µTON
    // A newer derived row with an untrusted parent is never read.
    const other = await prisma.fxRate.create({
      data: { pair: 'TON_USDT', rate: '9', source: 'e2e-fixture' },
    });
    const otherDerived = await prisma.fxRate.create({
      data: { pair: 'TON_UZS', rate: '99', source: derivedFxSource(other.id, liveUsdt.id) },
    });
    ours.push(otherDerived.id, other.id);
    expect((await source.costs(stars))[0]?.costMinor).toBe(10_200_000n);
  });
});
