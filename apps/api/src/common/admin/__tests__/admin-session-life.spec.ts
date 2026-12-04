import { ADMIN_SESSION_CLOCK_SKEW_SEC, ADMIN_SESSION_TTL_SEC } from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import {
  adminSessionLifeWhere,
  adminSessionWithinLife,
  type AdminSessionLifeRow,
} from '../admin-session-life';
import { adminSessionOpen } from '../audit-actor.repository';

// SA F-1 / F-1a and CR #2: one absolute-life rule for AdminGuard, the in-transaction re-check and
// the live-session counts. A forged future createdAt (2099) must never make a session live.

const NOW = new Date('2026-11-30T12:00:00.000Z');
const at = (sec: number) => new Date(NOW.getTime() + sec * 1000);
const FORGED = new Date('2099-01-01T00:00:00.000Z');

const row: AdminSessionLifeRow = {
  revokedAt: null,
  createdAt: NOW,
  lastUsedAt: NOW,
  expiresAt: at(ADMIN_SESSION_TTL_SEC),
};

describe('adminSessionWithinLife', () => {
  it('live inside the 8 h, dead at expiresAt, at createdAt + 8 h and when revoked', () => {
    expect(adminSessionWithinLife(row, NOW)).toBe(true);
    expect(adminSessionWithinLife(row, at(ADMIN_SESSION_TTL_SEC))).toBe(false);
    const stretched = { ...row, expiresAt: at(10 * ADMIN_SESSION_TTL_SEC) };
    expect(adminSessionWithinLife(stretched, at(ADMIN_SESSION_TTL_SEC - 1))).toBe(true);
    expect(adminSessionWithinLife(stretched, at(ADMIN_SESSION_TTL_SEC))).toBe(false);
    expect(adminSessionWithinLife({ ...row, revokedAt: NOW }, NOW)).toBe(false);
  });

  it('a forged future createdAt or lastUsedAt is dead; inside the clock skew it is live', () => {
    const forged = { ...row, createdAt: FORGED, lastUsedAt: FORGED, expiresAt: FORGED };
    expect(adminSessionWithinLife(forged, NOW)).toBe(false);
    const past = at(ADMIN_SESSION_CLOCK_SKEW_SEC + 1);
    expect(adminSessionWithinLife({ ...row, createdAt: past, lastUsedAt: past }, NOW)).toBe(false);
    expect(adminSessionWithinLife({ ...row, lastUsedAt: past }, NOW)).toBe(false);
    const edge = at(ADMIN_SESSION_CLOCK_SKEW_SEC);
    expect(adminSessionWithinLife({ ...row, createdAt: edge, lastUsedAt: edge }, NOW)).toBe(true);
  });
});

describe('adminSessionLifeWhere (liveSessionWhere)', () => {
  it('bounds createdAt and lastUsedAt by the skew, createdAt by the 8 h, adds the idle bound', () => {
    const latest = at(ADMIN_SESSION_CLOCK_SKEW_SEC);
    expect(adminSessionLifeWhere(NOW)).toEqual({
      revokedAt: null,
      expiresAt: { gt: NOW },
      createdAt: { gt: at(-ADMIN_SESSION_TTL_SEC), lte: latest },
      lastUsedAt: { lte: latest },
    });
    expect(adminSessionLifeWhere(NOW, at(-3600)).lastUsedAt).toEqual({
      gt: at(-3600),
      lte: latest,
    });
  });
});

describe('adminSessionOpen (in-transaction re-check)', () => {
  const txOf = (found: (AdminSessionLifeRow & { adminId: string }) | null) =>
    ({ adminSession: { findUnique: () => Promise.resolve(found) } }) as unknown as Db;

  it('open for its own admin inside the life', async () => {
    expect(await adminSessionOpen(txOf({ ...row, adminId: 'a1' }), 's1', 'a1', NOW)).toBe(true);
    expect(await adminSessionOpen(txOf({ ...row, adminId: 'a2' }), 's1', 'a1', NOW)).toBe(false);
    expect(await adminSessionOpen(txOf(null), 's1', 'a1', NOW)).toBe(false);
  });

  it('a forged future createdAt is not open, nor one past createdAt + 8 h', async () => {
    const forged = {
      ...row,
      adminId: 'a1',
      createdAt: FORGED,
      lastUsedAt: FORGED,
      expiresAt: FORGED,
    };
    expect(await adminSessionOpen(txOf(forged), 's1', 'a1', NOW)).toBe(false);
    const stretched = { ...row, adminId: 'a1', expiresAt: at(10 * ADMIN_SESSION_TTL_SEC) };
    expect(await adminSessionOpen(txOf(stretched), 's1', 'a1', at(ADMIN_SESSION_TTL_SEC))).toBe(
      false,
    );
  });
});
