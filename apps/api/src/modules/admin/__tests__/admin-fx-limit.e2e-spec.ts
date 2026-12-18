import { randomUUID } from 'node:crypto';
import {
  AdminFxGuardResponseSchema,
  AdminFxJumpLimitResponseSchema,
  type AdminFxGuardPair,
} from '@repo/shared';
import { useAdminE2e } from './admin-e2e.harness';
import { adminFxKit } from './admin-fx.e2e-kit';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// `POST /admin/fx/jump-limit` and `GET /admin/fx/guard` (docs/04 «Sozlamalar va kurs») on the real
// app and database: raising always takes the code, lowering does not; what the guard view shows
// is what the live sync compares with.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const fx = adminFxKit(t, kit);

describe('the live TON jump limit', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });
  const read = async (who: Session = owner) => {
    const res = await t.request('GET', '/api/v1/admin/fx/guard', t.spa({ cookie: who.cookie }));
    expect(res.statusCode).toBe(200);
    return AdminFxGuardResponseSchema.parse(dataOf(res));
  };
  const pairOf = async (pair: AdminFxGuardPair['pair']): Promise<AdminFxGuardPair> => {
    const found = (await read()).pairs.find((row) => row.pair === pair);
    if (found === undefined) throw new Error(`no ${pair}`);
    return found;
  };

  it('raising: the code, one row and one audit row under one id, one alert; a replay writes nothing', async () => {
    const start = { maxJumpBps: 2000, defaultBps: 2000, minBps: 500, maxBps: 3000, setAt: null };
    expect((await read()).jumpLimit).toEqual(start);
    const plain = await fx.setLimit(owner, { maxJumpBps: 3000 });
    expect(plain.statusCode).toBe(400);
    expect(errorOf(plain).details).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);
    expect(await fx.limits()).toEqual([]);

    const key = randomUUID();
    const body = { maxJumpBps: 3000, otp: await fx.limitCode(owner, 3000) };
    const res = await fx.setLimit(owner, body, key);
    const done = AdminFxJumpLimitResponseSchema.parse(dataOf(res));
    expect(done).toMatchObject({ maxJumpBps: 3000, previousBps: 2000, applied: true });
    const [row] = await fx.limits();
    expect(row).toMatchObject({ id: done.auditId, maxJumpBps: 3000 });
    const audit = await t.db().auditLog.findUniqueOrThrow({ where: { id: done.auditId ?? '' } });
    expect(audit).toMatchObject({
      actorType: 'ADMIN',
      actorId: owner.admin.id,
      action: 'FX_JUMP_LIMIT',
      targetType: 'FxJumpLimit',
      targetId: done.auditId,
      reason: fx.REASON,
      before: { maxJumpBps: 2000 },
      after: { maxJumpBps: 3000, previousBps: 2000, otpVerified: true, adminRole: 'OWNER' },
    });
    expect(await kit.alerts('adminAction', done.auditId ?? '')).toBe(1);

    const again = await fx.setLimit(owner, body, key);
    expect(dataOf(again)).toEqual({ ...done, applied: false });
    expect((await fx.setLimit(owner, { ...body, maxJumpBps: 2900 }, key)).statusCode).toBe(409);
    expect(await fx.limits()).toHaveLength(1);
    const shown = (await read()).jumpLimit;
    expect(shown).toMatchObject({ maxJumpBps: 3000, setAt: row?.createdAt.toISOString() });
  });

  it('lowering takes the reason only; the limit in force writes nothing', async () => {
    const lower = await fx.setLimit(owner, { maxJumpBps: 1500 });
    expect(dataOf(lower)).toMatchObject({ maxJumpBps: 1500, previousBps: 2000, applied: true });
    const same = await fx.setLimit(owner, { maxJumpBps: 1500 });
    const unchanged = { maxJumpBps: 1500, previousBps: 1500, auditId: null, applied: false };
    expect(dataOf(same)).toEqual(unchanged);
    // Back up to the default is a raise as well.
    expect((await fx.setLimit(owner, { maxJumpBps: 2000 })).statusCode).toBe(400);
    expect(await fx.limits()).toHaveLength(1);
  });

  it('outside 5-30%, not a whole number, or no reason: 400 and nothing written', async () => {
    for (const body of [
      ...[499, 3001, 1500.5, '1500', null].map((maxJumpBps) => ({ maxJumpBps })),
      { maxJumpBps: 1500, reason: '' },
      { maxJumpBps: 1500, pair: 'USDT_UZS' },
    ]) {
      expect((await fx.setLimit(owner, body)).statusCode).toBe(400);
    }
    expect(await fx.limits()).toEqual([]);
  });

  it('OPERATOR sees the guard but cannot write; SUPPORT gets 404 for both', async () => {
    const operator = await kit.session('OPERATOR');
    const support = await kit.session('SUPPORT');
    const shown = (await read(operator)).pairs.map((row) => row.pair);
    expect([...shown].sort()).toEqual(['TON_USDT', 'USDT_UZS']);
    const hidden = t.request('GET', '/api/v1/admin/fx/guard', t.spa({ cookie: support.cookie }));
    expect((await hidden).statusCode).toBe(404);
    for (const who of [operator, support]) {
      expect((await fx.setLimit(who, { maxJumpBps: 1500 })).statusCode).toBe(404);
      const ask = { action: 'fx.jumpLimit', maxJumpBps: 2500 };
      expect((await kit.post(who, 'confirmations', ask, null)).statusCode).toBe(404);
    }
    expect(await fx.limits()).toEqual([]);
  });

  it('the code fits one new limit, from one old limit, once', async () => {
    const otp = await fx.limitCode(owner, 2500);
    expect((await fx.setLimit(owner, { maxJumpBps: 3000, otp })).statusCode).toBe(422);
    // The limit went down after the code was sent: 15 -> 25% is not what it confirmed.
    expect((await fx.setLimit(owner, { maxJumpBps: 1500 })).statusCode).toBe(200);
    expect((await fx.setLimit(owner, { maxJumpBps: 2500, otp })).statusCode).toBe(422);
    expect(await fx.limits()).toHaveLength(1);

    const fresh = await fx.limitCode(owner, 2500);
    expect((await fx.setLimit(owner, { maxJumpBps: 2500, otp: fresh })).statusCode).toBe(200);
    expect((await fx.setLimit(owner, { maxJumpBps: 2500, otp: fresh })).statusCode).toBe(422);
    expect(await fx.limits()).toHaveLength(2);
  });

  it('two raises at once from one limit: one saves, the other needs a new code', async () => {
    const rival = await kit.session('OWNER');
    const [a, b] = [await fx.limitCode(owner, 2500), await fx.limitCode(rival, 3000)];
    const answers = await Promise.all([
      fx.setLimit(owner, { maxJumpBps: 2500, otp: a }),
      fx.setLimit(rival, { maxJumpBps: 3000, otp: b }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 422]);
    expect(await fx.limits()).toHaveLength(1);

    const key = randomUUID();
    const body = { maxJumpBps: 1000 };
    await Promise.all([fx.setLimit(owner, body, key), fx.setLimit(owner, body, key)]);
    expect(dataOf(await fx.setLimit(owner, body, key))).toMatchObject({ applied: false });
    expect(await fx.limits()).toHaveLength(2);
  });

  it('the view: the window’s extremes, then only what follows the owner’s rate, and what is accepted', async () => {
    await fx.seedLive('1.5');
    const before = await fx.seedLive('2');
    const free = await pairOf('TON_USDT');
    // Other suites' rows may be in the window; ours are inside what is shown.
    expect(Number(free.anchors?.low)).toBeLessThanOrEqual(1.5);
    expect(Number(free.anchors?.high)).toBeGreaterThanOrEqual(2);
    expect(free.anchors?.ownerAt).toBeNull();
    expect(free).toMatchObject({ maxJumpBps: 2000, downsideBps: null });

    // The database stamps live rows; this one takes the same clock (the test host's may differ).
    const createdAt = new Date(before.createdAt.getTime() + 1);
    const own = await t.db().fxRate.create({
      data: { pair: 'TON_USDT', rate: '3', source: 'manual', createdAt },
    });
    const live = await fx.seedLive('3.3');
    const after = await pairOf('TON_USDT');
    const ownerAt = own.createdAt.toISOString();
    expect(after.anchors).toEqual({ low: '3', high: '3.3', ownerAt });
    expect(after.current).toMatchObject({ id: live.id, rate: '3.3' });
    expect(Number(after.accepts?.low)).toBeCloseTo(2.64, 6);
    expect(Number(after.accepts?.high)).toBeCloseTo(3.6, 6);

    expect((await fx.setLimit(owner, { maxJumpBps: 500 })).statusCode).toBe(200);
    // 5% of both 3 and 3.3: [2.85, 3.15] and [3.135, 3.465] overlap in [3.135, 3.15].
    const narrow = await pairOf('TON_USDT');
    expect(narrow).toMatchObject({ maxJumpBps: 500 });
    expect(Number(narrow.accepts?.low)).toBeCloseTo(3.135, 6);
    expect(Number(narrow.accepts?.high)).toBeCloseTo(3.15, 6);
    // 3 and 3.4 are more than 10% apart: no rate is within 5% of both.
    await fx.seedLive('3.4');
    const none = await pairOf('TON_USDT');
    expect(none.anchors).toMatchObject({ low: '3', high: '3.4' });
    expect(none.accepts).toBeNull();
    expect(await pairOf('USDT_UZS')).toMatchObject({ maxJumpBps: 1000, downsideBps: 300 });
  });
});
