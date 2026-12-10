import { getQueueToken } from '@nestjs/bullmq';
import { QUEUES, notifyJobId, notifyJobSchema } from '@repo/shared';
import type { Queue } from 'bullmq';
import { randomBytes, randomUUID } from 'node:crypto';
import { nextTestTelegramId } from '../../../config/__tests__/test-telegram-id';
import { sensitiveReadAuditId } from '../read/admin-sensitive-reads';
import { catalogKit } from './admin-catalog-write.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// K15 A-3 (admin panel reachable from the internet): the step-up code for unblock, unfreeze and a
// SKU price change; an audit row + owner alert for a full phone, a raw bank message and an audit
// export. On the real app: OTP_REQUIRED without a code, the code bound to action and target, a
// role that may not act still 404, and one row/alert per admin, target and day.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const cat = catalogKit(t);
const A = '/api/v1/admin';
const REASON = { reason: 'checked with the owner' };

const otpField = (res: Parameters<typeof errorOf>[0]) => errorOf(res).details;

async function blockedUser(): Promise<string> {
  const id = await kit.user();
  await t.db().user.update({ where: { id }, data: { isBlocked: true, purchaseFrozen: true } });
  return id;
}

describe('K15 A-3: step-up code for unblock and unfreeze', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it('without a code: 400 OTP_REQUIRED and nothing changes', async () => {
    const userId = await blockedUser();
    for (const action of ['unblock', 'unfreeze'] as const) {
      const res = await kit.post(owner, `users/${userId}/${action}`, REASON);
      expect(res.statusCode).toBe(400);
      expect(otpField(res)).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);
    }
    const user = await t.db().user.findUniqueOrThrow({ where: { id: userId } });
    expect(user).toMatchObject({ isBlocked: true, purchaseFrozen: true });
  });

  it('a code for another user or another action is CODE_INVALID; the right one works once', async () => {
    const userId = await blockedUser();
    const other = await blockedUser();
    const forOther = await kit.code(owner, { action: 'users.unblock', targetId: other });
    const wrongUser = await kit.post(owner, `users/${userId}/unblock`, {
      ...REASON,
      otp: forOther,
    });
    expect(wrongUser.statusCode).toBe(422);
    expect(errorOf(wrongUser).code).toBe('CODE_INVALID');

    const forUnfreeze = await kit.code(owner, { action: 'users.unfreeze', targetId: userId });
    const wrongAction = await kit.post(owner, `users/${userId}/unblock`, {
      ...REASON,
      otp: forUnfreeze,
    });
    expect(wrongAction.statusCode).toBe(422);

    const otp = await kit.code(owner, { action: 'users.unblock', targetId: userId });
    const done = await kit.post(owner, `users/${userId}/unblock`, { ...REASON, otp });
    expect(dataOf(done)).toMatchObject({ isBlocked: false, applied: true });
    const audit = await t.db().auditLog.findUniqueOrThrow({
      where: { id: dataOf<{ auditId: string }>(done).auditId },
    });
    expect(audit).toMatchObject({ action: 'USER_UNBLOCK', actorId: owner.admin.id });
    expect(audit.after).toMatchObject({ otpVerified: true });
    // A used code does not open the next write (another key).
    const reused = await kit.post(owner, `users/${userId}/unfreeze`, { ...REASON, otp });
    expect(reused.statusCode).toBe(422);
  });

  it('unfreeze with the right code: lifted, and its audit row says the code was verified', async () => {
    const userId = await blockedUser();
    const otp = await kit.code(owner, { action: 'users.unfreeze', targetId: userId });
    const done = await kit.post(owner, `users/${userId}/unfreeze`, { ...REASON, otp });
    expect(dataOf(done)).toMatchObject({ purchaseFrozen: false, applied: true });
    const audit = await t.db().auditLog.findUniqueOrThrow({
      where: { id: dataOf<{ auditId: string }>(done).auditId },
    });
    expect(audit).toMatchObject({ action: 'USER_UNFREEZE', actorId: owner.admin.id });
    expect(audit.after).toMatchObject({ purchaseFrozen: false, otpVerified: true });
  });

  it('confirmations: an unknown user 404, OPERATOR 404 (the action is OWNER only)', async () => {
    const ghost = await kit.post(
      owner,
      'confirmations',
      { action: 'users.unblock', targetId: 'cmnope0000000000000000001' },
      null,
    );
    expect(ghost.statusCode).toBe(404);
    const operator = await kit.session('OPERATOR');
    const userId = await blockedUser();
    const asOperator = await kit.post(
      operator,
      'confirmations',
      { action: 'users.unfreeze', targetId: userId },
      null,
    );
    expect(asOperator.statusCode).toBe(404);
    expect((await kit.post(operator, `users/${userId}/unfreeze`, REASON)).statusCode).toBe(404);
  });
});

describe('K15 A-3: step-up code for a SKU price change', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });
  const patch = (skuId: string, body: object) =>
    cat.send(owner, 'PATCH', `skus/${skuId}`, body, randomUUID());

  it('a price change without a code is OTP_REQUIRED; a label change needs none', async () => {
    const rows = await cat.product();
    const res = await patch(rows.skuId, { markupBps: 1600 });
    expect(res.statusCode).toBe(400);
    expect(otpField(res)).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);
    expect(dataOf(await patch(rows.skuId, { labelUz: 'Yangi nom' }))).toMatchObject({
      applied: true,
    });
    // The same price again is no change: no code is issued and none is asked.
    const same = await kit.post(
      owner,
      'confirmations',
      { action: 'catalog.skuUpdate', targetId: rows.skuId, markupBps: 1500 },
      null,
    );
    expect(same.statusCode).toBe(400);
    expect(otpField(same)).toEqual([{ path: 'action', code: 'OTP_NOT_REQUIRED' }]);
    expect(dataOf(await patch(rows.skuId, { markupBps: 1500 }))).toMatchObject({
      applied: false,
    });
    const sku = await t.db().sku.findUniqueOrThrow({ where: { id: rows.skuId } });
    expect(sku.markupBps).toBe(1500);
  });

  it('the code binds the price: 1600 does not save 1700; the right one saves and is audited', async () => {
    const rows = await cat.product();
    const otp = await kit.code(owner, {
      action: 'catalog.skuUpdate',
      targetId: rows.skuId,
      markupBps: 1600,
    });
    const other = await patch(rows.skuId, { markupBps: 1700, otp });
    expect(other.statusCode).toBe(422);
    expect(errorOf(other).code).toBe('CODE_INVALID');

    const fixed = { fixedPriceTiyin: '1300000', markupBps: 1600 };
    const code = await kit.code(owner, {
      action: 'catalog.skuUpdate',
      targetId: rows.skuId,
      ...fixed,
    });
    const saved = await patch(rows.skuId, { ...fixed, labelRu: 'Новое', otp: code });
    expect(dataOf(saved)).toMatchObject({ applied: true });
    const audit = await t.db().auditLog.findUniqueOrThrow({
      where: { id: dataOf<{ auditId: string }>(saved).auditId },
    });
    expect(audit.after).toMatchObject({ markupBps: 1600, otpVerified: true });
  });

  it('OPERATOR gets no code and no write (404)', async () => {
    const rows = await cat.product();
    const operator = await kit.session('OPERATOR');
    const body = { action: 'catalog.skuUpdate', targetId: rows.skuId, markupBps: 1 };
    expect((await kit.post(operator, 'confirmations', body, null)).statusCode).toBe(404);
  });
});

describe('K15 A-3: sensitive reads are audited once a day, the alert queued on every read', () => {
  const get = (url: string, who: Session) =>
    t.request('GET', `${A}/${url}`, t.spa({ cookie: who.cookie }));

  it('a full phone: one USER_PHONE_VIEW row and one alert per admin, user and day; SUPPORT none', async () => {
    const owner = await kit.session('OWNER');
    const support = await kit.session('SUPPORT');
    const user = await t.db().user.create({
      data: {
        telegramId: BigInt(nextTestTelegramId()),
        firstName: 'A3 phone',
        phone: '+998901234567',
        referralCode: `a3p${randomBytes(6).toString('hex')}`,
        wallet: { create: {} },
      },
      select: { id: true },
    });
    for (let i = 0; i < 2; i += 1)
      expect((await get(`users/${user.id}`, owner)).statusCode).toBe(200);
    expect((await get(`users/${user.id}`, support)).statusCode).toBe(200);
    const rows = await t.db().auditLog.findMany({
      where: { action: 'USER_PHONE_VIEW', targetId: user.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: 'ADMIN', actorId: owner.admin.id });
    const id = sensitiveReadAuditId('USER_PHONE_VIEW', owner.admin.id, user.id, new Date());
    expect(rows[0]?.id).toBe(id);
    expect(await kit.alerts('adminAction', id)).toBe(1);
  });

  it('a raw bank message (review detail and the message itself): one BANK_MESSAGE_RAW_VIEW row', async () => {
    const owner = await kit.session('OWNER');
    const { reviewId, messageId } = await kit.review();
    expect((await get(`payments/reviews/${reviewId}`, owner)).statusCode).toBe(200);
    expect((await get(`payments/bank-messages/${messageId}`, owner)).statusCode).toBe(200);
    const rows = await t.db().auditLog.findMany({
      where: { action: 'BANK_MESSAGE_RAW_VIEW', targetId: messageId },
    });
    expect(rows).toHaveLength(1);
    expect(await kit.alerts('adminAction', rows[0]?.id ?? '')).toBe(1);
  });

  it('an alert lost by the first read (Redis down) is queued again by the next read', async () => {
    const owner = await kit.session('OWNER');
    const { messageId } = await kit.review();
    expect((await get(`payments/bank-messages/${messageId}`, owner)).statusCode).toBe(200);
    const id = sensitiveReadAuditId('BANK_MESSAGE_RAW_VIEW', owner.admin.id, messageId, new Date());
    // The job the first read queued is gone, as if Redis had refused it.
    const notify = t.app().get<Queue>(getQueueToken(QUEUES.NOTIFY));
    const job = notifyJobSchema.parse({ kind: 'OWNER_ALERT', alert: 'adminAction', refId: id });
    const jobId = notifyJobId(job);
    await notify.remove(jobId);
    expect(await kit.alerts('adminAction', id)).toBe(0);
    expect((await get(`payments/bank-messages/${messageId}`, owner)).statusCode).toBe(200);
    expect(await kit.alerts('adminAction', id)).toBe(1);
    // Still one audit row for the day.
    expect(await t.db().auditLog.count({ where: { id } })).toBe(1);
  });

  it('an audit CSV export alerts the owners', async () => {
    const owner = await kit.session('OWNER');
    const res = await get('audit-log/export.csv?limit=1', owner);
    expect(res.statusCode).toBe(200);
    const row = await t.db().auditLog.findFirstOrThrow({
      where: { action: 'AUDIT_EXPORT', actorId: owner.admin.id },
    });
    expect(await kit.alerts('adminAction', row.id)).toBe(1);
  });
});
