import { InjectQueue, getQueueOptionsToken, getQueueToken } from '@nestjs/bullmq';
import { Injectable, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { QUEUES, QUEUE_NAMES, type QueueName, type WorkerRole } from '@repo/shared';
import type { Queue } from 'bullmq';
import { buildTestEnv } from '../config/__tests__/test-env';
import { WorkerConfigModule } from '../config/config.module';
import { QueueModule } from '../infra/queue/queue.module';
import { REGISTERED_QUEUES } from '../infra/queue/registered-queues';
import { WorkerModule } from '../worker.module';
import { withFakeInfra } from './fake-infra';

// P11-S6: each role opens ONLY its own queues (a BullMQ Queue writes `bull:<q>:meta` on open, and
// the role's Redis ACL refuses another role's keys). The expected sets are written out here, not
// read from QUEUES_BY_PROCESS, so a change of the map has to change this table too.
const FULFILLMENT: readonly string[] = [
  'fulfill-order',
  'validate-recipient',
  'price-sync',
  'fragment-keepalive',
  'reconcile',
  'notify-fulfillment',
];
const BANKFEED: readonly string[] = [
  'bank-message',
  'card-limit',
  'topup-expire',
  'payment-reconcile',
  'notify-bankfeed',
];
const EXPECTED: Record<WorkerRole, readonly string[]> = {
  fulfillment: FULFILLMENT,
  bankfeed: BANKFEED,
  all: [...FULFILLMENT, ...BANKFEED],
};

/** Every queue name whose registration options exist in the graph (the real, unfaked providers). */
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

describe.each<WorkerRole>(['fulfillment', 'bankfeed', 'all'])('WORKER_ROLE=%s queues', (role) => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await withFakeInfra(
      Test.createTestingModule({
        imports: [WorkerModule.register(buildTestEnv({ WORKER_ROLE: role }))],
      }),
      undefined,
      undefined,
      role,
    ).compile();
    moduleRef.useLogger(false);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('registers exactly the queues of the role table', () => {
    expect(registeredQueues(moduleRef)).toEqual([...EXPECTED[role]].sort());
    const reported = moduleRef.get<readonly QueueName[]>(REGISTERED_QUEUES, { strict: false });
    expect([...reported].sort()).toEqual([...EXPECTED[role]].sort());
  });

  it('never opens the api-only queues (the api notify queue, tg-outbox)', () => {
    for (const name of [QUEUES.NOTIFY, QUEUES.TG_OUTBOX]) {
      expect(() => {
        moduleRef.get(getQueueToken(name), { strict: false });
      }).toThrow();
    }
  });
});

@Injectable()
class ForeignProducer {
  constructor(@InjectQueue(QUEUES.FULFILL_ORDER) readonly queue: Queue) {}
}

@Module({ providers: [ForeignProducer] })
class ForeignModule {}

describe('an @InjectQueue of a queue the role does not register', () => {
  it('stops the Nest boot (fail-closed), naming the missing queue', async () => {
    const env = buildTestEnv({ WORKER_ROLE: 'bankfeed' });
    const compile = withFakeInfra(
      Test.createTestingModule({
        imports: [WorkerConfigModule.forRoot(env), QueueModule.forRole('bankfeed'), ForeignModule],
      }),
      undefined,
      undefined,
      'bankfeed',
    ).compile();
    await expect(compile).rejects.toThrow(/BullQueue_fulfill-order/);
  });

  it('boots when the role registers it (the same module under fulfillment)', async () => {
    const env = buildTestEnv({ WORKER_ROLE: 'fulfillment' });
    const moduleRef = await withFakeInfra(
      Test.createTestingModule({
        imports: [
          WorkerConfigModule.forRoot(env),
          QueueModule.forRole('fulfillment'),
          ForeignModule,
        ],
      }),
      undefined,
      undefined,
      'fulfillment',
    ).compile();
    expect(moduleRef.get(ForeignProducer).queue).toBeDefined();
    await moduleRef.close();
  });
});
