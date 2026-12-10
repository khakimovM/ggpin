import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../infra/redis/redis.service';
import type { FirstChoiceGate } from './bot-deps';

// Under `rl:*`: the api Redis ACL role (deploy/env/redis-users.acl.example) owns no other free prefix.
const key = (telegramId: bigint): string => `rl:lang-first:${telegramId.toString()}`;
// The picker of the first /start is answered within minutes; a month outlives any real replay.
const TTL_SEC = 30 * 24 * 60 * 60;

/**
 * One-shot gate for the `lang:first:<locale>` button (K9, B-L1). The user row has no "locale
 * unset" state (default uz), so the first press is told apart from a replay by an atomic SET NX.
 */
@Injectable()
export class FirstChoiceStore implements FirstChoiceGate {
  private readonly logger = new Logger(FirstChoiceStore.name);

  constructor(private readonly redis: RedisService) {}

  /** Redis down → false: the beta note is skipped rather than the language change failing. */
  async claim(telegramId: bigint): Promise<boolean> {
    try {
      const set = await this.redis.client.set(key(telegramId), '1', 'EX', TTL_SEC, 'NX');
      return set === 'OK';
    } catch (error: unknown) {
      this.logger.warn(
        `first-choice gate unavailable: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return false;
    }
  }
}
