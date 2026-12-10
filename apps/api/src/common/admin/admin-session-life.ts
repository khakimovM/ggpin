import { ADMIN_SESSION_CLOCK_SKEW_SEC, ADMIN_SESSION_TTL_SEC } from '@repo/shared';

const MS = 1000;

/** The columns the absolute-life rule reads. */
export interface AdminSessionLifeRow {
  readonly revokedAt: Date | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
}

/** The instants the rule compares against, all from the caller's (injected) clock. */
function bounds(now: Date) {
  return {
    /** A session opened at or before this is past its 4 h (ADMIN_SESSION_TTL_SEC), whatever expiresAt says (SA F-1). */
    openedBy: new Date(now.getTime() - ADMIN_SESSION_TTL_SEC * MS),
    /** createdAt / lastUsedAt later than this is a forged future date, not clock skew (SA F-1a). */
    latest: new Date(now.getTime() + ADMIN_SESSION_CLOCK_SKEW_SEC * MS),
  };
}

/**
 * Not revoked and inside its absolute life: before expiresAt, under createdAt + TTL (4 h), and neither
 * createdAt nor lastUsedAt further in the future than the clock skew (a row dated 2099 would
 * otherwise keep createdAt + TTL ahead of now for decades). The ONE rule behind AdminGuard
 * (isSessionLive, plus idle), the in-transaction re-check (adminSessionOpen) and the live-session
 * counts (liveSessionWhere: adminSessionLifeWhere). The idle hour is not part of it on purpose.
 */
export function adminSessionWithinLife(row: AdminSessionLifeRow, now: Date): boolean {
  const { openedBy, latest } = bounds(now);
  return (
    row.revokedAt === null &&
    row.expiresAt.getTime() > now.getTime() &&
    row.createdAt.getTime() > openedBy.getTime() &&
    row.createdAt.getTime() <= latest.getTime() &&
    row.lastUsedAt.getTime() <= latest.getTime()
  );
}

/**
 * adminSessionWithinLife as a Prisma filter. `lastUsedAfter` adds the idle limit (strictly after);
 * the same column carries the skew bound, so both live in one object.
 */
export function adminSessionLifeWhere(now: Date, lastUsedAfter?: Date) {
  const { openedBy, latest } = bounds(now);
  return {
    revokedAt: null,
    expiresAt: { gt: now },
    createdAt: { gt: openedBy, lte: latest },
    lastUsedAt: lastUsedAfter === undefined ? { lte: latest } : { gt: lastUsedAfter, lte: latest },
  };
}
