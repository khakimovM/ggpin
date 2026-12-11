import type { MediaMime } from '@repo/shared';

// The api's in-process cache of the public catalog pictures (D-105, SA M-1). A picture is
// immutable: its key is the SHA-256 of its bytes and the api role has no UPDATE or DELETE grant on
// MediaAsset, so a cached entry can never go stale and needs no invalidation. Without it every
// `GET /media/...` that passes the shared caches would read up to 1 MiB of bytea from Postgres.
//
// Two bounded maps, both in Map insertion order (the oldest key first, no dependency needed):
// * found pictures, least recently used evicted first, bounded by their total bytes AND a count;
// * misses (an unknown hash), each for a short time, so random hashes do not reach the database
//   on every request. A miss cannot hide a later upload for long: the store only links pictures
//   that exist (MEDIA_NOT_FOUND), so nobody asks for a hash before it is uploaded, and the entry
//   ends after `missTtlMs` anyway.

export interface CachedMedia {
  readonly mime: MediaMime;
  readonly bytes: Buffer;
}

export interface MediaCacheLimits {
  /** Total bytes of the cached pictures. */
  readonly maxBytes: number;
  /** Cached pictures, whatever their size. */
  readonly maxEntries: number;
  /** How long an unknown hash is answered from memory. */
  readonly missTtlMs: number;
  /** Remembered unknown hashes; the oldest is dropped first. */
  readonly maxMisses: number;
}

export const MEDIA_CACHE_LIMITS: MediaCacheLimits = Object.freeze({
  maxBytes: 64 * 1_048_576,
  maxEntries: 2048,
  missTtlMs: 60_000,
  maxMisses: 10_000,
});

/** What the cache knows of a hash: the picture, a recent miss, or nothing (ask the database). */
export type MediaCacheLookup = CachedMedia | 'MISS' | undefined;

export class MediaCache {
  private readonly found = new Map<string, CachedMedia>();
  private readonly missing = new Map<string, number>();
  private foundBytes = 0;

  constructor(
    private readonly limits: MediaCacheLimits,
    private readonly nowMs: () => number,
  ) {}

  get(sha256: string): MediaCacheLookup {
    const media = this.found.get(sha256);
    if (media !== undefined) {
      // Most recently used goes to the end of the order.
      this.found.delete(sha256);
      this.found.set(sha256, media);
      return media;
    }
    const until = this.missing.get(sha256);
    if (until === undefined) return undefined;
    if (until > this.nowMs()) return 'MISS';
    this.missing.delete(sha256);
    return undefined;
  }

  /** Keeps a found picture; one larger than the whole budget is never kept. */
  put(sha256: string, media: CachedMedia): void {
    this.missing.delete(sha256);
    if (this.found.has(sha256) || media.bytes.length > this.limits.maxBytes) return;
    this.found.set(sha256, media);
    this.foundBytes += media.bytes.length;
    while (this.foundBytes > this.limits.maxBytes || this.found.size > this.limits.maxEntries) {
      const oldest = this.found.keys().next();
      if (oldest.done === true) break;
      this.foundBytes -= this.found.get(oldest.value)?.bytes.length ?? 0;
      this.found.delete(oldest.value);
    }
  }

  /** Remembers that no picture has this hash, for `missTtlMs`. */
  putMiss(sha256: string): void {
    this.missing.delete(sha256);
    this.missing.set(sha256, this.nowMs() + this.limits.missTtlMs);
    while (this.missing.size > this.limits.maxMisses) {
      const oldest = this.missing.keys().next();
      if (oldest.done === true) break;
      this.missing.delete(oldest.value);
    }
  }

  /** Sizes, for tests and diagnostics. */
  stats(): { entries: number; bytes: number; misses: number } {
    return { entries: this.found.size, bytes: this.foundBytes, misses: this.missing.size };
  }
}
