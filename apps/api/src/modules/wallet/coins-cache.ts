import { Injectable, Logger } from '@nestjs/common';
import { coinsCacheKey, scrubSecretsInText } from '@repo/shared';
import { RedisService } from '../../infra/redis/redis.service';

// A DEL waits this long: skipping it leaves a stale coin balance on screen until the TTL runs out.
const DEL_TIMEOUT_MS = 2_000;

/**
 * The `coins:{userId}` cashback balance cache (phase 10). The balance itself is always
 * SUM(CoinEntry); this cache only saves the SUM on hot reads (`/me/wallet.coins`, S5 adds the
 * read side). Every CoinEntry write deletes the key right AFTER its commit: S3's cashback EARN of a
 * delivery the owner resolved here, S5's code purchase. Best effort like WalletCache: Redis being
 * down never fails the caller (money correctness does not depend on this layer).
 */
@Injectable()
export class CoinsCache {
  private readonly logger = new Logger(CoinsCache.name);

  constructor(private readonly redis: RedisService) {}

  /** Call right AFTER the coin transaction has committed, never inside it. */
  async invalidate(userId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const del = this.redis.client.del(coinsCacheKey(userId));
    // The loser keeps running; swallow its late rejection so it cannot become unhandled.
    del.catch(() => undefined);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`redis did not answer within ${String(DEL_TIMEOUT_MS)} ms`));
      }, DEL_TIMEOUT_MS);
    });
    try {
      await Promise.race([del, timeout]);
    } catch (error) {
      // No key and no value in the log: the key holds a user id.
      const reason = error instanceof Error ? scrubSecretsInText(error.message) : 'unknown error';
      this.logger.warn(`coins cache del failed: ${reason}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
