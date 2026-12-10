import { Injectable } from '@nestjs/common';
import { AdminReasonSchema, TelegramIdStringSchema } from '@repo/shared';
import { AppError } from '../../../common/exceptions/app-error';
import { actorAfter, checkedActor, type CardAdminActor } from '../../payments/card-admin.input';
import { ADMIN_LOGIN_FAILURE_LOCK, AdminLoginGuard } from '../auth/admin-login-guard';
import { parsed } from './admin-input';
import { AdminUsersRepository } from './admin-users.repository';

export interface AdminLoginUnlockInput {
  readonly telegramId: string;
  readonly reason: string;
  readonly actor: CardAdminActor;
}

export interface AdminLoginUnlockResult {
  readonly adminId: string;
  /** Wrong codes the cleared window held (0: there was nothing to clear). */
  readonly failures: number;
  /** The window had reached the lock (the admin could not sign in). */
  readonly wasLocked: boolean;
  /** The AuditLog row; null when there was nothing to clear (nothing written). */
  readonly auditId: string | null;
}

/**
 * The owner's recovery from an admin login lockout (K15 SA L-1): `admin:login-unlock` clears
 * the wrong-code window of an admin's Telegram id before it runs out by itself. Only an existing
 * admin account (unknown id: NOT_FOUND; the owner CLI is not an enumeration surface). The audit
 * row (actor CLI, ADMIN_UPDATE) and the Redis delete are in one transaction callback: the key is
 * dropped only after the row is written, and a Redis error rolls the row back, so the audit never
 * claims an unlock that did not happen. A commit failing after the delete leaves an unlock
 * without its row: the owner sees the error and re-runs (the re-run finds nothing to clear).
 */
@Injectable()
export class AdminLoginUnlockService {
  constructor(
    private readonly repo: AdminUsersRepository,
    private readonly guard: AdminLoginGuard,
  ) {}

  async unlock(input: AdminLoginUnlockInput): Promise<AdminLoginUnlockResult> {
    const telegramId = BigInt(
      parsed('telegramId', TelegramIdStringSchema.safeParse(input.telegramId)),
    );
    const reason = parsed('reason', AdminReasonSchema.safeParse(input.reason));
    const actor = checkedActor(input.actor);
    return this.repo.transaction(async (tx) => {
      const admin = await this.repo.findByTelegramId(telegramId, tx);
      if (admin === null) throw new AppError('NOT_FOUND');
      const seen = await this.guard.failureCount(telegramId);
      if (seen === 0) return { adminId: admin.id, failures: 0, wasLocked: false, auditId: null };
      const auditId = await this.repo.createAudit(tx, {
        actorType: 'CLI',
        actorId: null,
        action: 'ADMIN_UPDATE',
        targetType: 'AdminUser',
        targetId: admin.id,
        before: { loginFailures: seen },
        after: { loginFailures: 0, ...actorAfter(actor) },
        reason,
        ip: actor.ip,
      });
      // The count may have grown between the read and the delete: report what was dropped.
      const failures = Math.max(seen, await this.guard.clearFailures(telegramId));
      return {
        adminId: admin.id,
        failures,
        wasLocked: failures >= ADMIN_LOGIN_FAILURE_LOCK.max,
        auditId,
      };
    });
  }
}
