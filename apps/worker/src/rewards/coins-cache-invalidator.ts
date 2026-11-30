import { Injectable } from '@nestjs/common';
import { coinsCacheKey } from '@repo/shared';
import { RedisService } from '../infra/redis/redis.service';

/**
 * Deletes `coins:{userId}` right AFTER a cashback EARN commit (phase 10 S3; the API's
 * `/me/wallet.coins` reads through it). Like WalletCacheInvalidator, a failure propagates to the
 * caller, which logs it; the reconciler's reward step deletes the key again (idempotent).
 */
@Injectable()
export class CoinsCacheInvalidator {
  constructor(private readonly redis: RedisService) {}

  async invalidate(userId: string): Promise<void> {
    await this.redis.client.del(coinsCacheKey(userId));
  }
}
