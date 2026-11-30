import { WORKER_NOTICE_MAX_AGE_MS } from '@repo/shared';
import { DelayedError, type Job } from 'bullmq';
import { isInfraError } from './notify-infra-error';

// P11-S6 CR #1 (rounds 4 and 5): a job of a worker role's notify queue reads the database before it
// is rendered (WorkerNotifyGuard, then the renderers). With BullMQ's attempts (5, exponential from
// 2 s) a database outage of about 30 s used every attempt and the alert was lost for good, the
// last-resort `messageStuck` / `effectsFailed` among them. Such a failure is now waited out: the job
// goes back to delayed (moveToDelayed + DelayedError, which spends no attempt) for 15-30 s, again
// and again, for up to 48 h (WORKER_NOTICE_MAX_AGE_MS); after that the ordinary attempts apply.
//
// Round 5 (CR #1 major, SA L-1): only an infrastructure error is waited out (isInfraError, a positive
// allowlist); a deterministic one (a render bug, a ZodError, a TypeError) fails the ordinary way.
// The 48 h are counted from when the API first saw the job fail on infrastructure (an api-owned
// Redis mark, NotifyApiKeysRepository), never from the producer's `job.timestamp`: a role that
// stamps its jobs in the future (or NaN) cannot buy itself endless retries.

/** How a worker-queue job waits out a database or infrastructure failure; e2e shortens it. */
export interface NotifyDeferTiming {
  /** The shortest wait. */
  readonly minMs: number;
  /** A random share of this is added (the jobs of one outage do not all come back at once). */
  readonly spreadMs: number;
  /** A job first seen failing longer ago than this (api clock) is not waited out any more. */
  readonly maxAgeMs: number;
}

export const NOTIFY_DEFER_TIMING = Symbol('NOTIFY_DEFER_TIMING');

export const NOTIFY_DEFER_DEFAULTS: NotifyDeferTiming = Object.freeze({
  minMs: 15_000,
  spreadMs: 15_000,
  maxAgeMs: WORKER_NOTICE_MAX_AGE_MS,
});

/** What a deferral needs of the running BullMQ job. */
export type DeferrableJob = Pick<Job, 'id' | 'moveToDelayed'>;

/** When the api first saw this job fail on infrastructure (epoch ms), or null when unknown. */
export type FirstDeferredAt = (jobId: string, nowMs: number) => Promise<number | null>;

export interface DeferContext {
  readonly timing: NotifyDeferTiming;
  readonly firstDeferredAt: FirstDeferredAt;
  /** Called with the wait (ms) of each deferral, for the log. */
  readonly onDefer: (waitMs: number) => void;
  readonly random?: () => number;
}

/**
 * Runs `run`; an infrastructure failure of a job the api first saw failing at most
 * `timing.maxAgeMs` ago moves the job back to delayed for `minMs` + a random share of `spreadMs`
 * (no attempt spent) and ends this run with DelayedError. Any other error, a job without an id or
 * lock token, an unreadable or too old first-seen mark, or a failing mark store: the error stands.
 * Times are this process's Date.now() (moveToDelayed takes an epoch ms of this host).
 */
export async function runDeferringInfraErrors<T>(
  job: DeferrableJob,
  token: string | undefined,
  run: () => Promise<T>,
  context: DeferContext,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isInfraError(error) || token === undefined || job.id === undefined) throw error;
    const now = Date.now();
    const firstAt = await context.firstDeferredAt(job.id, now).catch(() => null);
    if (firstAt === null || now - firstAt > context.timing.maxAgeMs) throw error;
    const random = context.random ?? Math.random;
    const waitMs = context.timing.minMs + Math.floor(random() * context.timing.spreadMs);
    await job.moveToDelayed(now + waitMs, token);
    context.onDefer(waitMs);
    throw new DelayedError();
  }
}
