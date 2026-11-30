import { Module, type DynamicModule } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import {
  QUEUE_JOB_DEFAULTS,
  queueStreamOptions,
  queuesOfProcess,
  type QueueName,
} from '@repo/shared';
import type { QueueOptions } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../config/config.module';
import { FulfillOrderEnqueuer } from './fulfill-order-enqueuer';
import { BullWorkersShutdown } from './bull-workers-shutdown';
import { QueueErrorLogger } from './queue-error-logger';
import { REGISTERED_QUEUES } from './registered-queues';

// Producer-only connection. enableOfflineQueue=false makes `queue.add` fail fast while Redis
// is disconnected instead of buffering in memory, so the caller (e.g. order creation in
// phase 5) sees the failure and the reconciler can re-enqueue. BullMQ owns these connections
// and closes them with each queue on shutdown; the URL is passed through, never logged.
export function apiBullOptions(config: AppConfig): QueueOptions {
  return { connection: { url: config.REDIS_URL, enableOfflineQueue: false } };
}

/**
 * This module only produces jobs; it registers no processors. It registers ONLY the api's queues
 * (P11-S6, QUEUES_BY_PROCESS.api in @repo/shared): opening a BullMQ Queue writes
 * `bull:<name>:meta`, which the api's Redis ACL refuses for a worker role's queue (NOPERM), and an
 * `@InjectQueue` of a queue that is not registered has no provider, so the boot fails
 * (fail-closed). Inject a queue with `@InjectQueue(QUEUES.FULFILL_ORDER)`, but enqueue
 * fulfill-order only through FulfillOrderEnqueuer. The consumers (tg-outbox, the three notify
 * queues) live in NotificationsModule with their own Worker connections (offline queue enabled).
 * Global: producers in any module inject their queue.
 */
@Module({})
export class QueueModule {
  static forRole(process: 'api'): DynamicModule {
    const names: readonly QueueName[] = queuesOfProcess(process);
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
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig) => apiBullOptions(config),
        }),
        queues,
        DiscoveryModule,
      ],
      providers: [
        { provide: REGISTERED_QUEUES, useValue: names },
        BullWorkersShutdown,
        QueueErrorLogger,
        FulfillOrderEnqueuer,
      ],
      exports: [queues, REGISTERED_QUEUES, FulfillOrderEnqueuer],
    };
  }
}
