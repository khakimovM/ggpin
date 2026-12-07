// A token bucket around every request the real Fragment adapter makes (phase 5 S8, S3b audit I-2,
// S7 review m4). One token per HTTP request to fragment.com (an API call or a page read for a new
// `hash`), taken only right before the request goes out: an answer that never needed Fragment —
// a NO_ADAPTER or STALE decision, a malformed input, a product the adapter cannot name, a session
// that is not ready — costs nothing. A re-check by another adapter goes through validateRecipient,
// so it spends from the same LOOKUP budget.
//
// Two lanes, so that recipient checks (anyone can start one) can never starve the payment of an
// order that is already paid for:
// - LOOKUP  — validateRecipient (the API's checks and fulfillment's re-checks);
// - PAYMENT — prepare (search again, init, link).
// An empty bucket is "could not tell": the check answers UNAVAILABLE and prepare throws (nothing
// was sent; the job retries, the last retry holds the order).
//
// One limiter per worker process: AdaptersModule provides it (CR #8), so the real adapter, and in
// phase 2 the Fragment cost source and the keep-alive, spend one budget (adapters-module.spec.ts
// checks that every consumer gets the same instance). The `fulfill-order` consumer runs as one
// replica (S4 report) and the validate queue has its own BullMQ limiter in front of this; a
// cross-replica budget would need Redis and is not part of this slice.

export type FragmentLane = 'LOOKUP' | 'PAYMENT';

export interface TokenBucketSpec {
  /** The most requests that may go out back to back. */
  readonly capacity: number;
  /** One token comes back every this many milliseconds. */
  readonly refillEveryMs: number;
}

/**
 * Proposed budgets (constants, no env in this slice; the owner may tune them after the first
 * week): a recipient check is one request, so LOOKUP allows a burst of 5 and one per second on
 * average (the validate queue's limiter is 1/s too). A payment is three requests (search, init,
 * link), so PAYMENT allows three orders back to back and one request per second on average.
 */
export const FRAGMENT_BUCKETS: Readonly<Record<FragmentLane, TokenBucketSpec>> = Object.freeze({
  LOOKUP: { capacity: 5, refillEveryMs: 1_000 },
  PAYMENT: { capacity: 9, refillEveryMs: 1_000 },
});

export class TokenBucket {
  private tokens: number;
  private lastMs: number;

  constructor(
    private readonly spec: TokenBucketSpec,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isSafeInteger(spec.capacity) || spec.capacity < 1) {
      throw new RangeError('a token bucket needs a positive whole capacity');
    }
    if (!Number.isSafeInteger(spec.refillEveryMs) || spec.refillEveryMs < 1) {
      throw new RangeError('a token bucket needs a positive whole refill period');
    }
    this.tokens = spec.capacity;
    this.lastMs = now();
  }

  /** Takes one token; false (nothing taken) when the bucket is empty. */
  take(): boolean {
    this.refill();
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Tokens available now (tests, logs). */
  available(): number {
    this.refill();
    return this.tokens;
  }

  private refill(): void {
    const now = this.now();
    // A clock that steps back (WSL, NTP) refills nothing and moves the mark back with it, so a
    // later step forward is not counted twice.
    if (now < this.lastMs) {
      this.lastMs = now;
      return;
    }
    const earned = Math.floor((now - this.lastMs) / this.spec.refillEveryMs);
    if (earned < 1) return;
    this.tokens = Math.min(this.spec.capacity, this.tokens + earned);
    this.lastMs =
      this.tokens === this.spec.capacity ? now : this.lastMs + earned * this.spec.refillEveryMs;
  }
}

/** One bucket per lane. */
export class FragmentRateLimiter {
  private readonly buckets: Readonly<Record<FragmentLane, TokenBucket>>;

  constructor(
    specs: Readonly<Record<FragmentLane, TokenBucketSpec>> = FRAGMENT_BUCKETS,
    now: () => number = Date.now,
  ) {
    this.buckets = {
      LOOKUP: new TokenBucket(specs.LOOKUP, now),
      PAYMENT: new TokenBucket(specs.PAYMENT, now),
    };
  }

  take(lane: FragmentLane): boolean {
    return this.buckets[lane].take();
  }

  available(lane: FragmentLane): number {
    return this.buckets[lane].available();
  }
}
