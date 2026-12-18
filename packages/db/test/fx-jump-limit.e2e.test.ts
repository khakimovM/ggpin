import { describe, expect, it } from 'vitest';
import { fxAnchorReads, latestFxJumpLimit } from '../src/index';
import { expectCheck, expectGuard, expectPrismaCode } from './check-helpers';
import { db } from './client';
import { asRole, failure, type Tx } from './production-roles';

// FxJumpLimit (migration fx_jump_limit): the owner's 24 h jump limit of the live TON rate, with
// the privileges of the production roles (deploy/postgres/grants.sql, production-roles.ts).
let seq = 0;
const newId = (): string => `jump-${String(process.pid)}-${String(++seq)}`;

async function audit(
  tx: Pick<Tx, '$executeRaw'>,
  id: string,
  maxJumpBps: number,
  action = 'FX_JUMP_LIMIT',
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "AuditLog" ("id", "actorType", "actorId", "action", "targetType", "targetId", "after")
    VALUES (${id}, 'ADMIN', 'admin-1', ${action}, 'FxJumpLimit', ${id},
            jsonb_build_object('maxJumpBps', ${maxJumpBps}::int))`;
}

async function limit(
  tx: Pick<Tx, '$executeRaw'>,
  maxJumpBps: number,
  createdAt = '2020-01-01T00:00:00.000Z',
): Promise<string> {
  const id = newId();
  await audit(tx, id, maxJumpBps);
  await tx.$executeRaw`
    INSERT INTO "FxJumpLimit" ("id", "maxJumpBps", "createdAt")
    VALUES (${id}, ${maxJumpBps}, ${createdAt}::timestamp)`;
  return id;
}

describe('FxJumpLimit', () => {
  it('no row: null (the reader uses the default); then the last written row is in force', async () => {
    expect(await latestFxJumpLimit(db)).toBeNull();
    await limit(db, 3000);
    await limit(db, 500);
    expect((await latestFxJumpLimit(db))?.maxJumpBps).toBe(500);
  });

  it('refuses anything outside 500..3000 bps', async () => {
    for (const bad of [499, 3001, 0, -2000]) {
      await expectCheck(limit(db, bad), 'FxJumpLimit_maxJumpBps_check');
    }
  });

  it('is stamped by the database clock, strictly after the newest row', async () => {
    await limit(db, 1000, '2099-01-01T00:00:00.000Z');
    const first = await latestFxJumpLimit(db);
    expect(Math.abs((first?.createdAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    // Two rows of one statement's time still have an order.
    for (const bps of [1100, 1200, 1300]) await limit(db, bps);
    const rows = await db.fxJumpLimit.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.maxJumpBps)).toEqual([1000, 1100, 1200, 1300]);
    expect(new Set(rows.map((r) => r.createdAt.getTime())).size).toBe(4);
  });

  it('needs the audit row of its own id, and one audit row writes one limit', async () => {
    const orphan = db.fxJumpLimit.create({ data: { id: newId(), maxJumpBps: 1000 } });
    await expectGuard(orphan, 'has no FX_JUMP_LIMIT audit row');
    const id = await limit(db, 1000);
    await expectPrismaCode(db.fxJumpLimit.create({ data: { id, maxJumpBps: 1000 } }), 'P2002');
  });

  it('the audit row must be of this very change: its action and its new value', async () => {
    const write = async (value: number, action?: string) => {
      const id = newId();
      await audit(db, id, value, action);
      return db.fxJumpLimit.create({ data: { id, maxJumpBps: 3000 } });
    };
    await expectGuard(write(600), 'has no FX_JUMP_LIMIT audit row');
    await expectGuard(write(3000, 'FX_SET'), 'has no FX_JUMP_LIMIT audit row');
    await write(3000);
    expect(await db.fxJumpLimit.count()).toBe(1);
  });

  it('is append-only', async () => {
    await limit(db, 1000);
    await expectGuard(
      db.$executeRawUnsafe('UPDATE "FxJumpLimit" SET "maxJumpBps" = 3000'),
      'FxJumpLimit',
    );
  });
});

describe('FxJumpLimit under the production roles', () => {
  it('the api appends and reads; it may not change or delete a row, nor write "Setting"', async () => {
    const ok = await asRole('api', async (tx) => {
      await limit(tx, 2500);
      if ((await latestFxJumpLimit(tx))?.maxJumpBps !== 2500) throw new Error('not read back');
    });
    expect(failure(ok)).toBe('undefined');
    const tooFar = await asRole('api', (tx) => limit(tx, 3001));
    expect(failure(tooFar)).toContain('FxJumpLimit_maxJumpBps_check');
    for (const sql of [
      'UPDATE "FxJumpLimit" SET "maxJumpBps" = 600',
      'DELETE FROM "FxJumpLimit"',
      'UPDATE "Setting" SET "value" = \'1\'',
      'INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES (\'X\', \'1\', now())',
    ]) {
      const error = await asRole('api', (tx) => tx.$executeRawUnsafe(sql));
      expect(failure(error), sql).toMatch(/permission denied/);
    }
  });

  it('the worker only reads it; the bank feed sees nothing', async () => {
    await limit(db, 900);
    const read = await asRole('fulfillment', async (tx) => {
      if ((await latestFxJumpLimit(tx))?.maxJumpBps !== 900) throw new Error('not read');
    });
    expect(failure(read)).toBe('undefined');
    const id = newId();
    await audit(db, id, 3000);
    const write = await asRole(
      'fulfillment',
      (tx) => tx.$executeRaw`INSERT INTO "FxJumpLimit" ("id", "maxJumpBps") VALUES (${id}, 3000)`,
    );
    expect(failure(write)).toMatch(/permission denied/);
    const feed = await asRole('bankfeed', (tx) => latestFxJumpLimit(tx));
    expect(failure(feed)).toMatch(/permission denied/);
  });
});

describe('the anchor reads (worker sync and admin panel)', () => {
  it('the newest manual row and the lowest / highest row of one label, inside the window', async () => {
    const now = Date.now();
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);
    const rate = (value: string, source: string, minutesAgo: number) =>
      db.fxRate.create({
        data: { pair: 'TON_USDT', rate: value, source, createdAt: at(minutesAgo) },
      });
    for (const [value, minutes] of [
      ['9.5', 50], // numeric order, not text: '10.1' is the highest
      ['10.1', 40],
      ['9.9', 30],
      ['99', 300], // before the window
    ] as const) {
      await rate(value, 'simulator', minutes);
    }
    await rate('10', 'manual', 45);
    await rate('11', 'manual', 20);
    const reads = fxAnchorReads(db);
    const ends = await reads.extremes('TON_USDT', 'simulator', at(60), at(0));
    expect(ends.map((r) => r.rate)).toEqual(['10.1', '9.5']);
    expect((await reads.latestManual('TON_USDT', at(60), at(0)))?.rate).toBe('11');
    expect(await reads.latestManual('USDT_UZS', at(60), at(0))).toBeNull();
    const one = await reads.extremes('TON_USDT', 'simulator', at(35), at(0));
    expect(one.map((r) => r.rate)).toEqual(['9.9']);
  });
});
