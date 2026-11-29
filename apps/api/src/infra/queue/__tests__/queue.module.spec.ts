import {
  InjectQueue,
  getQueueOptionsToken,
  getQueueToken,
  type RegisterQueueOptions,
} from '@nestjs/bullmq';
import { Injectable, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { QUEUE_JOB_DEFAULTS, QUEUE_NAMES, QUEUES, type QueueName } from '@repo/shared';
import type { Queue } from 'bullmq';
import { withFakeInfra } from '../../../__tests__/fake-infra';
import { AppConfigModule } from '../../../config/config.module';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import { FulfillOrderEnqueuer } from '../fulfill-order-enqueuer';
import { QueueModule } from '../queue.module';
import { REGISTERED_QUEUES } from '../registered-queues';

// P11-S6: written out, not read from QUEUES_BY_PROCESS, so a change of the map changes this too.
const API_QUEUES: readonly QueueName[] = [
  'fulfill-order',
  'validate-recipient',
  'notify',
  'tg-outbox',
  'notify-fulfillment',
  'notify-bankfeed',
];

const env = buildTestEnv({ REDIS_URL: 'redis://example.test:6380' });

/** Every queue name whose registration options exist in the graph. */
function registeredQueues(moduleRef: TestingModule): string[] {
  return QUEUE_NAMES.filter((name) => {
    try {
      moduleRef.get(getQueueOptionsToken(name), { strict: false });
      return true;
    } catch {
      return false;
    }
  }).sort();
}

describe('QueueModule (api, producer)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await withFakeInfra(
      Test.createTestingModule({
        imports: [AppConfigModule.forRoot(env), QueueModule.forRole('api')],
      }),
    ).compile();
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('registers exactly the api queues (never a worker role queue)', () => {
    expect(registeredQueues(moduleRef)).toEqual([...API_QUEUES].sort());
    const reported = moduleRef.get<readonly QueueName[]>(REGISTERED_QUEUES, { strict: false });
    expect([...reported].sort()).toEqual([...API_QUEUES].sort());
  });

  it.each(API_QUEUES)('registers queue %s with its retry/retention defaults', (name) => {
    expect(moduleRef.get(getQueueToken(name), { strict: false })).toBeDefined();
    const options = moduleRef.get<RegisterQueueOptions>(getQueueOptionsToken(name), {
      strict: false,
    });
    expect(options.defaultJobOptions).toEqual(QUEUE_JOB_DEFAULTS[name]);
  });

  it('provides the single fulfill-order enqueue path', () => {
    expect(moduleRef.get(FulfillOrderEnqueuer, { strict: false })).toBeInstanceOf(
      FulfillOrderEnqueuer,
    );
  });

  it('connects from REDIS_URL and fails fast instead of buffering while Redis is down', () => {
    const options = moduleRef.get<RegisterQueueOptions>(
      getQueueOptionsToken(QUEUES.FULFILL_ORDER),
      { strict: false },
    );
    expect(options.connection).toEqual({
      url: 'redis://example.test:6380',
      enableOfflineQueue: false,
    });
  });
});

@Injectable()
class ForeignProducer {
  constructor(@InjectQueue(QUEUES.BANK_MESSAGE) readonly queue: Queue) {}
}

@Module({ providers: [ForeignProducer] })
class ForeignModule {}

describe('an @InjectQueue of a queue the api does not register', () => {
  it('stops the Nest boot (fail-closed), naming the missing queue', async () => {
    const compile = withFakeInfra(
      Test.createTestingModule({
        imports: [AppConfigModule.forRoot(env), QueueModule.forRole('api'), ForeignModule],
      }),
    ).compile();
    await expect(compile).rejects.toThrow(/BullQueue_bank-message/);
  });
});
