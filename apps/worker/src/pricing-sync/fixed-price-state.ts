import type { Redis } from 'ioredis';

// Which fixed-price packs were last seen below their floor (D-87 (5)), so the watch can tell the
// owner once when one recovers. Redis, not a database column (owner brief: no migration): the key
// exists while the pack is below. Losing it (Redis flushed) only loses one `fixedPriceRestored`
// alert; the next run below sets it again and repeats the `fixedPriceBelowFloor` alert of the day.
// The key carries a TTL refreshed on every run below, so the key of a pack that left the watch
// (fixed price removed, pack switched off) does not stay for ever.

/** How long a "below" mark outlives the last run that saw the pack below. */
export const FIXED_PRICE_BELOW_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

export function fixedPriceBelowKey(skuId: string): string {
  return `fixed-price:below:${skuId}`;
}

export const FIXED_PRICE_STATE = Symbol('FIXED_PRICE_STATE');

export interface FixedPriceState {
  /** The pack is below now (sets the mark, or refreshes its TTL). */
  markBelow(skuId: string): Promise<void>;
  /** True when the last verdict of the pack was `below`. */
  wasBelow(skuId: string): Promise<boolean>;
  /** The recovery was told: the mark goes. */
  clear(skuId: string): Promise<void>;
}

export class RedisFixedPriceState implements FixedPriceState {
  constructor(private readonly redis: Redis) {}

  async markBelow(skuId: string): Promise<void> {
    await this.redis.set(fixedPriceBelowKey(skuId), '1', 'PX', FIXED_PRICE_BELOW_TTL_MS);
  }

  async wasBelow(skuId: string): Promise<boolean> {
    return (await this.redis.exists(fixedPriceBelowKey(skuId))) === 1;
  }

  async clear(skuId: string): Promise<void> {
    await this.redis.del(fixedPriceBelowKey(skuId));
  }
}
