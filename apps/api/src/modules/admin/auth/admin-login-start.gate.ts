import { isIPv4 } from 'node:net';
import { Injectable, Logger } from '@nestjs/common';
import { normalizeIp } from '@nestjs/throttler';
import { AppError } from '../../../common/exceptions/app-error';
import { FixedWindowCounter } from '../../../infra/redis/fixed-window-counter';
import { AdminThrottle } from '../common/admin-throttle';
import {
  ADMIN_LOGIN_OPEN_MAX,
  ADMIN_LOGIN_ROW_RETENTION_SEC,
  AdminLoginGuard,
} from './admin-login-guard';
import { AdminLoginRequestRepository } from './admin-login-request.repository';
import { AdminSecurityAlertsService } from './admin-security-alerts.service';

const MS = 1000;

/**
 * `POST /admin/auth/start` per client network, on top of the per-IP 10/min (which already keys
 * IPv6 by /64): IPv4 /24 and IPv6 /48 at 10/min each, and IPv6 /32 (one provider's allocation)
 * at 30/min in aggregate.
 */
export const ADMIN_LOGIN_START_NETWORK_LIMIT = { max: 10, windowSec: 60 } as const;
export const ADMIN_LOGIN_START_V6_AGGREGATE_LIMIT = { max: 30, windowSec: 60 } as const;

interface NetworkBudget {
  readonly key: string;
  readonly limit: { readonly max: number; readonly windowSec: number };
}

/** One owner alert per this window while the open-link cap is being hit. */
export const ADMIN_LOGIN_FLOOD_ALERT_WINDOW_SEC = 600;

/**
 * The start budgets of a client address. IPv4 (IPv4-mapped IPv6 included): its /24. IPv6: its /48
 * and its /32. normalizeIp returns IPv6 already masked WITH the suffix (`2001:db8:1::/48`) and
 * IPv4 bare, so the IPv4 /24 suffix is added here and the IPv6 one is not. The /32 budget has its
 * own key prefix: normalizeIp leaves some addresses unmasked (`::1` stays `::1` at /48 and /32),
 * and one shared key would count such a start twice in one window.
 */
export function startBudgets(ip: string): NetworkBudget[] {
  const v4 = normalizeIp(ip, 128);
  if (isIPv4(v4)) {
    const net = `${v4.split('.').slice(0, 3).join('.')}.0/24`;
    return [{ key: `rl:adm:start:${net}`, limit: ADMIN_LOGIN_START_NETWORK_LIMIT }];
  }
  return [
    { key: `rl:adm:start:${normalizeIp(ip, 48)}`, limit: ADMIN_LOGIN_START_NETWORK_LIMIT },
    { key: `rl:adm:start32:${normalizeIp(ip, 32)}`, limit: ADMIN_LOGIN_START_V6_AGGREGATE_LIMIT },
  ];
}

/** Every Redis key the start budgets of `ip` count in (tests and clean-up). */
export const adminLoginStartNetworkKeys = (ip: string): string[] =>
  startBudgets(ip).map((budget) => budget.key);

/** Epoch bucket of the flood alert; the Redis gate and the outbox job id share it. */
export const adminLoginFloodBucket = (now: Date): number =>
  Math.floor(now.getTime() / (ADMIN_LOGIN_FLOOD_ALERT_WINDOW_SEC * MS));

export const adminLoginFloodAlertKey = (bucket: number): string =>
  `adm:alert:login-flood:${String(bucket)}`;

/**
 * Before a new admin login link (K15 review 2026-12-10):
 *   - housekeeping: long-expired admin rows are deleted when due;
 *   - budgets per client network (startBudgets), so one /24, one IPv6 /48 or one /32 cannot fill
 *     the table from many addresses (429 + Retry-After, the per-IP budget's answer);
 *   - the global cap on open links never refuses: past it the OLDEST open links are expired
 *     (LoginRequest keeps no client address, so eviction cannot be per network). A botnet spread
 *     over many networks can still push a real admin's fresh link out before the bot claims it;
 *     the admin then opens a new one, and the owners hear about the flood once per window.
 */
@Injectable()
export class AdminLoginStartGate {
  private readonly logger = new Logger('Security');

  constructor(
    private readonly guard: AdminLoginGuard,
    private readonly counter: FixedWindowCounter,
    private readonly requests: AdminLoginRequestRepository,
    private readonly alerts: AdminSecurityAlertsService,
    private readonly throttle: AdminThrottle,
  ) {}

  async beforeStart(now: Date, ip: string | null): Promise<void> {
    await this.cleanupWhenDue(now);
    if (ip !== null) for (const budget of startBudgets(ip)) await this.countNetwork(budget);
    const { open, expired } = await this.requests.makeRoomForOpen(now, ADMIN_LOGIN_OPEN_MAX);
    if (open < ADMIN_LOGIN_OPEN_MAX) return;
    this.logger.warn(`security event=ADMIN_LOGIN_FLOOD evicted=${String(expired)}`);
    await this.floodAlert(now, open);
  }

  private async countNetwork({ key, limit }: NetworkBudget): Promise<void> {
    let hit;
    try {
      hit = await this.counter.hit(key, limit.windowSec);
    } catch (error) {
      // Flood control, not access control: the per-IP budget still holds without Redis.
      this.logger.warn(
        `admin start network budget not counted: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return;
    }
    if (hit.count <= limit.max) return;
    if (hit.count === limit.max + 1) {
      this.logger.warn('security event=ADMIN_RATE_LIMITED scope=loginStartNetwork');
    }
    throw new AppError('RATE_LIMITED', undefined, { retryAfterSec: hit.ttlSec });
  }

  private async floodAlert(now: Date, open: number): Promise<void> {
    const bucket = adminLoginFloodBucket(now);
    const key = adminLoginFloodAlertKey(bucket);
    if (!(await this.throttle.firstInWindow(key, ADMIN_LOGIN_FLOOD_ALERT_WINDOW_SEC))) return;
    await this.alerts.loginFlood(String(bucket), open, ADMIN_LOGIN_OPEN_MAX, now);
  }

  private async cleanupWhenDue(now: Date): Promise<void> {
    if (!(await this.guard.cleanupDue())) return;
    try {
      const before = new Date(now.getTime() - ADMIN_LOGIN_ROW_RETENTION_SEC * MS);
      const deleted = await this.requests.deleteExpiredBefore(before);
      if (deleted > 0) this.logger.log(`admin login rows cleaned: ${String(deleted)}`);
    } catch (error) {
      // Housekeeping only: a failed cleanup never blocks a login.
      this.logger.warn(
        `admin login cleanup failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }
}
