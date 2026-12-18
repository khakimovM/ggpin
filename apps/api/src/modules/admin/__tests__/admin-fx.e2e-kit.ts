import { randomUUID } from 'node:crypto';
import { LIVE_FX_SOURCES, MANUAL_FX_SOURCE, type AdminKeyedWritePermission } from '@repo/shared';
import type { AdminE2e, Res } from './admin-e2e.api';
import type { LiveBuilder } from './admin-write-void.e2e-live';
import type { adminWriteKit, Session } from './admin-write.e2e-kit';

// Rows of the FX write suites on the shared *_test database: owner (`manual`) rates with what was
// derived from them, the live TON rates a suite seeds, and the jump limits. All of them are removed
// around every test (and at the end), so no other suite prices from them.

export const MINUTE = 60_000;
const REASON = 'Bozor kursi tekshirildi';

type Db = ReturnType<AdminE2e['db']>;

export async function clearFx(db: Db, live: readonly string[] = []): Promise<void> {
  const rows = await db.fxRate.findMany({
    where: { OR: [{ source: MANUAL_FX_SOURCE }, { id: { in: [...live] } }] },
    select: { id: true },
  });
  for (const { id } of rows) {
    await db.fxRate.deleteMany({ where: { pair: 'TON_UZS', source: { contains: id } } });
  }
  await db.fxRate.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
  await db.fxJumpLimit.deleteMany({});
}

export function adminFxKit(t: AdminE2e, kit: ReturnType<typeof adminWriteKit>) {
  const live: string[] = [];
  beforeEach(() => clearFx(t.db(), live));
  t.onClose(() => clearFx(t.db(), live));

  const seed = (pair: string, rate: string, agoMs: number) =>
    t.db().fxRate.create({
      data: { pair, rate, source: MANUAL_FX_SOURCE, createdAt: new Date(Date.now() - agoMs) },
    });
  /** A live rate (TON unless named) as the worker's sync writes it: the database stamps it now. */
  const seedLive = async (rate: string, pair: 'TON_USDT' | 'USDT_UZS' = 'TON_USDT') => {
    const row = await t.db().fxRate.create({
      data: { pair, rate, source: LIVE_FX_SOURCES[pair] },
    });
    live.push(row.id);
    return row;
  };
  const setRate = (who: Session, body: object, key: string = randomUUID()): Promise<Res> =>
    kit.post(who, 'fx', { reason: REASON, ...body }, key);
  const setLimit = (who: Session, body: object, key: string = randomUUID()): Promise<Res> =>
    kit.post(who, 'fx/jump-limit', { reason: REASON, ...body }, key);
  const rateCode = (who: Session, pair: 'TON_USDT' | 'USDT_UZS', rate: string) =>
    kit.code(who, { action: 'fx.set', pair, rate });
  const limitCode = (who: Session, maxJumpBps: number) =>
    kit.code(who, { action: 'fx.jumpLimit', maxJumpBps });
  const manual = () =>
    t.db().fxRate.findMany({
      where: { source: MANUAL_FX_SOURCE },
      orderBy: { createdAt: 'asc' },
    });
  const limits = () => t.db().fxJumpLimit.findMany({ orderBy: { createdAt: 'asc' } });
  return { REASON, seed, seedLive, setRate, setLimit, rateCode, limitCode, manual, limits };
}

/** The void table's live calls of the two FX writes: each starts from a clean rate history. */
export function voidFxCalls(
  t: AdminE2e,
  kit: ReturnType<typeof adminWriteKit>,
): Partial<Record<AdminKeyedWritePermission, LiveBuilder>> {
  const db = () => t.db();
  t.onClose(() => clearFx(db()));
  const extra = async () => ({
    rates: await db().fxRate.count({ where: { source: MANUAL_FX_SOURCE } }),
    limits: await db().fxJumpLimit.count(),
  });
  return {
    'fx.set': async (who) => {
      await clearFx(db());
      const rate = { pair: 'TON_USDT', rate: '3.1' } as const;
      const otp = await kit.code(who, { action: 'fx.set', ...rate });
      const body = { ...rate, confirmRate: rate.rate, reason: REASON, otp };
      return { targets: {}, body, extra };
    },
    'fx.jumpLimit': async (who) => {
      await clearFx(db());
      const otp = await kit.code(who, { action: 'fx.jumpLimit', maxJumpBps: 2500 });
      return { targets: {}, body: { maxJumpBps: 2500, reason: REASON, otp }, extra };
    },
  };
}
