import { Test, type TestingModule } from '@nestjs/testing';
import { createPrismaClient, type PrismaClient } from '@repo/db';
import { NotifyQueueStub } from '../../adapters/__tests__/notify-queue-stub';
import { WorkerConfigModule } from '../../config/config.module';
import { buildE2eEnv } from '../../config/__tests__/e2e-env';
import { PrismaModule } from '../../infra/prisma/prisma.module';
import { RedisModule } from '../../infra/redis/redis.module';
import { PRICE_FETCH } from '../fx-sources/json-get';
import { tashkentDay } from '../fx-sources/public-rate-clients';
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

/** What a live price e2e file reads from the harness once its beforeAll has run. */
export interface LivePriceE2e {
  readonly prisma: () => PrismaClient;
  readonly moduleRef: () => TestingModule;
  readonly fixtures: () => Fixtures;
  /** The fake source answers by URL; a test may change one (and should put it back). */
  readonly answers: () => Record<string, unknown>;
  /** Ids of the extra rows a test wrote; removed in afterAll. */
  readonly ours: string[];
  /** The database clock (D-35 (g)). */
  readonly dbNow: () => Promise<Date>;
  readonly removeLiveRows: () => Promise<void>;
}

/**
 * K1/K2 on the real ggpin_test Postgres: the pricing-sync module with the dry run off, the live
 * settings, and a fake fetch that answers only the documented source URLs (fx-doc-fixtures.ts).
 * No network. Registers its own beforeAll/afterAll.
 */
export function useLivePriceE2e(): LivePriceE2e {
  const env = { ...buildE2eEnv(), ...LIVE_PRICING_CONFIG, FULFILLMENT_DRY_RUN: false };
  let prisma: PrismaClient | undefined;
  let moduleRef: TestingModule | undefined;
  let fixtures: Fixtures | undefined;
  let answers: Record<string, unknown> = {};
  const ours: string[] = [];
  const db = (): PrismaClient => {
    if (prisma === undefined) throw new Error('the live price e2e harness is not set up');
    return prisma;
  };

  const dbNow = async (): Promise<Date> => {
    const [row] = await db().$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS "now"`;
    return row?.now ?? new Date(0);
  };
  const removeLiveRows = async (): Promise<void> => {
    // Derived rows first (they name their parents by id only; no FK).
    await db().fxRate.deleteMany({
      where: {
        pair: 'TON_UZS',
        source: { startsWith: 'derived:' },
        quotes: { none: {} },
        createdAt: { gte: new Date(Date.now() - 2 * 3_600_000) },
      },
    });
    await db().fxRate.deleteMany({
      where: { source: { startsWith: 'live:' }, quotes: { none: {} } },
    });
    await db().costSnapshot.deleteMany({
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
    await moduleRef?.close();
    if (prisma === undefined) return;
    await removeLiveRows();
    await prisma.fxRate.deleteMany({ where: { id: { in: ours } } });
    if (fixtures !== undefined) await deleteFixtures(prisma, fixtures);
    await prisma.$disconnect();
  });

  return {
    prisma: db,
    moduleRef: () => {
      if (moduleRef === undefined) throw new Error('the live price e2e harness is not set up');
      return moduleRef;
    },
    fixtures: () => {
      if (fixtures === undefined) throw new Error('the live price e2e harness is not set up');
      return fixtures;
    },
    answers: () => answers,
    ours,
    dbNow,
    removeLiveRows,
  };
}
