import { BOUNDED_READ_BYTES, OVERSIZED, readBounded } from '../bounded-read';

// P11-S6 SA L-7 (round 4): a key another role writes is read with GETRANGE 0..63, never GET, so a
// role that stores megabytes there cannot make the api copy them. The fake has no `get` at all.
function redisWith(value: string | undefined) {
  const getrange = jest.fn((_key: string, start: number, end: number) =>
    Promise.resolve(value === undefined ? '' : value.slice(start, end + 1)),
  );
  return { redis: { getrange }, getrange };
}

describe('readBounded', () => {
  it('reads at most the first 64 bytes, with GETRANGE', async () => {
    const { redis, getrange } = redisWith('1794824400000');
    expect(await readBounded(redis, 'bankfeed:heartbeat')).toBe('1794824400000');
    expect(getrange).toHaveBeenCalledWith('bankfeed:heartbeat', 0, BOUNDED_READ_BYTES - 1);
  });

  it('a missing key is null', async () => {
    expect(await readBounded(redisWith(undefined).redis, 'fragment:health')).toBeNull();
  });

  it('a value of 64 bytes or more is oversized (fail closed), however long it really is', async () => {
    expect(await readBounded(redisWith('x'.repeat(63)).redis, 'k')).toBe('x'.repeat(63));
    expect(await readBounded(redisWith('x'.repeat(64)).redis, 'k')).toBe(OVERSIZED);
    expect(await readBounded(redisWith('9'.repeat(10_000_000)).redis, 'k')).toBe(OVERSIZED);
  });
});
