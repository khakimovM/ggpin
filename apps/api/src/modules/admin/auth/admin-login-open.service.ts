import { Inject, Injectable } from '@nestjs/common';
import type { AdminUser } from '@repo/db';
import { AppError } from '../../../common/exceptions/app-error';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import { deviceLabel } from '../../auth/device-label';
import { maskIp } from '../../auth/mask-ip';
import { mayUsePanel } from '../admins/admin-allowlist';
import { AdminUsersRepository } from '../admins/admin-users.repository';
import { AdminLoginRequestRepository } from './admin-login-request.repository';
import { AdminSessionService, type OpenedSession } from './admin-session.service';

export interface AdminLoginOpenInput {
  /** The LoginRequest whose right code is being exchanged. */
  readonly loginRequestId: string;
  /** The AdminUser found (and checked) before the transaction. */
  readonly adminId: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly now: Date;
}

/**
 * The transaction half of AdminLoginService.verify (split out to keep both files short): a right
 * code becomes a session, its LoginRequest USED and linked, and the ADMIN_LOGIN audit row, all in
 * one transaction. Every refusal here is CODE_EXPIRED, like every other dead code.
 */
@Injectable()
export class AdminLoginOpener {
  constructor(
    private readonly requests: AdminLoginRequestRepository,
    private readonly admins: AdminUsersRepository,
    private readonly sessions: AdminSessionService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'ADMIN_TELEGRAM_IDS'>,
  ) {}

  open(input: AdminLoginOpenInput): Promise<{ session: OpenedSession; admin: AdminUser }> {
    const { now } = input;
    return this.requests.transaction(async (tx) => {
      // S2R-2: the AdminUser row again, under FOR SHARE. A deactivation (or role change) that
      // committed after the caller's read is seen here; one still running makes us wait for it;
      // one that starts later waits for this commit and then ends the session opened here.
      // I-2: FOR SHARE holds only while this transaction never writes the AdminUser row. If it
      // ever does (a lastLoginAt, say), lock with FOR NO KEY UPDATE instead: two parallel logins
      // would each hold the share lock and wait for the other to upgrade it, a deadlock.
      const locked = await this.admins.lockForLogin(tx, input.adminId);
      if (!mayUsePanel(this.config, locked)) throw new AppError('CODE_EXPIRED');
      // The guarded UPDATE is the gate: of several parallel correct codes exactly one gets here.
      if (!(await this.requests.markUsed(input.loginRequestId, now, tx))) {
        throw new AppError('CODE_EXPIRED');
      }
      const client = { ip: input.ip, userAgent: input.userAgent };
      const session = await this.sessions.open(tx, locked, client, now);
      if (!(await this.requests.linkSession(input.loginRequestId, session.sessionId, tx))) {
        throw new Error('admin login request lost its USED state inside the verify transaction');
      }
      await this.admins.createAudit(tx, {
        actorType: 'ADMIN',
        actorId: locked.id,
        action: 'ADMIN_LOGIN',
        targetType: 'AdminSession',
        targetId: session.sessionId,
        before: null,
        after: {
          role: locked.role,
          device: deviceLabel(input.userAgent),
          ipMasked: maskIp(input.ip),
          expiresAt: session.expiresAt.toISOString(),
        },
        reason: null,
        ip: input.ip,
      });
      return { session, admin: locked };
    });
  }
}
