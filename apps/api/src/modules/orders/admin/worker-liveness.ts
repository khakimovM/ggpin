import { Injectable } from '@nestjs/common';
import { WORKER_HEARTBEAT_KEY } from '@repo/shared';
import { validationError } from '../../../common/admin/admin-input';
import { RedisService } from '../../../infra/redis/redis.service';

/** How long the heartbeat read may take before the worker's state counts as unknown. */
export const WORKER_LIVENESS_READ_TIMEOUT_MS = 3_000;

class ReadTimeout extends Error {}

/**
 * The restore quarantine runs only while the fulfillment worker is stopped (security audit M-2,
 * owner 2026-12-04): a running worker could still pay an order between the restore and the
 * quarantine, or pick one up in the middle of it. The worker writes `worker:heartbeat` with a 30 s
 * TTL and clears it on a clean stop (apps/worker heartbeat.service.ts).
 *
 * Fail-closed, no override: the key present -> WORKER_RUNNING; the key unreadable (Redis down, the
 * read timing out) -> WORKER_STATE_UNKNOWN. Both are refusals before anything is read or asked.
 */
@Injectable()
export class WorkerLiveness {
  constructor(private readonly redis: RedisService) {}

  async assertStopped(): Promise<void> {
    let present: boolean;
    try {
      present = (await this.readWithTimeout()) === 1;
    } catch {
      throw validationError('worker', 'WORKER_STATE_UNKNOWN');
    }
    if (present) throw validationError('worker', 'WORKER_RUNNING');
  }

  private readWithTimeout(): Promise<number> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ReadTimeout()), WORKER_LIVENESS_READ_TIMEOUT_MS);
    });
    return Promise.race([this.redis.client.exists(WORKER_HEARTBEAT_KEY), timeout]).finally(() =>
      clearTimeout(timer),
    );
  }
}
