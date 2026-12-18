import { randomUUID } from 'node:crypto';
import { AdminFxSetResponseSchema, MANUAL_FX_SOURCE, derivedFxSource } from '@repo/shared';
import { FxAdminRepository } from '../../fx-admin/fx-admin.repository';
import { planFx } from '../../fx-admin/fx-admin.plan';
import { useAdminE2e } from './admin-e2e.harness';
import { MINUTE, adminFxKit } from './admin-fx.e2e-kit';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// `POST /admin/fx` (docs/04 «Sozlamalar va kurs») on the real app and database: the owner CLI's
// fx:set from the panel. Roles, bounds, the one-minute interval, the code's binding and single
// use, the one audit row and alert, the replay and the races.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const fx = adminFxKit(t, kit);
const TON = { pair: 'TON_USDT', rate: '3.1' } as const;
const TYPED = { ...TON, confirmRate: TON.rate };

describe('POST /admin/fx', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });
  const fieldsOf = (res: Parameters<typeof errorOf>[0]) => errorOf(res).details;

  it('a flagged rate: re-typed, then the code; one rate, one audit row, one alert; a replay writes nothing', async () => {
    const other = await fx.seed('USDT_UZS', '12800', 5 * MINUTE);
    const untyped = await fx.setRate(owner, TON);
    expect(untyped.statusCode).toBe(400);
    expect(fieldsOf(untyped)).toEqual([{ path: 'confirmRate', code: 'RATE_MISMATCH' }]);
    const noCode = await fx.setRate(owner, TYPED);
    expect(fieldsOf(noCode)).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);
    expect(await fx.manual()).toHaveLength(1); // the seed only

    const key = randomUUID();
    const body = { ...TYPED, otp: await fx.rateCode(owner, TON.pair, TON.rate) };
    const res = await fx.setRate(owner, body, key);
    expect(res.statusCode).toBe(200);
    const done = AdminFxSetResponseSchema.parse(dataOf(res));
    expect(done).toMatchObject({
      applied: true,
      fxRate: { pair: 'TON_USDT', rate: '3.1', source: 'manual' },
      derived: { pair: 'TON_UZS', source: derivedFxSource(done.fxRate.id, other.id) },
    });
    const audit = await t.db().auditLog.findUniqueOrThrow({ where: { id: done.auditId } });
    expect(audit).toMatchObject({
      actorType: 'ADMIN',
      actorId: owner.admin.id,
      action: 'FX_SET',
      targetType: 'FxRate',
      targetId: done.fxRate.id,
      reason: fx.REASON,
      after: {
        pair: 'TON_USDT',
        rate: '3.1',
        derived: { id: done.derived?.id, rate: done.derived?.rate },
        flags: 'TON_USDT: no manual rate in 24 h; TON_UZS: no manual rate in 24 h',
        otpVerified: true,
        adminRole: 'OWNER',
      },
    });
    expect(audit.before).toHaveProperty('previous');
    expect(audit.ip).not.toBeNull();
    expect(await kit.alerts('adminAction', done.auditId)).toBe(1);

    const again = await fx.setRate(owner, body, key);
    expect(dataOf(again)).toEqual({ ...done, applied: false });
    const changed = await fx.setRate(owner, { ...body, rate: '3.2', confirmRate: '3.2' }, key);
    expect(changed.statusCode).toBe(409);
    expect(errorOf(changed).code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await fx.manual()).toHaveLength(2);
    expect(await kit.alerts('adminAction', done.auditId)).toBe(1);
  });

  it.each([
    ['TON_USDT', '3.5', '4.2', '3.15'],
    ['USDT_UZS', '12800', '14000', '12300'],
  ] as const)(
    'M-1: %s near the owner’s %s but far from the live %s: %s needs the code, which outlives the next live rate',
    async (pair, manual, live, asked) => {
      await fx.seed(pair, manual, 60 * MINUTE);
      await fx.seedLive(live, pair);
      const body = { pair, rate: asked, confirmRate: asked };
      const refused = await fx.setRate(owner, body);
      expect(refused.statusCode).toBe(400);
      expect(fieldsOf(refused)).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);
      expect(await fx.manual()).toHaveLength(1);

      const otp = await fx.rateCode(owner, pair, asked);
      await fx.seedLive(live, pair); // the next 5-minute sync: another row, the same flag
      const res = await fx.setRate(owner, { ...body, otp });
      expect(res.statusCode).toBe(200);
      const { auditId } = AdminFxSetResponseSchema.parse(dataOf(res));
      const audit = await t.db().auditLog.findUniqueOrThrow({ where: { id: auditId } });
      expect(audit.after).toMatchObject({ flags: `${pair}: far from the current rate` });
    },
  );

  it('delta M-1: owner 3.5, live 4.2: 3.82 (+9% / -9%) needs no code', async () => {
    await fx.seed('TON_USDT', '3.5', 60 * MINUTE);
    await fx.seedLive('4.2');
    const first = await fx.setRate(owner, { pair: 'TON_USDT', rate: '3.82' });
    expect(first.statusCode).toBe(200);
    const { auditId } = AdminFxSetResponseSchema.parse(dataOf(first));
    const audit = await t.db().auditLog.findUniqueOrThrow({ where: { id: auditId } });
    expect(audit.after).toMatchObject({ flags: '' });
  });

  it('delta M-1: then 3.44 (-18% from the live 4.2) is far, though the owner’s newer 3.82 is near', async () => {
    // planFx on the real database, two minutes after the chain's first step: the owner's 3.82 is
    // newer than the live row (the database stamps live rows, so the clock moves, not the rows).
    await fx.seed('TON_USDT', '3.5', 60 * MINUTE);
    const live = await fx.seedLive('4.2');
    const createdAt = new Date(live.createdAt.getTime() + 1);
    const step = await t.db().fxRate.create({
      data: { pair: 'TON_USDT', rate: '3.82', source: MANUAL_FX_SOURCE, createdAt },
    });
    expect(step.createdAt).toEqual(createdAt); // the trigger stamps live rows only
    const repo = t.app().get(FxAdminRepository);
    const now = new Date(live.createdAt.getTime() + 2 * MINUTE);
    const at = async (rate: string) =>
      (await planFx(repo, repo.client, { pair: 'TON_USDT', rate, now })).flags
        .split('; ')
        .filter((flag) => flag.startsWith('TON_USDT:'));
    expect(await at('3.44')).toEqual(['TON_USDT: far from the current rate']);
    expect(await at('3.8')).toEqual([]);
  });

  it('delta M-1: the derived TON_UZS is compared with the newest all-live derived row', async () => {
    const tonLive = await fx.seedLive('4.2');
    const usdtLive = await fx.seedLive('12800', 'USDT_UZS');
    const allLive = await t.db().fxRate.create({
      data: { pair: 'TON_UZS', rate: '53760', source: derivedFxSource(tonLive.id, usdtLive.id) },
    });
    // The owner's history of 24 h: USDT 12800 an hour ago, then TON 3.82 (no code: -9.05% from the
    // live 4.2) with what fx:set derived from it, 3.82 x live 12800 = 48896. Seeded just after the
    // newest live row the database stamped (its clock may step back between statements).
    await fx.seed('USDT_UZS', '12800', 60 * MINUTE);
    const last = Math.max(...[tonLive, usdtLive, allLive].map((row) => row.createdAt.getTime()));
    const createdAt = new Date(last + 1);
    const ton = await t.db().fxRate.create({
      data: { pair: 'TON_USDT', rate: '3.82', source: MANUAL_FX_SOURCE, createdAt },
    });
    await t.db().fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: '48896',
        source: derivedFxSource(ton.id, usdtLive.id),
        createdAt,
      },
    });
    // USDT 11650 is -8.98% from its live rate, but 3.82 x 11650 = 44503 is -17.2% from 53760,
    // although only -8.98% from the owner's newest derived row.
    const body = { pair: 'USDT_UZS', rate: '11650', confirmRate: '11650' };
    const refused = await fx.setRate(owner, body);
    expect(fieldsOf(refused)).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);
    const res = await fx.setRate(owner, {
      ...body,
      otp: await fx.rateCode(owner, 'USDT_UZS', '11650'),
    });
    expect(res.statusCode).toBe(200);
    const done = AdminFxSetResponseSchema.parse(dataOf(res));
    expect(done.derived).toMatchObject({ rate: '44503' });
    const audit = await t.db().auditLog.findUniqueOrThrow({ where: { id: done.auditId } });
    expect(audit.after).toMatchObject({ flags: 'TON_UZS: far from the current rate' });
  });

  it('delta M-1: an honest owner near the live rate needs no extra code', async () => {
    await fx.seed('USDT_UZS', '12800', 60 * MINUTE);
    await fx.seedLive('12750', 'USDT_UZS');
    const res = await fx.setRate(owner, { pair: 'USDT_UZS', rate: '12900' });
    expect(res.statusCode).toBe(200);
    const { auditId } = AdminFxSetResponseSchema.parse(dataOf(res));
    const audit = await t.db().auditLog.findUniqueOrThrow({ where: { id: auditId } });
    expect(audit.after).toMatchObject({ flags: '' });
  });

  it('OPERATOR and SUPPORT: 404 for the write and for its code', async () => {
    for (const role of ['OPERATOR', 'SUPPORT'] as const) {
      const who = await kit.session(role);
      expect((await fx.setRate(who, TYPED)).statusCode).toBe(404);
      const ask = { action: 'fx.set', ...TON };
      expect((await kit.post(who, 'confirmations', ask, null)).statusCode).toBe(404);
    }
    expect(await fx.manual()).toEqual([]);
  });

  it('a move of up to 10% needs no code; a second rate within a minute is refused, and its code too', async () => {
    await fx.seed('USDT_UZS', '12800', 2 * MINUTE);
    const small = await fx.setRate(owner, { pair: 'USDT_UZS', rate: '13000' });
    expect(small.statusCode).toBe(200);
    expect(dataOf(small)).toMatchObject({ applied: true, fxRate: { rate: '13000' } });
    const soon = await fx.setRate(owner, { pair: 'USDT_UZS', rate: '13010' });
    expect(soon.statusCode).toBe(400);
    expect(fieldsOf(soon)).toEqual([{ path: 'rate', code: 'TOO_SOON' }]);
    const ask = { action: 'fx.set', pair: 'USDT_UZS', rate: '13010' };
    expect((await kit.post(owner, 'confirmations', ask, null)).statusCode).toBe(400);
    expect(await fx.manual()).toHaveLength(2);
  });

  it('out of the bounds, a derived pair or another shape: 400, nothing written, no code', async () => {
    const outside = { pair: 'TON_USDT', rate: '500' };
    const refused = await fx.setRate(owner, { ...outside, confirmRate: '500' });
    expect(refused.statusCode).toBe(400);
    expect(fieldsOf(refused)).toEqual([{ path: 'rate', code: 'OUT_OF_BOUNDS' }]);
    const asked = await kit.post(owner, 'confirmations', { action: 'fx.set', ...outside }, null);
    expect(asked.statusCode).toBe(400);
    for (const body of [
      { pair: 'TON_UZS', rate: '40000' },
      { pair: 'USDT_UZS', rate: '1e4' },
      { ...TYPED, flags: 'none' },
      { ...TYPED, reason: '' },
    ]) {
      expect((await fx.setRate(owner, body)).statusCode).toBe(400);
    }
    expect(await fx.manual()).toEqual([]);
  });

  it('the code fits one pair and one rate, once; a wrong re-typed rate does not spend it', async () => {
    const otp = await fx.rateCode(owner, TON.pair, TON.rate);
    const typo = await fx.setRate(owner, { ...TYPED, confirmRate: '3.2', otp });
    expect(fieldsOf(typo)).toEqual([{ path: 'confirmRate', code: 'RATE_MISMATCH' }]);
    const dearer = await fx.setRate(owner, { ...TON, rate: '3.3', confirmRate: '3.3', otp });
    expect(dearer.statusCode).toBe(422);
    expect(errorOf(dearer).code).toBe('CODE_INVALID');
    const rival = await kit.session('OWNER');
    expect((await fx.setRate(rival, { ...TYPED, otp })).statusCode).toBe(422);
    const limit = await fx.limitCode(owner, 2500);
    expect((await fx.setRate(owner, { ...TYPED, otp: limit })).statusCode).toBe(422);
    expect(await fx.manual()).toEqual([]);

    const good = await fx.rateCode(owner, TON.pair, TON.rate);
    expect((await fx.setRate(owner, { ...TYPED, otp: good })).statusCode).toBe(200);
    // The same code once more with the interval out of the way: it is spent.
    await t.db().fxRate.deleteMany({ where: { source: 'manual' } });
    expect((await fx.setRate(owner, { ...TYPED, otp: good })).statusCode).toBe(422);
    expect(await fx.manual()).toEqual([]);
  });

  it('the rate it jumps from changed after the code was sent: the code does not fit', async () => {
    await fx.seed('TON_USDT', '2', 10 * MINUTE);
    const otp = await fx.rateCode(owner, TON.pair, TON.rate);
    await fx.seed('TON_USDT', '1.5', 5 * MINUTE);
    const res = await fx.setRate(owner, { ...TYPED, otp });
    expect(res.statusCode).toBe(422);
    expect(errorOf(res).code).toBe('CODE_INVALID');
    expect(await fx.manual()).toHaveLength(2);
  });

  it('at once: the same key saves one rate, two keys save one and refuse the other as too soon', async () => {
    const key = randomUUID();
    const body = { ...TYPED, otp: await fx.rateCode(owner, TON.pair, TON.rate) };
    await Promise.all([fx.setRate(owner, body, key), fx.setRate(owner, body, key)]);
    expect(dataOf(await fx.setRate(owner, body, key))).toMatchObject({ applied: false });
    expect(await fx.manual()).toHaveLength(1);

    const rival = await kit.session('OWNER');
    const [a, b] = [
      await fx.rateCode(owner, 'USDT_UZS', '12800'),
      await fx.rateCode(rival, 'USDT_UZS', '12900'),
    ];
    const answers = await Promise.all([
      fx.setRate(owner, { pair: 'USDT_UZS', rate: '12800', confirmRate: '12800', otp: a }),
      fx.setRate(rival, { pair: 'USDT_UZS', rate: '12900', confirmRate: '12900', otp: b }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 400]);
    expect(await fx.manual()).toHaveLength(2);
  });
});
