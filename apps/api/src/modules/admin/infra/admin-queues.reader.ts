import { Inject, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { getQueueToken } from '@nestjs/bullmq';
import {
  ADMIN_RETRYABLE_QUEUES,
  type AdminInfraQueuesResponse,
  type QueueName,
} from '@repo/shared';
import type { Queue } from 'bullmq';
import { REGISTERED_QUEUES } from '../../../infra/queue/registered-queues';
import { withinMs } from '../../payments/within-ms';

/** One Redis round trip per queue must not hold an admin page (or the dashboard) open. */
const QUEUE_READ_TIMEOUT_MS = 1_000;

const isRetryable = (name: string): boolean =>
  (ADMIN_RETRYABLE_QUEUES as readonly string[]).includes(name);

/**
 * Job counts of the BullMQ queues THIS process registered (QueueModule.forRole('api'):
 * queuesOfProcess('api'), P11-S6). A worker role's queue is never opened here: opening one writes
 * its meta key, which the api's Redis ACL refuses. Counts and the pause flag only: no job payload
 * (a notify or fulfill job carries user data) ever leaves here.
 */
@Injectable()
export class AdminQueuesReader {
  private readonly logger = new Logger(AdminQueuesReader.name);

  constructor(
    private readonly moduleRef: ModuleRef,
    @Inject(REGISTERED_QUEUES) private readonly names: readonly QueueName[],
  ) {}

  async counts(): Promise<AdminInfraQueuesResponse> {
    const queues = this.names.flatMap((name) => {
      const queue = this.queueOf(name);
      return queue === null ? [] : [{ name, queue }];
    });
    return Promise.all(
      queues.map(async ({ name, queue }) => {
        const [counts, paused] = await withinMs(
          Promise.all([
            queue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
            queue.isPaused(),
          ]),
          QUEUE_READ_TIMEOUT_MS,
          `queue ${name}`,
        );
        return {
          name,
          waiting: counts['waiting'] ?? 0,
          active: counts['active'] ?? 0,
          delayed: counts['delayed'] ?? 0,
          failed: counts['failed'] ?? 0,
          paused,
          retryable: isRetryable(name),
        };
      }),
    );
  }

  /** The registered queue, or null (logged) when no provider exists: the page still answers. */
  private queueOf(name: QueueName): Queue | null {
    try {
      return this.moduleRef.get<Queue>(getQueueToken(name), { strict: false });
    } catch {
      this.logger.error(`admin queues: no provider for registered queue ${name}`);
      return null;
    }
  }
}
