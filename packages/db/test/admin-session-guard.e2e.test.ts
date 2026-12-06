import { beforeEach, describe, expect, it } from 'vitest';
import { expectCheck, expectGuard } from './check-helpers';
import { db } from './client';
import { createAdmin } from './order-admins';

// Migration 20261130180000_p9_admin_session_guard (Migratsiya 14, SA F-1):
// AdminSession_lifetime_check and the AdminSession_guard trigger.

const T0 = new Date('2026-11-30T10:00:00.000Z');
const plus = (sec: number) => new Date(T0.getTime() + sec * 1000);
const HOUR = 3600;

let adminId = '';
let counter = 0;

const session = (over: { expiresAt?: Date; lastUsedAt?: Date; revokedAt?: Date | null } = {}) =>
  db.adminSession.create({
    data: {
      adminId,
      tokenHash: `hash-${++counter}`,
      createdAt: T0,
      lastUsedAt: over.lastUsedAt ?? T0,
      expiresAt: over.expiresAt ?? plus(8 * HOUR),
      revokedAt: over.revokedAt ?? null,
    },
  });

beforeEach(async () => {
  adminId = (await createAdmin('OWNER')).id;
});

describe('AdminSession_lifetime_check', () => {
  it('accepts the login the api writes: 8 h absolute, lastUsedAt = createdAt', async () => {
    const row = await session();
    expect(row.expiresAt).toEqual(plus(8 * HOUR));
  });

  it('accepts a shorter life (a past clock writes createdAt, not now())', async () => {
    await session({ expiresAt: plus(HOUR) });
    await db.adminSession.create({
      data: {
        adminId,
        tokenHash: 'hash-old-clock',
        createdAt: new Date('2020-01-01T00:00:00Z'),
        lastUsedAt: new Date('2020-01-01T00:00:00Z'),
        expiresAt: new Date('2020-01-01T08:00:00Z'),
      },
    });
  });

  it('rejects a life longer than 8 h and a lastUsedAt before the login', async () => {
    await expectCheck(session({ expiresAt: plus(8 * HOUR + 1) }), 'AdminSession_lifetime_check');
    await expectCheck(session({ lastUsedAt: plus(-1) }), 'AdminSession_lifetime_check');
  });

  // F-1b: a session is never "used" after it expired, on insert or on a touch.
  it('rejects a lastUsedAt after expiresAt (23514)', async () => {
    await expectCheck(
      session({ expiresAt: plus(HOUR), lastUsedAt: plus(HOUR + 1) }),
      'AdminSession_lifetime_check',
    );
    const { id } = await session({ expiresAt: plus(HOUR) });
    const error: unknown = await db.adminSession
      .update({ where: { id }, data: { lastUsedAt: plus(HOUR + 1) } })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(String(error)).toContain('23514');
    expect(String(error)).toContain('AdminSession_lifetime_check');
  });

  it('is validated, with exactly the planned definition', async () => {
    const rows = await db.$queryRaw<{ validated: boolean; def: string }[]>`
      SELECT convalidated AS validated, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conname = 'AdminSession_lifetime_check' AND conrelid = '"AdminSession"'::regclass`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.validated).toBe(true);
    expect(rows[0]?.def).toBe(
      `CHECK ((("expiresAt" <= ("createdAt" + '08:00:00'::interval)) AND ("lastUsedAt" >= "createdAt") AND ("lastUsedAt" <= "expiresAt")))`,
    );
  });
});

describe('AdminSession_guard', () => {
  it('rejects a session created revoked', async () => {
    await expectGuard(session({ revokedAt: T0 }), 'cannot be created revoked');
  });

  // F-1a / M-1: a forged future login date is refused past 10 minutes ahead of the database
  // clock (Node and Docker clocks differ by seconds: the probes stay minutes off the edge).
  it('rejects a createdAt more than 10 minutes ahead of the database clock, accepts one inside', async () => {
    const ahead = (sec: number) => new Date(Date.now() + sec * 1000);
    const at = (start: Date) =>
      db.adminSession.create({
        data: {
          adminId,
          tokenHash: `hash-ahead-${++counter}`,
          createdAt: start,
          lastUsedAt: start,
          expiresAt: new Date(start.getTime() + 8 * HOUR * 1000),
        },
      });
    const refused = 'more than 10 minutes ahead';
    await expectGuard(at(new Date('2099-01-01T00:00:00Z')), refused);
    await expectGuard(at(ahead(2 * 24 * HOUR)), refused);
    await expectGuard(at(ahead(HOUR)), refused);
    await expectGuard(at(ahead(15 * 60)), refused);
    await at(ahead(5 * 60));
    await at(ahead(0));
  });

  it('allows the api paths: touch forward, revoke once, then only updatedAt', async () => {
    const { id } = await session();
    await db.adminSession.update({ where: { id }, data: { lastUsedAt: plus(60) } });
    await db.adminSession.update({ where: { id }, data: { lastUsedAt: plus(60) } });
    const revoked = await db.adminSession.update({ where: { id }, data: { revokedAt: plus(120) } });
    expect(revoked.revokedAt).toEqual(plus(120));
    // Prisma bumps updatedAt on every update; a no-op write of an ended session still passes.
    await db.adminSession.update({ where: { id }, data: { updatedAt: plus(130) } });
  });

  it('lastUsedAt never moves back', async () => {
    const { id } = await session({ lastUsedAt: plus(600) });
    await expectGuard(
      db.adminSession.update({ where: { id }, data: { lastUsedAt: plus(300) } }),
      'lastUsedAt may only move forward',
    );
  });

  it('a revoked session is frozen: no un-revoke, no new revokedAt, no touch', async () => {
    const { id } = await session();
    await db.adminSession.update({ where: { id }, data: { revokedAt: plus(60) } });
    const frozen = 'revokedAt and lastUsedAt are frozen';
    await expectGuard(db.adminSession.update({ where: { id }, data: { revokedAt: null } }), frozen);
    await expectGuard(
      db.adminSession.update({ where: { id }, data: { revokedAt: plus(90) } }),
      frozen,
    );
    await expectGuard(
      db.adminSession.update({ where: { id }, data: { lastUsedAt: plus(90) } }),
      frozen,
    );
  });

  it.each([
    ['expiresAt', { expiresAt: plus(HOUR) }],
    ['tokenHash', { tokenHash: 'hash-swapped' }],
    ['createdAt', { createdAt: plus(-60) }],
    ['ip', { ip: '10.0.0.x' }],
    ['userAgent', { userAgent: 'other' }],
  ])('%s is immutable', async (_column, data) => {
    const { id } = await session();
    await expectGuard(db.adminSession.update({ where: { id }, data }), 'are immutable');
  });

  it('adminId is immutable', async () => {
    const other = await createAdmin('OPERATOR');
    const { id } = await session();
    await expectGuard(
      db.adminSession.update({ where: { id }, data: { adminId: other.id } }),
      'are immutable',
    );
  });
});
