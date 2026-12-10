import { Injectable } from '@nestjs/common';
import type { Db } from '../../../infra/prisma/db';
import { LoginRequestRepository, type LoginRequestKind } from '../../auth/login-request.repository';

/**
 * The web login's repository, scoped to `LoginRequest.kind = 'ADMIN'`: every claim, deny,
 * attempt, release and code count of the admin panel sees admin rows only, and the web login
 * never sees them.
 */
@Injectable()
export class AdminLoginRequestRepository extends LoginRequestRepository {
  protected override readonly kind: LoginRequestKind = 'ADMIN';

  /**
   * Every open admin login request of this Telegram id (PENDING or CODE_SENT) -> EXPIRED, inside
   * the deactivation's transaction, so a code sent before it can never be used. Admin rows only:
   * the same person's web-store login requests are not touched. Returns how many expired.
   */
  async expireOpenOf(telegramId: bigint, db: Db): Promise<number> {
    const { count } = await db.loginRequest.updateMany({
      where: { kind: this.kind, telegramId, status: { in: ['PENDING', 'CODE_SENT'] } },
      data: { status: 'EXPIRED' },
    });
    return count;
  }

  /**
   * The start cap (K15): counts the open admin links (PENDING, unexpired) and, at `max` or more,
   * expires the oldest ones so that one more fits. Count and eviction run in one transaction under
   * a constant advisory lock, so parallel starts never evict twice for the same room. The new row
   * itself is created after this, outside the lock: parallel starts may overshoot the cap by the
   * number in flight, never by more. Returns the open count seen and how many were expired.
   */
  makeRoomForOpen(now: Date, max: number): Promise<{ open: number; expired: number }> {
    return this.prisma.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('adm-login-start-cap', 0))`;
      const where = { kind: this.kind, status: 'PENDING', expiresAt: { gt: now } };
      const open = await tx.loginRequest.count({ where });
      if (open < max) return { open, expired: 0 };
      const oldest = await tx.loginRequest.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: open - max + 1,
        select: { id: true },
      });
      // Still PENDING in the WHERE: a link claimed by the bot meanwhile (CODE_SENT) is left alone.
      const { count: expired } = await tx.loginRequest.updateMany({
        where: { id: { in: oldest.map((row) => row.id) }, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      return { open, expired };
    });
  }

  /**
   * Deletes admin rows that expired before `before` and opened no session: never-claimed links
   * and dead codes (PENDING / CODE_SENT / EXPIRED). USED and DENIED rows stay: they are the
   * record behind a session and behind a "this was not me".
   */
  async deleteExpiredBefore(before: Date): Promise<number> {
    const { count } = await this.prisma.client.loginRequest.deleteMany({
      where: {
        kind: this.kind,
        expiresAt: { lt: before },
        status: { in: ['PENDING', 'CODE_SENT', 'EXPIRED'] },
        sessionFamilyId: null,
      },
    });
    return count;
  }
}
