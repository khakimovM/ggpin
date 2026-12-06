import { FRAGMENT_BUCKETS, FragmentRateLimiter, TokenBucket } from '../fragment-rate-limit';

// The token bucket around every Fragment request (phase 5 S8, audit I-2), on a fake clock.

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms), set: (ms: number) => (now = ms) };
}

describe('TokenBucket', () => {
  it('a burst up to the capacity, then nothing until a token comes back', () => {
    const c = clock();
    const bucket = new TokenBucket({ capacity: 3, refillEveryMs: 1_000 }, c.now);
    expect([bucket.take(), bucket.take(), bucket.take()]).toEqual([true, true, true]);
    expect(bucket.take()).toBe(false);
    c.advance(999);
    expect(bucket.take()).toBe(false);
    c.advance(1);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });

  it('refills one per period, never past the capacity, and keeps the remainder', () => {
    const c = clock();
    const bucket = new TokenBucket({ capacity: 3, refillEveryMs: 1_000 }, c.now);
    for (let i = 0; i < 3; i += 1) bucket.take();
    c.advance(2_500);
    expect(bucket.available()).toBe(2);
    c.advance(500); // the half period of before counts
    expect(bucket.available()).toBe(3);
    c.advance(60_000);
    expect(bucket.available()).toBe(3);
  });

  it('a clock that steps back refills nothing, and the step forward again is not counted twice', () => {
    const c = clock(10_000);
    const bucket = new TokenBucket({ capacity: 2, refillEveryMs: 1_000 }, c.now);
    bucket.take();
    bucket.take();
    c.set(5_000);
    expect(bucket.take()).toBe(false);
    c.set(5_999);
    expect(bucket.take()).toBe(false);
    c.set(6_000);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });

  it.each([
    [{ capacity: 0, refillEveryMs: 1_000 }],
    [{ capacity: 1.5, refillEveryMs: 1_000 }],
    [{ capacity: 1, refillEveryMs: 0 }],
  ])('refuses a bucket that could never or always give (%j)', (spec) => {
    expect(() => new TokenBucket(spec)).toThrow(RangeError);
  });
});

describe('FragmentRateLimiter', () => {
  it('the lanes are independent: checks cannot starve a paid order', () => {
    const c = clock();
    const limiter = new FragmentRateLimiter(FRAGMENT_BUCKETS, c.now);
    for (let i = 0; i < FRAGMENT_BUCKETS.LOOKUP.capacity; i += 1) {
      expect(limiter.take('LOOKUP')).toBe(true);
    }
    expect(limiter.take('LOOKUP')).toBe(false);
    expect(limiter.available('PAYMENT')).toBe(FRAGMENT_BUCKETS.PAYMENT.capacity);
    expect(limiter.take('PAYMENT')).toBe(true);
  });

  it('the payment lane holds three orders of three requests back to back', () => {
    expect(FRAGMENT_BUCKETS.PAYMENT.capacity).toBeGreaterThanOrEqual(9);
  });
});
