import { Injectable, Logger } from '@nestjs/common';
import type { AdminUser } from '@repo/db';
import { BOT_CODE_ISSUE_LIMIT, OTP_MAX_ATTEMPTS } from '@repo/shared';
import { maskTelegramId } from '../admins/admin-allowlist';
import { AdminUsersRepository } from '../admins/admin-users.repository';
import { AdminThrottle } from '../common/admin-throttle';
import { ADMIN_LOGIN_FAILURE_LOCK, AdminLoginGuard } from './admin-login-guard';
import { AdminLoginRequestRepository } from './admin-login-request.repository';
import {
  AdminSecurityAlertsService,
  alertRefDigest,
  type AlertClient,
} from './admin-security-alerts.service';

const MS = 1000;

/** One wrong code, as AdminLoginService.verify saw it (after registerAttempt counted it). */
export interface WrongCode {
  readonly loginRequestId: string;
  readonly telegramId: bigint;
  /** The attempts of this code so far, this one included. */
  readonly attempts: number;
  readonly client: AlertClient;
  readonly now: Date;
}

/** Epoch bucket of the code-quota alert (BOT_CODE_ISSUE_LIMIT window): Redis gate and job id. */
export const adminCodeQuotaBucket = (now: Date): number =>
  Math.floor(now.getTime() / (BOT_CODE_ISSUE_LIMIT.windowSec * MS));

/** Alert-dedupe key: the quota alert of this admin (digest, as loginLocked) in this bucket. */
export const adminCodeQuotaAlertKey = (telegramId: bigint, bucket: number): string =>
  `adm:alert:code-quota:${alertRefDigest(telegramId.toString())}:${String(bucket)}`;

/**
 * The admin login's limits on top of the per-IP @Throttle budgets and the per-code rules
 * (K15, 2026-12-10, docs/10 «Admin kirish limitlari»):
 *   (the `start` side lives in AdminLoginStartGate)
 *   - a lock per admin after ADMIN_LOGIN_FAILURE_LOCK wrong codes over every nonce;
 *   - durable owner alerts: one code's attempts used up, an admin locked, the bot's code quota
 *     of a real admin used up.
 * Every alert is queued after the counting write and never fails the request.
 */
@Injectable()
export class AdminLoginLimits {
  private readonly logger = new Logger('Security');

  constructor(
    private readonly guard: AdminLoginGuard,
    private readonly requests: AdminLoginRequestRepository,
    private readonly admins: AdminUsersRepository,
    private readonly alerts: AdminSecurityAlertsService,
    private readonly throttle: AdminThrottle,
  ) {}

  isLocked(telegramId: bigint): Promise<boolean> {
    return this.guard.isLocked(telegramId);
  }

  /** A wrong code: counted per admin; alerts when the code is used up or the admin is locked. */
  async wrongCode(wrong: WrongCode): Promise<void> {
    const hit = await this.guard.recordFailure(wrong.telegramId, wrong.now);
    const exhausted = wrong.attempts >= OTP_MAX_ATTEMPTS;
    if (!exhausted && hit?.justLocked !== true) return;
    const admin = await this.adminOf(wrong.telegramId);
    if (exhausted) {
      await this.alerts.codeExhausted(
        wrong.loginRequestId,
        wrong.telegramId,
        admin,
        wrong.attempts,
        wrong.client,
        wrong.now,
      );
    }
    if (hit?.justLocked === true) {
      this.logger.warn(
        `security event=ADMIN_LOGIN_LOCKED telegramId=${maskTelegramId(wrong.telegramId)}`,
      );
      // Every code already sent to this admin dies with the lock.
      await this.requests.transaction((tx) => this.requests.expireOpenOf(wrong.telegramId, tx));
      await this.alerts.loginLocked(
        wrong.telegramId,
        admin,
        hit.count,
        Math.round(ADMIN_LOGIN_FAILURE_LOCK.windowSec / 60),
        String(hit.windowEndSec),
        wrong.now,
      );
    }
  }

  /** The bot's code quota of a real admin ran out: one owner alert per code window. */
  async codeQuotaExhausted(admin: AdminUser, now: Date): Promise<void> {
    const bucket = adminCodeQuotaBucket(now);
    const key = adminCodeQuotaAlertKey(admin.telegramId, bucket);
    if (!(await this.throttle.firstInWindow(key, BOT_CODE_ISSUE_LIMIT.windowSec))) return;
    await this.alerts.codeQuotaExhausted(admin, String(bucket), now);
  }

  private async adminOf(telegramId: bigint): Promise<AdminUser | null> {
    try {
      return await this.admins.findByTelegramId(telegramId);
    } catch {
      return null; // the alert still goes, with the masked id only
    }
  }
}
