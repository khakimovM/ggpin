import { TokenBucket, type TokenBucketSpec } from '../fragment/fragment-rate-limit';

// One request budget for everything this process asks BuyPin, whose limit is 60 requests a minute
// per key (docs/suppliers/buypin.md). A bucket lets at most capacity + one minute's refills out in
// any 60 seconds, so the lanes add up to at most 30 + 19 = 49; the rest is left for orders (B4).
//
// - LOOKUP: player checks. Anyone can start one, so they can never use up the other lane.
// - READ:   prices (one request per game and cost run) and the health look.
//
// A 429 closes lanes until BuyPin's Retry-After (or BUYPIN_429_PAUSE_MS) has passed: one on a player
// check closes only the LOOKUP lane (customers cannot stop the prices and the health look), one on a
// read closes them all. A later 429 with a shorter time never shortens a pause.

export type BuypinLane = 'LOOKUP' | 'READ';

export const BUYPIN_BUCKETS: Readonly<Record<BuypinLane, TokenBucketSpec>> = Object.freeze({
  LOOKUP: { capacity: 5, refillEveryMs: 2_500 },
  READ: { capacity: 13, refillEveryMs: 10_000 },
});

export const BUYPIN_429_PAUSE_MS = 60_000;
/** A Retry-After longer than this is not obeyed blindly: we look again after it. */
export const BUYPIN_MAX_PAUSE_MS = 10 * 60_000;

export class BuypinRateLimiter {
  private readonly buckets: Readonly<Record<BuypinLane, TokenBucket>>;
  /** No request of the lane before this time. */
  private readonly closedUntilMs: Record<BuypinLane, number> = { LOOKUP: 0, READ: 0 };

  constructor(private readonly now: () => number = Date.now) {
    this.buckets = {
      LOOKUP: new TokenBucket(BUYPIN_BUCKETS.LOOKUP, now),
      READ: new TokenBucket(BUYPIN_BUCKETS.READ, now),
    };
  }

  /** Takes one request from the lane; false: it must not go out now. */
  take(lane: BuypinLane): boolean {
    // A clock that stepped back only makes the pause longer: the safe side.
    return this.now() >= this.closedUntilMs[lane] && this.buckets[lane].take();
  }

  /** BuyPin answered 429 to a request of `lane`. */
  pause(lane: BuypinLane, retryAfterSec: number | null): void {
    const asked = retryAfterSec === null ? BUYPIN_429_PAUSE_MS : retryAfterSec * 1_000;
    const untilMs = this.now() + Math.min(Math.max(asked, 1_000), BUYPIN_MAX_PAUSE_MS);
    for (const closed of lane === 'LOOKUP'
      ? (['LOOKUP'] as const)
      : (['LOOKUP', 'READ'] as const)) {
      this.closedUntilMs[closed] = Math.max(this.closedUntilMs[closed], untilMs);
    }
  }
}
