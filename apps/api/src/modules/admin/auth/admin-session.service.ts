import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AdminSession, AdminUser } from '@repo/db';
import { ADMIN_SESSION_IDLE_SEC, ADMIN_SESSION_TTL_SEC } from '@repo/shared';
import { adminSessionWithinLife } from '../../../common/admin/admin-session-life';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import type { Db } from '../../../infra/prisma/db';
import { maskIp, truncateUserAgent } from '../../auth/mask-ip';
import { mayUsePanel } from '../admins/admin-allowlist';
import { AdminUsersRepository } from '../admins/admin-users.repository';
import type { AdminPrincipal } from '../common/admin-request';
import { AdminSessionRepository } from './admin-session.repository';
import { AdminSessionWatch } from './admin-session-watch';

const MS = 1000;
/** `lastUsedAt` is written at most once per this many ms per session. */
export const ADMIN_TOUCH_EVERY_MS = 60_000;
// Tokens we issue are exactly 43 base64url characters (256 bits); anything else is not ours and
// never reaches the database.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Longest stored User-Agent (p9 S10a): a hostile header cannot bloat the AdminSession table. */
export const ADMIN_USER_AGENT_MAX_CHARS = 512;

// C0 and C1 control characters (SA-5): never stored, so the panel never shows a line break,
// an escape sequence or a terminal control code taken from a request header.
const isControlChar = (code: number): boolean => code <= 0x1f || (code >= 0x7f && code <= 0x9f);

function withoutControlChars(text: string): string {
  let kept = '';
  for (const char of text) if (!isControlChar(char.charCodeAt(0))) kept += char;
  return kept;
}

/**
 * The User-Agent as AdminSession keeps it: control characters removed, then the shared
 * truncateUserAgent at 512 chars (absent or nothing left -> null). HTTP header values reach us
 * as latin-1 strings (one UTF-16 unit per byte), so slicing never splits a character.
 */
export function storedAdminUserAgent(userAgent: string | null | undefined): string | null {
  return truncateUserAgent(
    userAgent === null || userAgent === undefined ? userAgent : withoutControlChars(userAgent),
    ADMIN_USER_AGENT_MAX_CHARS,
  );
}

/** The cookie value: 256 random bits. */
export function newAdminToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What the database keeps instead of the token (docs/04 «Sessiya»): sha256, hex. */
export function hashAdminToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Inside its absolute life (adminSessionWithinLife: not revoked, before expiresAt and
 * createdAt + 4 h, no date past the clock skew; SA F-1 / F-1a) and used within the idle limit.
 */
export function isSessionLive(
  row: Pick<AdminSession, 'revokedAt' | 'expiresAt' | 'lastUsedAt' | 'createdAt'>,
  now: Date,
): boolean {
  if (!adminSessionWithinLife(row, now)) return false;
  return row.lastUsedAt.getTime() + ADMIN_SESSION_IDLE_SEC * MS > now.getTime();
}

function idleExpiry(expiresAt: Date, lastUsedAt: Date): Date {
  const idle = lastUsedAt.getTime() + ADMIN_SESSION_IDLE_SEC * MS;
  return new Date(Math.min(expiresAt.getTime(), idle));
}

export interface OpenedSession {
  readonly sessionId: string;
  readonly token: string;
  readonly expiresAt: Date;
}

/** The request presenting the cookie (the address AuditLog keeps, the raw User-Agent header). */
export interface AdminSessionClient {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

/** How the bot's "this was not me" under a new-login message ended. */
export type BotSessionEnd = 'ended' | 'alreadyEnded';

@Injectable()
export class AdminSessionService {
  private readonly logger = new Logger('Security');

  constructor(
    private readonly repo: AdminSessionRepository,
    private readonly admins: AdminUsersRepository,
    private readonly watch: AdminSessionWatch,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'ADMIN_TELEGRAM_IDS'>,
  ) {}

  /**
   * For AdminGuard, on every request. null for every refusal alike (unknown token, revoked,
   * expired, idle, inactive admin, Telegram id no longer allowlisted): the caller answers 404.
   * The admin row comes with the session from the same read, so role and isActive are current.
   * K15 A-2: the session is bound to its login User-Agent (another one ends it, audited, owners
   * told) and watched for a new network (owners and the admin told, the session stays).
   */
  async authenticate(
    token: string,
    now: Date,
    client: AdminSessionClient,
  ): Promise<AdminPrincipal | null> {
    if (!TOKEN_SHAPE.test(token)) return null;
    const row = await this.repo.findByTokenHash(hashAdminToken(token));
    if (row === null || !isSessionLive(row, now)) return null;
    if (!mayUsePanel(this.config, row.admin)) return null;
    if (this.watch.userAgentChanged(row, storedAdminUserAgent(client.userAgent))) {
      // Only the first request that ends it alerts; a parallel one finds it already revoked.
      const ended = await this.endInTransaction(row.id, row.adminId, now, 'userAgentChanged');
      if (ended === 'ended') await this.watch.uaChanged(row, client, now);
      return null;
    }
    await this.watch.checkAddress(row, client, now);

    let lastUsedAt = row.lastUsedAt;
    const staleBefore = new Date(now.getTime() - ADMIN_TOUCH_EVERY_MS);
    if (lastUsedAt.getTime() < staleBefore.getTime()) {
      await this.repo.touch(row.id, now, staleBefore);
      lastUsedAt = now;
    }
    return {
      sessionId: row.id,
      admin: row.admin,
      expiresAt: row.expiresAt,
      idleExpiresAt: idleExpiry(row.expiresAt, lastUsedAt),
    };
  }

  /** A new session inside the caller's (login) transaction; only the token's hash is stored. */
  async open(
    tx: Db,
    admin: AdminUser,
    client: { readonly ip: string | null; readonly userAgent: string | null },
    now: Date,
  ): Promise<OpenedSession> {
    const token = newAdminToken();
    const expiresAt = new Date(now.getTime() + ADMIN_SESSION_TTL_SEC * MS);
    // After the caller's FOR SHARE on the admin row (lockForLogin): a panel revoke of this admin
    // waits for this commit and then ends the session opened here too (CR-2 / SA L-1).
    await this.repo.lockAdminSessions(tx, admin.id);
    const sessionId = await this.repo.create(tx, {
      adminId: admin.id,
      tokenHash: hashAdminToken(token),
      ipMasked: maskIp(client.ip),
      userAgent: storedAdminUserAgent(client.userAgent),
      now,
      expiresAt,
    });
    return { sessionId, token, expiresAt };
  }

  /** Ends the caller's session and audits it (ADMIN_LOGOUT), in one transaction. */
  async logout(principal: AdminPrincipal, ip: string | null, now: Date): Promise<void> {
    await this.admins.transaction(async (tx) => {
      // Already ended by a parallel logout or a revoke: nothing to audit twice.
      if (!(await this.repo.revoke(tx, principal.sessionId, now))) return;
      await this.admins.createAudit(tx, {
        actorType: 'ADMIN',
        actorId: principal.admin.id,
        action: 'ADMIN_LOGOUT',
        targetType: 'AdminSession',
        targetId: principal.sessionId,
        before: null,
        after: { revokedSessions: 1 },
        reason: null,
        ip,
      });
    });
  }

  /**
   * FOR THE BOT: "this was not me" under the new-login message. Acts only for the Telegram
   * account the session belongs to; anything else (unknown id, another account) is
   * `alreadyEnded`, which tells a prober nothing. Audited as ADMIN_SESSION_REVOKE by that admin.
   */
  async endFromBot(sessionId: string, telegramId: bigint, now: Date): Promise<BotSessionEnd> {
    const session = await this.repo.findById(sessionId);
    if (session?.admin.telegramId !== telegramId) return 'alreadyEnded';
    return this.endInTransaction(session.id, session.adminId, now, 'bot');
  }

  /** Ends a session the deny of its login request points at (same account checked by the caller). */
  async endForDeniedLogin(sessionId: string, telegramId: bigint, now: Date, tx: Db) {
    const session = await this.repo.findById(sessionId, tx);
    if (session?.admin.telegramId !== telegramId) return false;
    return this.revokeAndAudit(tx, session.id, session.adminId, now, 'botDeny');
  }

  private endInTransaction(
    sessionId: string,
    adminId: string,
    now: Date,
    source: string,
  ): Promise<BotSessionEnd> {
    return this.admins.transaction(async (tx) =>
      (await this.revokeAndAudit(tx, sessionId, adminId, now, source)) ? 'ended' : 'alreadyEnded',
    );
  }

  private async revokeAndAudit(
    tx: Db,
    sessionId: string,
    adminId: string,
    now: Date,
    source: string,
  ): Promise<boolean> {
    if (!(await this.repo.revoke(tx, sessionId, now))) return false;
    await this.admins.createAudit(tx, {
      actorType: 'ADMIN',
      actorId: adminId,
      action: 'ADMIN_SESSION_REVOKE',
      targetType: 'AdminSession',
      targetId: sessionId,
      before: null,
      after: { revokedSessions: 1, source },
      reason: null,
      ip: null,
    });
    this.logger.warn(`security event=ADMIN_SESSION_ENDED source=${source} sessionId=${sessionId}`);
    return true;
  }
}
