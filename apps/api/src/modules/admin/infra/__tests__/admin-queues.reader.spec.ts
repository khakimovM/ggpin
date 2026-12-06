import { Logger } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { getQueueToken } from '@nestjs/bullmq';
import { QUEUE_NAMES, queuesOfProcess, type QueueName } from '@repo/shared';
import type { BankFeedHealth } from '../../../payments/bank-feed-health';
import { AdminDashboardAlerts } from '../../dashboard/admin-dashboard-alerts';
import type { AdminDashboardRepository } from '../../dashboard/admin-dashboard.repository';
import type { AdminReviewQueueRepository } from '../../orders/admin-review-queue.repository';
import type { AdminPaymentsReadRepository } from '../../payments/admin-payments-read.repository';
import { AdminQueuesReader } from '../admin-queues.reader';

// p9 -> main merge (CR #1): the api registers only queuesOfProcess('api') (P11-S6). The reader
// reads exactly those, never asks for a worker role's queue, and a missing provider is skipped,
// so neither /admin/infra/queues nor the dashboard's QUEUE_FAILED_JOBS breaks.

const fakeQueue = (failed: number) => ({
  getJobCounts: () => Promise.resolve({ waiting: 1, active: 0, delayed: 0, failed }),
  isPaused: () => Promise.resolve(false),
});

/** A ModuleRef that knows the given queues; `asked` records every token requested. */
function moduleRefOf(known: ReadonlyMap<QueueName, number>) {
  const asked: string[] = [];
  const tokens = new Map([...known].map(([name, failed]) => [getQueueToken(name), failed]));
  const ref = {
    get: (token: string) => {
      asked.push(token);
      const failed = tokens.get(token);
      if (failed === undefined) throw new Error(`Nest could not find ${token}`);
      return fakeQueue(failed);
    },
  } as unknown as ModuleRef;
  return { ref, asked };
}

const API = queuesOfProcess('api');

describe('AdminQueuesReader', () => {
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => error.mockRestore());

  it('counts exactly the registered queues and never asks for a worker role queue', async () => {
    const { ref, asked } = moduleRefOf(new Map(API.map((name) => [name, 0])));
    const rows = await new AdminQueuesReader(ref, API).counts();
    expect(rows.map((row) => row.name)).toEqual([...API]);
    expect(asked).toEqual(API.map((name) => getQueueToken(name)));
    const workerOnly = QUEUE_NAMES.filter((name) => !API.includes(name));
    expect(workerOnly.length).toBeGreaterThan(0);
    for (const name of workerOnly) expect(asked).not.toContain(getQueueToken(name));
  });

  it('a registered name without a provider is skipped (logged), the rest still answer', async () => {
    const [missing, ...rest] = API;
    const { ref } = moduleRefOf(new Map(rest.map((name) => [name, 2])));
    const rows = await new AdminQueuesReader(ref, API).counts();
    expect(rows.map((row) => row.name)).toEqual(rest);
    expect(rows.every((row) => row.failed === 2)).toBe(true);
    expect(error).toHaveBeenCalledWith(expect.stringContaining(String(missing)));
  });
});

describe('AdminDashboardAlerts over the api queues', () => {
  function alertsWith(failedPerQueue: number) {
    const { ref } = moduleRefOf(new Map(API.map((name) => [name, failedPerQueue])));
    const none = { count: 0, since: null };
    return new AdminDashboardAlerts(
      { openPaymentReviews: () => Promise.resolve(none) } as unknown as AdminDashboardRepository,
      {
        reconcileRuns: () => Promise.resolve({ rows: [], total: 0 }),
      } as unknown as AdminPaymentsReadRepository,
      new AdminQueuesReader(ref, API),
      { waitingSince: () => Promise.resolve(none) } as unknown as AdminReviewQueueRepository,
      { isAlive: () => Promise.resolve(true) } as unknown as BankFeedHealth,
    );
  }

  it('no failed job in any api queue: no QUEUE_FAILED_JOBS alert (no false "unreadable")', async () => {
    expect(await alertsWith(0).current()).toEqual([]);
  });

  it('failed jobs are summed over every api queue', async () => {
    const alerts = await alertsWith(1).current();
    expect(alerts).toEqual([
      { kind: 'QUEUE_FAILED_JOBS', severity: 'warning', count: API.length, since: null },
    ]);
  });
});
