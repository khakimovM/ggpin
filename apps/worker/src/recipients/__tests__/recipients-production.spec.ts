import { Test } from '@nestjs/testing';
import { NotifyQueueStub } from '../../adapters/__tests__/notify-queue-stub';
import { AdaptersModule } from '../../adapters/adapters.module';
import { FragmentAdapter } from '../../adapters/fragment/fragment.adapter';
import { buildTestEnv } from '../../config/__tests__/test-env';
import { WorkerConfigModule, type WorkerConfig } from '../../config/config.module';
import { FULFILL_ADAPTERS, type AdapterRegistry } from '../../fulfillment/fulfill-tokens';
import { PrismaModule } from '../../infra/prisma/prisma.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { RedisModule } from '../../infra/redis/redis.module';
import { RecipientLookupService } from '../recipient-lookup.service';
import { RecipientProductRepository } from '../recipient-product.repository';
import { TG_USERNAME_FORM } from './recipient-test-doubles';

// The production shape of validate-recipient (audit I-3): with NODE_ENV=production (even in a
// dry run) the shared AdaptersModule holds NO adapter; a live worker holds the real Fragment
// adapter, DOWN until its parse layer is verified (S8). Either way a check is UNAVAILABLE
// (NO_ADAPTER) — never a simulator's answer — even when the product has a route. Real module wiring; only the database is faked (Redis connects lazily
// and is sent no command: the S7 FragmentHealth is only constructed).

const PRODUCT_ID = 'cmprod0000000000000000001';

async function lookupIn(config: WorkerConfig) {
  const product = {
    id: PRODUCT_ID,
    slug: 'stars',
    isActive: true,
    allowCustomQty: true,
    inputSchema: TG_USERNAME_FORM,
    skus: [],
  };
  const prisma = {
    client: {
      productRoute: { findMany: () => Promise.resolve([{ adapter: 'FRAGMENT' }]) },
    },
  };
  const moduleRef = await Test.createTestingModule({
    imports: [
      WorkerConfigModule.forRoot(config),
      PrismaModule,
      RedisModule,
      NotifyQueueStub,
      AdaptersModule,
    ],
    providers: [
      RecipientLookupService,
      {
        provide: RecipientProductRepository,
        useValue: { find: () => Promise.resolve(product), pricedBy: () => Promise.resolve(null) },
      },
    ],
  })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .compile();
  moduleRef.useLogger(false);
  return {
    registry: moduleRef.get<AdapterRegistry>(FULFILL_ADAPTERS),
    lookup: moduleRef.get(RecipientLookupService),
    close: () => moduleRef.close(),
  };
}

describe('validate-recipient where real money could be meant', () => {
  it.each([
    ['NODE_ENV=production (dry run)', { ...buildTestEnv(), NODE_ENV: 'production' as const }, []],
    // S8: a live worker holds the REAL Fragment adapter, DOWN until its parse layer is verified
    // from the owner's fixtures, so the check is still UNAVAILABLE and nothing is asked.
    [
      'FULFILLMENT_DRY_RUN=false on mainnet',
      { ...buildTestEnv(), FULFILLMENT_DRY_RUN: false, TON_NETWORK: 'mainnet' as const },
      ['FRAGMENT'],
    ],
    // S8 round 2 (CR #2 / SA L-5): never the real Fragment adapter next to a testnet wallet.
    [
      'FULFILLMENT_DRY_RUN=false on testnet',
      { ...buildTestEnv(), FULFILLMENT_DRY_RUN: false, TON_NETWORK: 'testnet' as const },
      [],
    ],
  ])('%s: no usable adapter, the check is UNAVAILABLE (NO_ADAPTER)', async (_, config, keys) => {
    const { registry, lookup, close } = await lookupIn(config);
    try {
      expect([...registry.keys()]).toEqual(keys);
      for (const adapter of registry.values()) expect(adapter).toBeInstanceOf(FragmentAdapter);
      const request = { productId: PRODUCT_ID, input: { username: 'aziz_k' } };
      await expect(lookup.check(request, 1_000, 50)).resolves.toEqual({
        kind: 'RESULT',
        result: { status: 'UNAVAILABLE' },
        reason: 'NO_ADAPTER',
        adapter: null,
      });
    } finally {
      await close();
    }
  });

  it('a non-production dry run has the simulators (the contrast)', async () => {
    const { registry, close } = await lookupIn(buildTestEnv());
    try {
      expect([...registry.keys()].sort()).toEqual(['FRAGMENT', 'RESELLER_STARS', 'SIM_GAMES']);
    } finally {
      await close();
    }
  });
});
