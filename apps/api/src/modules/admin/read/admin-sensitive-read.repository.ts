import { Injectable } from '@nestjs/common';
import type { AdminAuditAction, AdminRole } from '@repo/shared';
import { PrismaService } from '../../../infra/prisma/prisma.service';

/** One sensitive read's AuditLog row (K15 A-3); `id` is the day's dedupe id. */
export interface SensitiveReadRow {
  readonly id: string;
  readonly adminId: string;
  readonly adminName: string;
  readonly adminRole: AdminRole;
  readonly action: Extract<AdminAuditAction, 'USER_PHONE_VIEW' | 'BANK_MESSAGE_RAW_VIEW'>;
  readonly targetType: 'User' | 'BankMessage';
  readonly targetId: string;
  readonly ip: string | null;
}

@Injectable()
export class AdminSensitiveReadRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Appends the row unless one with this id exists (the same admin, target and Tashkent day):
   * true only for the first read of the day, which is the one that alerts. AuditLog stays
   * append-only: an existing row is never touched.
   */
  async recordOnce(row: SensitiveReadRow): Promise<boolean> {
    const { count } = await this.prisma.client.auditLog.createMany({
      data: [
        {
          id: row.id,
          actorType: 'ADMIN',
          actorId: row.adminId,
          action: row.action,
          targetType: row.targetType,
          targetId: row.targetId,
          after: { adminName: row.adminName, adminRole: row.adminRole },
          ip: row.ip,
        },
      ],
      skipDuplicates: true,
    });
    return count === 1;
  }
}
