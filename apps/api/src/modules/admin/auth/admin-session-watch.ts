import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { AdminUser } from '@repo/db';
import { ADMIN_SESSION_TTL_SEC } from '@repo/shared';
import { RedisService } from '../../../infra/redis/redis.service';
import { maskIp } from '../../auth/mask-ip';
import { AdminSecurityAlertsService, type AlertClient } from './admin-security-alerts.service';

/** The session columns the watch compares with the request (both written at login). */
export interface WatchedSession {
  readonly id: string;
  /** maskIp of the login address (IPv4 /24, IPv6 /48); null when it had none. */
  readonly ip: string | null;
  /** storedAdminUserAgent of the login User-Agent. */
  readonly userAgent: string | null;
  readonly admin: AdminUser;
}

const newIpKey = (sessionId: string, prefix: string): string =>
  `adm:session-ip:${sessionId}:${createHash('sha256').update(prefix).digest('hex').slice(0, 16)}`;

/**
 * What a session request says about who holds the cookie (K15 A-2, 2026-12-10):
 *   - another network than the login's (the masked /24 or /48 differs): the session stays (mobile
 *     networks move), the owners and the admin are told, once per session and new prefix (a Redis
 *     SET NX gate, then the outbox job id);
 *   - another User-Agent than the login's: the caller ends the session (a cookie copied to another
 *     browser or tool) and the owners are told.
 */
@Injectable()
export class AdminSessionWatch {
  private readonly logger = new Logger('Security');

  constructor(
    private readonly redis: RedisService,
    private readonly alerts: AdminSecurityAlertsService,
  ) {}

  /** The login User-Agent and this request's, both in their stored form. */
  userAgentChanged(session: WatchedSession, requestUserAgent: string | null): boolean {
    return session.userAgent !== requestUserAgent;
  }

  async uaChanged(session: WatchedSession, client: AlertClient, now: Date): Promise<void> {
    this.logger.warn(`security event=ADMIN_SESSION_UA_CHANGED sessionId=${session.id}`);
    await this.alerts.sessionUaChanged(session.id, session.admin, session.userAgent, client, now);
  }

  /** Never throws: a lost alert is logged, the request goes on. */
  async checkAddress(session: WatchedSession, client: AlertClient, now: Date): Promise<void> {
    const prefix = maskIp(client.ip);
    if (session.ip === null || prefix === null || prefix === session.ip) return;
    try {
      const first = await this.redis.client.set(
        newIpKey(session.id, prefix),
        '1',
        'EX',
        ADMIN_SESSION_TTL_SEC,
        'NX',
      );
      if (first !== 'OK') return;
    } catch (error) {
      // Without the gate the job id still dedupes; go on rather than lose the alert.
      this.logger.warn(`admin new-ip gate: ${error instanceof Error ? error.name : 'unknown'}`);
    }
    this.logger.warn(`security event=ADMIN_SESSION_NEW_IP sessionId=${session.id}`);
    await this.alerts.sessionNewIp(session.id, session.admin, session.ip, client, now);
  }
}
