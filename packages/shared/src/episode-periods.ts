// The clock periods behind the time-stamped refIds of owner alerts (P11-S6 round 4, SA M-1r (b)).
// One table for both sides: the worker builds `<subjectId>_<scope>_<period>` with it (worker
// common/episode-ref.ts) and the bank-feed refs with the hour (alertRef in notify.ts), and the api
// checks with it that a refId from a worker queue names the current period, the one before or the
// one after (notify-worker-refs.ts). A changed value would change every producer's ids, so the
// worker pins the formats with literal ids (episode-ref.spec.ts).

/** An hour: the period of the hourly episodes and of the bank-feed `_<hour>` refs. */
export const EPISODE_HOUR_MS = 3_600_000;
const EPISODE_DAY_MS = 24 * EPISODE_HOUR_MS;

/** How often a transfer still blocking the hot wallet is named to the owner again (S9e). */
export const WALLET_BLOCKED_REMIND_EVERY_MS = 6 * EPISODE_HOUR_MS;

/**
 * What an episode of the worker's reconciler or fulfill settle is about (worker episode-ref.ts):
 * a guard refusal (`review`, `ton`, `held`, `heldlate`, `heldlive`: the order), a CONSUMED_UNMATCHED
 * transfer (`cu`), a stuck order lease (`lock`), an order whose re-queues are used up (`abandoned`),
 * a transfer blocking the hot wallet (`wb`, counted from the block, not from the epoch).
 */
export type GuardScope =
  'review' | 'ton' | 'cu' | 'lock' | 'abandoned' | 'held' | 'heldlate' | 'heldlive' | 'wb';

/** The scopes whose episode is a period of the clock (`wb` counts from the block instead). */
export type EpochScope = Exclude<GuardScope, 'wb'>;

/** An hour; a day for `abandoned`, `heldlate` and `heldlive`; 6 hours for `wb`. */
export const EPISODE_PERIOD_MS: Readonly<Record<GuardScope, number>> = Object.freeze({
  review: EPISODE_HOUR_MS,
  ton: EPISODE_HOUR_MS,
  cu: EPISODE_HOUR_MS,
  lock: EPISODE_HOUR_MS,
  abandoned: EPISODE_DAY_MS,
  held: EPISODE_HOUR_MS,
  heldlate: EPISODE_DAY_MS,
  heldlive: EPISODE_DAY_MS,
  wb: WALLET_BLOCKED_REMIND_EVERY_MS,
});

/** The daily epoch scopes (the others are hourly). */
export const DAILY_EPISODE_SCOPES: readonly EpochScope[] = Object.freeze(
  (Object.keys(EPISODE_PERIOD_MS) as GuardScope[]).filter(
    (scope): scope is EpochScope => scope !== 'wb' && EPISODE_PERIOD_MS[scope] === EPISODE_DAY_MS,
  ),
);

/** The index of the `periodMs`-long period since the epoch that `atMs` falls in. */
export function periodIndex(atMs: number, periodMs: number): number {
  return Math.floor(atMs / periodMs);
}

/**
 * True when `period` (a `periodMs`-long period since the epoch) is the current period at `nowMs`,
 * the one before or the one after: a producer on another clock (the database's, a skewed host) or a
 * job that waited up to a period is still current; an old one or one from the future is not.
 */
export function periodIsCurrent(period: number, periodMs: number, nowMs: number): boolean {
  return periodFreshness(period, periodMs, nowMs) === 'current';
}

/**
 * SA L-3 (round 5): `current` (the period now, the one before or after); `stale` (an older one: a
 * backlog, a late job); `future` (two or more periods ahead, or not a period at all). No honest
 * producer builds a future period, so the api refuses it instead of dropping it as merely late.
 */
export type PeriodFreshness = 'current' | 'stale' | 'future';

export function periodFreshness(period: number, periodMs: number, nowMs: number): PeriodFreshness {
  if (!Number.isSafeInteger(period)) return 'future';
  const offset = period - periodIndex(nowMs, periodMs);
  if (offset > 1) return 'future';
  return offset < -1 ? 'stale' : 'current';
}
