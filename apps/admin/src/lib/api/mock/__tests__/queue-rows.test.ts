import { ADMIN_RETRYABLE_QUEUES, QUEUE_NAMES, queuesOfProcess } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { QUEUE_ROWS } from '../fixtures-ops';

// The mock answers /admin/infra/queues as the real API does after P11-S6: only the queues the api
// registers (queuesOfProcess('api')), never a worker role's queue.
describe('mock /admin/infra/queues rows', () => {
  it('are exactly the api queues, in their order', () => {
    expect(QUEUE_ROWS.map((row) => row.name)).toEqual([...queuesOfProcess('api')]);
    expect(QUEUE_ROWS.length).toBeLessThan(QUEUE_NAMES.length);
  });

  it('only notify and tg-outbox are retryable', () => {
    for (const row of QUEUE_ROWS) {
      expect(row.retryable).toBe((ADMIN_RETRYABLE_QUEUES as readonly string[]).includes(row.name));
    }
  });
});
