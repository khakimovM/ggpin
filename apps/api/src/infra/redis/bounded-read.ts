import type { Redis } from 'ioredis';

/**
 * The most the api reads of a string key that another role writes (`bankfeed:heartbeat`,
 * `fragment:health`; P11-S6 SA L-7, round 4). Every value written there is a few characters (an
 * epoch ms, a health word), so a longer one is never valid.
 */
export const BOUNDED_READ_BYTES = 64;

/** A value at least BOUNDED_READ_BYTES long: never one the owner role writes. */
export const OVERSIZED = Symbol('oversized');

/**
 * Reads a key another role writes with `GETRANGE key 0 63` instead of GET (SA L-7): a compromised
 * role could store megabytes there, and every GET would copy them into the api's reply buffers,
 * making the api the client Redis evicts first (`maxmemory-clients`). At most 64 bytes ever
 * cross. `null`: the key is absent (GETRANGE answers "" for a missing key, and no role writes an
 * empty value); OVERSIZED: 64 bytes or more, which the caller treats as invalid (fail closed).
 * ACL: GETRANGE is a read command, allowed by the api's `%R~` read-only patterns.
 */
export async function readBounded(
  redis: Pick<Redis, 'getrange'>,
  key: string,
): Promise<string | null | typeof OVERSIZED> {
  const head = await redis.getrange(key, 0, BOUNDED_READ_BYTES - 1);
  if (head === '') return null;
  return head.length >= BOUNDED_READ_BYTES ? OVERSIZED : head;
}
