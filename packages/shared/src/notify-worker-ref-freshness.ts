import { periodFreshness, periodIndex } from './episode-periods';
import { WORKER_ROW_CLOCK_SKEW_MS } from './notify-worker-audit';
import type { WorkerRefMatch } from './notify-worker-refs';

/** listenerDown: an outage start older than this is stale (still sent once an hour, late-critical). */
export const WORKER_REF_INSTANT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How the clock parts of a matched ref stand at `nowMs` (the api's clock when the job runs, so the
 * producer cannot pick it):
 * - its period (SA M-1r (b), round 4; SA L-3 and item 7, round 5): the current one, the one before or
 *   the one after is `current`; an older one `stale`; two or more ahead `bad`. A Tashkent day
 *   (reconcile*) is compared with today in Tashkent, so the same ± 1 day applies; a grouped
 *   `held` hour (K6) is current from 25 hours back to 1 hour ahead (HELD_HOUR_WINDOW);
 * - its past instant (listenerDown's outage start): ahead of now beyond the clock skew is `bad`; older
 *   than 7 days is `stale` (SA R5-3, round 6: an honest outage that long is still reported, through
 *   the late-critical path, once an hour), otherwise as its period says.
 * This bounds WHICH periods a ref may name, not how many ids one period holds: listenerDown's outage
 * start and newAuthorization's hash are free numbers, so a worker role can still mint many ids in the
 * current period. That stream is bounded by the api's hourly cap on row-less alerts (NotifyRouter,
 * `notify:cap:*`), not here.
 */
export function workerRefFreshness(
  match: WorkerRefMatch,
  nowMs: number,
): 'current' | 'stale' | 'bad' {
  if (match.pastMs !== null) {
    const ageMs = nowMs - match.pastMs;
    if (ageMs < -WORKER_ROW_CLOCK_SKEW_MS) return 'bad';
    if (ageMs > WORKER_REF_INSTANT_MAX_AGE_MS) return 'stale';
  }
  if (match.period === null) return 'current';
  const { index, periodMs, offsetMs, window } = match.period;
  if (window !== undefined) {
    // K6 (held): a wider past, the usual one period ahead; beyond either edge as below.
    if (!Number.isSafeInteger(index)) return 'bad';
    const offset = index - periodIndex(nowMs + offsetMs, periodMs);
    if (offset > window.after) return 'bad';
    return offset < -window.before ? 'stale' : 'current';
  }
  const freshness = periodFreshness(index, periodMs, nowMs + offsetMs);
  return freshness === 'future' ? 'bad' : freshness;
}

/** True when `workerRefFreshness` says `current` (the episode producers' tests use it). */
export function workerRefCurrent(match: WorkerRefMatch, nowMs: number): boolean {
  return workerRefFreshness(match, nowMs) === 'current';
}
