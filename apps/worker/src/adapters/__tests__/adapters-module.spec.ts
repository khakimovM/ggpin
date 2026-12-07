import { Inject, Injectable, Module, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildTestEnv } from '../../config/__tests__/test-env';
import { WorkerConfigModule, type WorkerConfig } from '../../config/config.module';
import { PrismaModule } from '../../infra/prisma/prisma.module';
import { RedisModule } from '../../infra/redis/redis.module';
import { AdaptersModule } from '../adapters.module';
import * as live from '../fragment/fragment-live';
import { FragmentRateLimiter } from '../fragment/fragment-rate-limit';
import { FRAGMENT_SESSION_KEY } from '../fragment/fragment-session.store';
import { NotifyQueueStub } from './notify-queue-stub';

// The AdaptersModule wiring of S8 round 2: the session key is provided for the store alone and
// no importing module can inject it (CR #9); the Fragment request budget is ONE limiter per
// process, the same instance for the real adapter and every importing module (CR #8 / #12).
// Real Nest wiring; Prisma and Redis are constructed only (no query, no command).

@Injectable()
class LimiterUser {
  constructor(readonly limiter: FragmentRateLimiter) {}
}

@Module({ imports: [AdaptersModule], providers: [LimiterUser], exports: [LimiterUser] })
class FirstConsumer {}

@Injectable()
class OtherLimiterUser {
  constructor(readonly limiter: FragmentRateLimiter) {}
}

@Module({ imports: [AdaptersModule], providers: [OtherLimiterUser], exports: [OtherLimiterUser] })
class SecondConsumer {}

@Injectable()
class KeyThief {
  constructor(@Inject(FRAGMENT_SESSION_KEY) readonly key: unknown) {}
}

@Module({ imports: [AdaptersModule], providers: [KeyThief] })
class ThiefModule {}

const MAINNET_LIVE: WorkerConfig = {
  ...buildTestEnv(),
  // A live mainnet worker builds the real adapter (adapter-registry.ts); nothing is asked here.
  FULFILLMENT_DRY_RUN: false,
  TON_NETWORK: 'mainnet',
};

function graph(config: WorkerConfig, extra: readonly Type[]) {
  return Test.createTestingModule({
    imports: [
      WorkerConfigModule.forRoot(config),
      PrismaModule,
      RedisModule,
      NotifyQueueStub,
      ...extra,
    ],
  }).compile();
}

afterEach(() => jest.restoreAllMocks());

describe('AdaptersModule (S8 round 2)', () => {
  it('CR #9: a module that imports it cannot inject the Fragment session key', async () => {
    await expect(graph(buildTestEnv(), [ThiefModule])).rejects.toThrow(
      /FRAGMENT_SESSION_KEY|KeyThief/,
    );
  });

  it('CR #8: every importing module gets the same FragmentRateLimiter', async () => {
    const moduleRef = await graph(buildTestEnv(), [FirstConsumer, SecondConsumer]);
    try {
      const first = moduleRef.get(LimiterUser, { strict: false }).limiter;
      const second = moduleRef.get(OtherLimiterUser, { strict: false }).limiter;
      expect(first).toBeInstanceOf(FragmentRateLimiter);
      expect(second).toBe(first);
    } finally {
      await moduleRef.close();
    }
  });

  it('CR #8 / #12: the real adapter of a live mainnet worker spends that same budget', async () => {
    const build = jest.spyOn(live, 'buildLiveFragmentAdapter');
    const moduleRef = await graph(MAINNET_LIVE, [FirstConsumer]);
    try {
      expect(build).toHaveBeenCalledTimes(1);
      const deps = build.mock.calls[0]?.[1];
      expect(deps?.limiter).toBe(moduleRef.get(LimiterUser, { strict: false }).limiter);
    } finally {
      await moduleRef.close();
    }
  });
});
