import { Module, type DynamicModule } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import {
  QUEUE_JOB_DEFAULTS,
  queueStreamOptions,
  queuesOfWorkerRole,
  type QueueName,
  type WorkerRole,
} from '@repo/shared';
import type { QueueOptions } from 'bullmq';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/config.module';
import { BullWorkersShutdown } from './bull-workers-shutdown';
import { QueueErrorLogger } from './queue-error-logger';
import { REGISTERED_QUEUES } from './registered-queues';

// BullMQ Workers use blocking commands and refuse a connection whose maxRetriesPerRequest is
// not null. BullMQ owns these connections (opened from the URL, closed with each queue on
// shutdown); the URL is passed through, never logged.
export function workerBullOptions(config: WorkerConfig): QueueOptions {
  return { connection: { url: config.REDIS_URL, maxRetriesPerRequest: null } };
}

/**
 * Registers ONLY the queues of the role (P11-S6, QUEUES_BY_PROCESS in @repo/shared): opening a
 * BullMQ Queue writes `bull:<name>:meta`, which the role's Redis ACL refuses for another role's
 * queue (NOPERM). An `@InjectQueue` of a queue that is not registered here has no provider, so the
 * Nest boot fails (fail-closed) instead of the first `add` failing in production. `all` (dev and
 * tests) is the union of both worker roles. Global: producers in any module inject their queue.
 */
@Module({})
export class QueueModule {
  static forRole(role: WorkerRole): DynamicModule {
    const names: readonly QueueName[] = queuesOfWorkerRole(role);
    const queues = BullModule.registerQueue(
      ...names.map((name) => ({
        name,
        defaultJobOptions: QUEUE_JOB_DEFAULTS[name],
        // Same events-stream bound in api and worker: each Queue writes it to the queue's meta.
        ...queueStreamOptions(name),
      })),
    );
    return {
      module: QueueModule,
      global: true,
      imports: [
        BullModule.forRootAsync({
          inject: [WORKER_CONFIG],
          useFactory: (config: WorkerConfig) => workerBullOptions(config),
        }),
        queues,
        DiscoveryModule,
      ],
      providers: [
        { provide: REGISTERED_QUEUES, useValue: names },
        BullWorkersShutdown,
        QueueErrorLogger,
      ],
      exports: [queues, REGISTERED_QUEUES],
    };
  }
}
