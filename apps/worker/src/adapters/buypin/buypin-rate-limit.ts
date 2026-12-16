import { setTimeout as sleep } from 'node:timers/promises';
import { TokenBucket, type TokenBucketSpec } from '../fragment/fragment-rate-limit';

// One request budget for everything this process asks BuyPin, whose limit is 60 requests a minute
// per key (docs/suppliers/buypin.md). A bucket lets at most capacity + one minute's refills out in
// any 60 seconds, so the lanes add up to at most 22 + 16 + 19 = 57.
//
// - LOOKUP: player checks. Anyone can start one, so they can never use up the other lane.
// - READ:   prices (one request per game and cost run) and the health look.
// - ORDER:  everything about an order that is paid for: the price again, the purchase, its status,
//           the order list, a re-check of its player. Customers who only look can never use it up.
//
// An order takes its tokens with `waitFor`: a short wait is better than a failed read. The token of
// the purchase itself is taken BEFORE the attempt is committed (buypin.adapter.ts, prepare), so the
// one POST of an order is never refused by our own budget.
//
// A 429 closes lanes until BuyPin's Retry-After (or BUYPIN_429_PAUSE_MS) has passed: one on a player
// check closes only the LOOKUP lane (customers cannot stop the prices and the health look), one on a
// read or an order closes them all. A later 429 with a shorter time never shortens a pause. BuyPin counts
// per key, so a purchase does not go out during the LOOKUP pause either (buypin-orders.ts, reserve): it
// would be refused, and an order has only one. Reads of the ORDER lane may: they can be asked again.

export type BuypinLane = 'LOOKUP' | 'READ' | 'ORDER';

const LANES = ['LOOKUP', 'READ', 'ORDER'] as const satisfies readonly BuypinLane[];

export const BUYPIN_BUCKETS: Readonly<Record<BuypinLane, TokenBucketSpec>> = Object.freeze({
  LOOKUP: { capacity: 5, refillEveryMs: 3_500 },
  READ: { capacity: 13, refillEveryMs: 20_000 },
  ORDER: { capacity: 6, refillEveryMs: 4_500 },
});

export const BUYPIN_429_PAUSE_MS = 60_000;
/** A Retry-After longer than this is not obeyed blindly: we look again after it. */
export const BUYPIN_MAX_PAUSE_MS = 10 * 60_000;
const WAIT_STEP_MS = 250;

export class BuypinRateLimiter {
  private readonly buckets: Readonly<Record<BuypinLane, TokenBucket>>;
  /** No request of the lane before this time. */
  private readonly closedUntilMs: Record<BuypinLane, number> = { LOOKUP: 0, READ: 0, ORDER: 0 };

  constructor(private readonly now: () => number = Date.now) {
    this.buckets = {
      LOOKUP: new TokenBucket(BUYPIN_BUCKETS.LOOKUP, now),
      READ: new TokenBucket(BUYPIN_BUCKETS.READ, now),
      ORDER: new TokenBucket(BUYPIN_BUCKETS.ORDER, now),
    };
  }

  /** Takes one request from the lane; false: it must not go out now. */
  take(lane: BuypinLane): boolean {
    // A clock that stepped back only makes the pause longer: the safe side.
    return this.now() >= this.closedUntilMs[lane] && this.buckets[lane].take();
  }

  /** `take`, waiting up to `maxMs` for a token; false at once when the lane stays closed longer. */
  async waitFor(lane: BuypinLane, maxMs: number, signal?: AbortSignal): Promise<boolean> {
    const until = this.now() + maxMs;
    for (;;) {
      if (signal?.aborted === true) return false;
      if (this.take(lane)) return true;
      if (this.now() >= until || this.closedUntilMs[lane] > until) return false;
      await sleep(WAIT_STEP_MS);
    }
  }

  /** A 429 still keeps the lane closed. */
  paused(lane: BuypinLane): boolean {
    return this.now() < this.closedUntilMs[lane];
  }

  /** BuyPin answered 429 to a request of `lane`. */
  pause(lane: BuypinLane, retryAfterSec: number | null): void {
    const asked = retryAfterSec === null ? BUYPIN_429_PAUSE_MS : retryAfterSec * 1_000;
    const untilMs = this.now() + Math.min(Math.max(asked, 1_000), BUYPIN_MAX_PAUSE_MS);
    for (const closed of lane === 'LOOKUP' ? [lane] : LANES) {
      this.closedUntilMs[closed] = Math.max(this.closedUntilMs[closed], untilMs);
    }
  }
}
