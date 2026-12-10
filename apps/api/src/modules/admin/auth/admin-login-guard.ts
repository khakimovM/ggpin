import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { FixedWindowCounter } from '../../../infra/redis/fixed-window-counter';
import { RedisService } from '../../../infra/redis/redis.service';

/**
 * Wrong admin login codes per admin (Telegram id), over every nonce, in one window. At the limit
 * the admin's login closes until the window ends: no code is issued, a right code is refused
 * (CODE_EXPIRED, like every other dead code), the open login requests expire, the owners hear
 * about it (K15, 2026-12-10). Two whole codes' worth of guesses: a typo never locks anybody.
 */
export const ADMIN_LOGIN_FAILURE_LOCK = { max: 10, windowSec: 1_800 } as const;

/**
 * Open (PENDING, unexpired) admin login requests at once, from everybody. Past it `start` expires
 * the oldest open links (never refuses: a flood must not lock the admins out) and alerts the owners.
 */
// SA L-7: high enough that a real admin's link outlives a flood the network budgets let through
// (an open link lives LOGIN_NONCE_TTL_SEC, 10 minutes), low enough to bound the table.
export const ADMIN_LOGIN_OPEN_MAX = 5000;

/** Expired admin login rows are deleted after this long (their audit value is gone by then). */
export const ADMIN_LOGIN_ROW_RETENTION_SEC = 86_400;

/** At most one cleanup pass per this many seconds, from any API process. */
export const ADMIN_LOGIN_CLEANUP_EVERY_SEC = 600;

const digest = (telegramId: bigint): string =>
  createHash('sha256').update(telegramId.toString()).digest('hex').slice(0, 32);

export const adminLoginFailureKey = (telegramId: bigint): string =>
  `adm:login-fail:${digest(telegramId)}`;
export const ADMIN_LOGIN_CLEANUP_KEY = 'adm:login-cleanup';

export interface FailureHit {
  readonly count: number;
  /** True for exactly the one failure that closed the login (the alert's trigger). */
  readonly justLocked: boolean;
  /** The window's end, epoch seconds: the lock's id in alert job ids. */
  readonly windowEndSec: number;
}

/**
 * The Redis half of the admin login limits. Redis down: the lock is not enforced (logged), the
 * per-code cap (5 attempts, in Postgres) still holds. Failing closed here would lock every admin
 * out of the panel during the very outage they need it for.
 */
@Injectable()
export class AdminLoginGuard {
  private readonly logger = new Logger('Security');

  constructor(
    private readonly counter: FixedWindowCounter,
    private readonly redis: RedisService,
  ) {}

  async isLocked(telegramId: bigint): Promise<boolean> {
    try {
      const raw = await this.redis.client.get(adminLoginFailureKey(telegramId));
      return raw !== null && Number.parseInt(raw, 10) >= ADMIN_LOGIN_FAILURE_LOCK.max;
    } catch (error) {
      this.warn('admin login lock not read', error);
      return false;
    }
  }

  async recordFailure(telegramId: bigint, now: Date): Promise<FailureHit | null> {
    try {
      const hit = await this.counter.hit(
        adminLoginFailureKey(telegramId),
        ADMIN_LOGIN_FAILURE_LOCK.windowSec,
      );
      return {
        count: hit.count,
        justLocked: hit.count === ADMIN_LOGIN_FAILURE_LOCK.max,
        windowEndSec: Math.floor(now.getTime() / 1000) + hit.ttlSec,
      };
    } catch (error) {
      this.warn('admin login failure not counted', error);
      return null;
    }
  }

  /**
   * The owner's lockout recovery (`admin:login-unlock`, K15 SA L-1): drops the admin's failure
   * window and returns the wrong-code count it held (0: none). failureCount and this do NOT
   * fail open like the login path: a Redis error reaches the owner, who must not be told "unlocked" when it is not.
   */
  async failureCount(telegramId: bigint): Promise<number> {
    const raw = await this.redis.client.get(adminLoginFailureKey(telegramId));
    return raw === null ? 0 : Number.parseInt(raw, 10);
  }

  async clearFailures(telegramId: bigint): Promise<number> {
    const raw = await this.redis.client.getdel(adminLoginFailureKey(telegramId));
    return raw === null ? 0 : Number.parseInt(raw, 10);
  }

  /** True at most once per ADMIN_LOGIN_CLEANUP_EVERY_SEC across processes (Redis down: false). */
  async cleanupDue(): Promise<boolean> {
    try {
      const set = await this.redis.client.set(
        ADMIN_LOGIN_CLEANUP_KEY,
        '1',
        'EX',
        ADMIN_LOGIN_CLEANUP_EVERY_SEC,
        'NX',
      );
      return set === 'OK';
    } catch {
      return false;
    }
  }

  private warn(what: string, error: unknown): void {
    // Name only: a Redis error message can quote the connection URL.
    this.logger.warn(`${what}: ${error instanceof Error ? error.name : 'unknown'}`);
  }
}
