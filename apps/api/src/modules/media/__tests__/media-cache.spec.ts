import { MEDIA_CACHE_LIMITS, MediaCache, type MediaCacheLimits } from '../media-cache';

// SA M-1: the bounded in-process cache of the public pictures.

const png = (size: number) => ({ mime: 'image/png' as const, bytes: Buffer.alloc(size) });

function setup(limits: Partial<MediaCacheLimits> = {}) {
  const time = { ms: 1_000 };
  const cache = new MediaCache(
    { maxBytes: 100, maxEntries: 10, missTtlMs: 60_000, maxMisses: 3, ...limits },
    () => time.ms,
  );
  return { cache, time };
}

describe('MediaCache (SA M-1)', () => {
  it('the production bounds: 64 MiB, 2048 pictures, misses 60 s, 10 000 misses', () => {
    expect(MEDIA_CACHE_LIMITS).toEqual({
      maxBytes: 67_108_864,
      maxEntries: 2048,
      missTtlMs: 60_000,
      maxMisses: 10_000,
    });
  });

  it('answers a kept picture, and nothing for a hash it never saw', () => {
    const { cache } = setup();
    const media = png(10);
    cache.put('a', media);
    expect(cache.get('a')).toBe(media);
    expect(cache.get('b')).toBeUndefined();
  });

  it('evicts the least recently used picture when the bytes would pass the bound', () => {
    const { cache } = setup();
    cache.put('a', png(40));
    cache.put('b', png(40));
    expect(cache.get('a')).toBeDefined(); // a is now the most recent
    cache.put('c', png(40));
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.stats()).toEqual({ entries: 2, bytes: 80, misses: 0 });
  });

  it('evicts by count too, and never keeps a picture larger than the whole budget', () => {
    const { cache } = setup({ maxEntries: 2 });
    cache.put('a', png(1));
    cache.put('b', png(1));
    cache.put('c', png(1));
    expect(cache.get('a')).toBeUndefined();
    expect(cache.stats().entries).toBe(2);
    cache.put('big', png(101));
    expect(cache.get('big')).toBeUndefined();
    expect(cache.stats()).toEqual({ entries: 2, bytes: 2, misses: 0 });
  });

  it('putting a kept hash again does not count its bytes twice', () => {
    const { cache } = setup();
    cache.put('a', png(30));
    cache.put('a', png(30));
    expect(cache.stats()).toEqual({ entries: 1, bytes: 30, misses: 0 });
  });

  it('a miss is answered for missTtlMs, then forgotten', () => {
    const { cache, time } = setup();
    cache.putMiss('x');
    expect(cache.get('x')).toBe('MISS');
    time.ms += 59_999;
    expect(cache.get('x')).toBe('MISS');
    time.ms += 1;
    expect(cache.get('x')).toBeUndefined();
    expect(cache.stats().misses).toBe(0);
  });

  it('keeps at most maxMisses misses, the oldest dropped first; a found picture clears its miss', () => {
    const { cache } = setup();
    for (const sha of ['m1', 'm2', 'm3', 'm4']) cache.putMiss(sha);
    expect(cache.get('m1')).toBeUndefined();
    expect(cache.get('m4')).toBe('MISS');
    expect(cache.stats().misses).toBe(3);
    cache.put('m4', png(1));
    expect(cache.get('m4')).toEqual(png(1));
    expect(cache.stats().misses).toBe(2);
  });
});
