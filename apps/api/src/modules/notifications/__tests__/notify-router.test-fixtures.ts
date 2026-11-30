import { Logger } from '@nestjs/common';
import { notifyJobId, type NotifyJob, type NotifySource } from '@repo/shared';
import type { NotifyConsumer, NotifyJobLike } from '../notify.consumer';
import type { NotifyApiKeysRepository } from '../notify-api-keys.repository';
import { NotifyRouter } from '../notify-router';
import type { WorkerJobVerdict, WorkerNotifyGuard } from '../notify-worker-guard';

// Shared by the NotifyRouter specs (P11-S6). Synthetic cuid2-shaped ids only.
export const ORDER = 'ordera1b2c3d4e5f6g7h8i9';
export const AUDIT = 'audita1b2c3d4e5f6g7h8i9';

export const reviewResolved: NotifyJob = {
  kind: 'OWNER_ALERT',
  alert: 'reviewResolved',
  refId: `${ORDER}_${AUDIT}`,
};
export const workerDown: NotifyJob = {
  kind: 'OWNER_ALERT',
  alert: 'workerDown',
  refId: '1700000000000',
};
export const accepted: NotifyJob = { kind: 'ORDER_ACCEPTED', refId: ORDER };
export const topup: NotifyJob = { kind: 'TOPUP_CREDITED', refId: 'paymenta1b2c3d4e5f6g7h8i9' };

export const jobOf = (data: NotifyJob, id = notifyJobId(data)): NotifyJobLike => ({ id, data });

export interface RouterSetup {
  readonly apiHolds?: readonly string[];
  /** The api's late-alert claims held so far: source:kind:hour -> the job id holding it. */
  readonly claims?: Map<string, string>;
  /** The consumer fails this many calls first (an infrastructure error), then queues. */
  readonly failFirst?: number;
  /** What the row checks answer; default `ok`. */
  readonly verdict?: WorkerJobVerdict;
}

export const ROUTER_NOW = new Date('2030-01-01T09:30:00.000Z');

export function setup({
  apiHolds = [],
  verdict = 'ok',
  claims = new Map(),
  failFirst = 0,
}: RouterSetup = {}) {
  const handled: { readonly job: NotifyJobLike; readonly source: NotifySource }[] = [];
  let calls = 0;
  const consumer = {
    handle: (job: NotifyJobLike, source: NotifySource) => {
      calls += 1;
      if (calls <= failFirst) {
        return Promise.reject(
          Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' }),
        );
      }
      handled.push({ job, source });
      return Promise.resolve('queued' as const);
    },
  };
  const lookups: string[] = [];
  const checked: NotifyJob[] = [];
  const guard = {
    check: (job: NotifyJob) => {
      checked.push(job);
      return Promise.resolve(verdict);
    },
  };
  const apiHasJob = (id: string): Promise<boolean> => {
    lookups.push(id);
    return Promise.resolve(apiHolds.includes(id));
  };
  const claimed: string[] = [];
  /**
   * The api's hourly sets of row-less job ids (round 6), by source:kind:hour, with the limit each
   * call asked for. Same rules as the Redis script (notify-api-keys.e2e-spec.ts proves those).
   */
  const caps = new Map<string, Set<string>>();
  const limits: number[] = [];
  const apiKeys = {
    claimStaleAlert: (source: string, kind: string, hour: number, jobId: string) => {
      const key = `${source}:${kind}:${String(hour)}`;
      claimed.push(key);
      const holder = claims.get(key);
      if (holder === undefined) claims.set(key, jobId);
      return Promise.resolve(holder === undefined || holder === jobId);
    },
    admitRowlessAlert: (
      source: string,
      kind: string,
      hour: number,
      jobId: string,
      limit: number,
    ) => {
      const key = `${source}:${kind}:${String(hour)}`;
      limits.push(limit);
      const ids = caps.get(key) ?? new Set<string>();
      caps.set(key, ids);
      if (ids.has(jobId)) return Promise.resolve(true);
      if (ids.size >= limit) return Promise.resolve(false);
      ids.add(jobId);
      return Promise.resolve(true);
    },
  };
  const router = new NotifyRouter(
    consumer as unknown as NotifyConsumer,
    guard as unknown as WorkerNotifyGuard,
    apiKeys as unknown as NotifyApiKeysRepository,
    { now: () => ROUTER_NOW },
  );
  const run = (job: NotifyJobLike, source: NotifySource) => router.handle(job, source, apiHasJob);
  return { handled, lookups, checked, claimed, caps, limits, run };
}

/** Captures Logger.error lines (and silences Logger.log) until jest.restoreAllMocks(). */
export function captureErrors(): string[] {
  const lines: string[] = [];
  jest.spyOn(Logger.prototype, 'error').mockImplementation((message: unknown) => {
    lines.push(String(message));
  });
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  return lines;
}
