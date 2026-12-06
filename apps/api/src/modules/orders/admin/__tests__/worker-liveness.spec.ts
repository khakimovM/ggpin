import { WORKER_HEARTBEAT_KEY } from '@repo/shared';
import type { RedisService } from '../../../../infra/redis/redis.service';
import { WORKER_LIVENESS_READ_TIMEOUT_MS, WorkerLiveness } from '../worker-liveness';

// Security audit M-2 (owner 2026-12-04): the restore quarantine refuses beside a running worker, and
// fails closed (no override) when the worker's heartbeat cannot be read.

const liveness = (exists: () => Promise<number>) =>
  new WorkerLiveness({ client: { exists } } as unknown as RedisService);

describe('WorkerLiveness', () => {
  it('no heartbeat: the worker is stopped', async () => {
    const exists = jest.fn(() => Promise.resolve(0));
    await expect(liveness(exists).assertStopped()).resolves.toBeUndefined();
    expect(exists).toHaveBeenCalledWith(WORKER_HEARTBEAT_KEY);
  });

  it('a heartbeat: WORKER_RUNNING', async () => {
    await expect(liveness(() => Promise.resolve(1)).assertStopped()).rejects.toMatchObject({
      details: { field: 'worker', reason: 'WORKER_RUNNING' },
    });
  });

  it('Redis down: WORKER_STATE_UNKNOWN (fail-closed)', async () => {
    await expect(
      liveness(() => Promise.reject(new Error('ECONNREFUSED'))).assertStopped(),
    ).rejects.toMatchObject({ details: { field: 'worker', reason: 'WORKER_STATE_UNKNOWN' } });
  });

  it('a read that hangs: WORKER_STATE_UNKNOWN after the timeout', async () => {
    jest.useFakeTimers();
    try {
      const pending = liveness(() => new Promise<number>(() => undefined)).assertStopped();
      const settled = expect(pending).rejects.toMatchObject({
        details: { reason: 'WORKER_STATE_UNKNOWN' },
      });
      await jest.advanceTimersByTimeAsync(WORKER_LIVENESS_READ_TIMEOUT_MS);
      await settled;
    } finally {
      jest.useRealTimers();
    }
  });
});
