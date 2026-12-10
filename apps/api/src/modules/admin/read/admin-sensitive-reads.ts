import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { tashkentDayKey } from '@repo/shared';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { ReviewEffects } from '../../payments/review-effects';
import type { AdminPrincipal } from '../common/admin-request';
import {
  AdminSensitiveReadRepository,
  type SensitiveReadRow,
} from './admin-sensitive-read.repository';

type Kind = Pick<SensitiveReadRow, 'action' | 'targetType'>;

const PHONE: Kind = { action: 'USER_PHONE_VIEW', targetType: 'User' };
const BANK_RAW: Kind = { action: 'BANK_MESSAGE_RAW_VIEW', targetType: 'BankMessage' };

/**
 * The AuditLog id of one admin's sensitive read of one target on one Asia/Tashkent day: the same
 * read again that day finds the row and writes nothing, so the owners get one alert per admin,
 * target and day, not one per page refresh. `v` keeps it apart from the write-key ids (`a...`).
 */
export function sensitiveReadAuditId(
  action: string,
  adminId: string,
  targetId: string,
  now: Date,
): string {
  const day = tashkentDayKey(now);
  const digest = createHash('sha256')
    .update(`${action}|${adminId}|${targetId}|${day}`)
    .digest('hex');
  return `v${digest.slice(0, 31)}`;
}

/**
 * K15 A-3: reading a user's full phone (`users.phoneFull`) or a bank message's raw text
 * (`payments.bankMessageRaw`) is recorded in the audit log and announced to the owners through the
 * existing `adminAction` alert (durable: the notify queue, job id = the audit id), so a panel
 * session that was taken over and reads them is seen. The row is written BEFORE the answer leaves:
 * if it cannot be written the read fails (5xx), a sensitive read is never unrecorded. The alert is
 * queued on EVERY read with the same job id (the day's audit id): BullMQ keeps a finished notify job
 * NOTIFY_DEDUPE_SEC (30 days), so a repeat is a no-op and the owners get one message a day, while a
 * read after a Redis outage queues the alert the first read could not (ReviewEffects never throws).
 */
@Injectable()
export class AdminSensitiveReads {
  constructor(
    private readonly repo: AdminSensitiveReadRepository,
    private readonly effects: ReviewEffects,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  phoneShown(principal: AdminPrincipal, ip: string | null, userId: string): Promise<void> {
    return this.record(PHONE, principal, ip, userId);
  }

  bankRawShown(principal: AdminPrincipal, ip: string | null, messageId: string): Promise<void> {
    return this.record(BANK_RAW, principal, ip, messageId);
  }

  private async record(
    kind: Kind,
    principal: AdminPrincipal,
    ip: string | null,
    targetId: string,
  ): Promise<void> {
    const { admin } = principal;
    const id = sensitiveReadAuditId(kind.action, admin.id, targetId, this.clock.now());
    await this.repo.recordOnce({
      ...kind,
      id,
      adminId: admin.id,
      adminName: admin.name,
      adminRole: admin.role,
      targetId,
      ip,
    });
    await this.effects.adminAction(id);
  }
}
