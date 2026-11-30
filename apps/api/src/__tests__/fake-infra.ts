import { EventEmitter } from 'node:events';
import { getQueueToken } from '@nestjs/bullmq';
import type { TestingModuleBuilder } from '@nestjs/testing';
import { queuesOfProcess } from '@repo/shared';
import { RedisService } from '../infra/redis/redis.service';

// BullMQ Queues connect as soon as they are constructed (lazyConnect does not stop them), so
// unit tests replace each queue instance and the Redis client. The queue *options* providers
// stay real, which is what the wiring tests assert on.
export function withFakeInfra(builder: TestingModuleBuilder): TestingModuleBuilder {
  let result = builder.overrideProvider(RedisService).useValue({ client: {} });
  // Only the api's queues: a fake never stands in for one the api does not register (P11-S6).
  for (const name of queuesOfProcess('api')) {
    result = result.overrideProvider(getQueueToken(name)).useValue(new EventEmitter());
  }
  return result;
}
