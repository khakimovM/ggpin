import { broadcastKit, fieldsOf } from './admin-broadcast.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, errorOf, type Session } from './admin-write.e2e-kit';

// D-106, docs/04 «Rassilka»: starting and cancelling a broadcast — test required, the owner's
// step-up code on every send (owner decision 2026-12-13), one SENDING at a time,
// BROADCAST_DAILY_MAX (2 a Tashkent day), cancel, the audit rows and the owners' alert. No quiet
// hours: a send goes at any time.
const t = useAdminE2e({ env: { BROADCAST_DAILY_MAX: '2' } });
const kit = adminWriteKit(t);
const bc = broadcastKit(t);

describe('broadcast send and cancel', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
    await kit.user(); // somebody to send to
  });

  /** A send with a fresh code for this broadcast. */
  const start = async (who: Session, id: string) => {
    const otp = await kit.code(who, { action: 'broadcasts.send', targetId: id });
    return bc.send(who, 'POST', `broadcasts/${id}/send`, { otp });
  };

  it('a tested draft starts: SENDING, its first page queued, audited, the owners alerted', async () => {
    const id = await bc.tested(owner);
    const sent = bc.answer(await start(owner, id));
    expect(sent).toMatchObject({ applied: true, broadcast: { status: 'SENDING' } });
    expect(sent.broadcast.startedAt).not.toBeNull();
    expect(await bc.job(`bcp-${id}-start`)).toBeDefined();
    const audits = await bc.audits(id);
    expect(audits.map((row) => row.action)).toEqual([
      'BROADCAST_CREATE',
      'BROADCAST_TEST',
      'BROADCAST_SEND',
    ]);
    expect(audits[2]?.after).toMatchObject({
      status: 'SENDING',
      adminRole: 'OWNER',
      otpVerified: true,
    });
    expect(await kit.alerts('adminAction', sent.auditId ?? '')).toBe(1);
    // Not a draft any more: no code is issued for it.
    const again = await kit.post(
      owner,
      'confirmations',
      { action: 'broadcasts.send', targetId: id },
      null,
    );
    expect(fieldsOf(again)).toEqual([{ path: 'broadcast', code: 'BROADCAST_NOT_DRAFT' }]);
  });

  it('without a code: 400 OTP_REQUIRED and nothing changes', async () => {
    const id = await bc.tested(owner);
    const res = await bc.act(owner, id, 'send');
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).details).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);
    expect((await t.db().broadcast.findUniqueOrThrow({ where: { id } })).status).toBe('DRAFT');
    expect((await bc.audits(id)).map((row) => row.action)).toEqual([
      'BROADCAST_CREATE',
      'BROADCAST_TEST',
    ]);
  });

  it('a code for another broadcast is CODE_INVALID; the right one works once', async () => {
    const id = await bc.tested(owner);
    const other = await bc.tested(owner);
    const forOther = await kit.code(owner, { action: 'broadcasts.send', targetId: other });
    const wrong = await bc.send(owner, 'POST', `broadcasts/${id}/send`, { otp: forOther });
    expect(wrong.statusCode).toBe(422);
    expect(errorOf(wrong).code).toBe('CODE_INVALID');
    const otp = await kit.code(owner, { action: 'broadcasts.send', targetId: id });
    bc.answer(await bc.send(owner, 'POST', `broadcasts/${id}/send`, { otp }));
    // The same code again, under a new key: used up.
    const reused = await bc.send(owner, 'POST', `broadcasts/${other}/send`, { otp });
    expect(reused.statusCode).toBe(422);
  });

  it('no code for a draft without a test after its last edit', async () => {
    const id = await bc.create(owner);
    const body = { action: 'broadcasts.send', targetId: id };
    const res = await kit.post(owner, 'confirmations', body, null);
    expect(fieldsOf(res)).toEqual([{ path: 'broadcast', code: 'BROADCAST_TEST_REQUIRED' }]);
  });

  it('one SENDING at a time; the Tashkent day allows two starts, a cancelled one counts', async () => {
    const first = await bc.tested(owner);
    const second = await bc.tested(owner);
    bc.answer(await start(owner, first));
    expect(fieldsOf(await start(owner, second))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_ALREADY_SENDING' },
    ]);
    const cancelled = bc.answer(await bc.act(owner, first, 'cancel'));
    expect(cancelled.broadcast).toMatchObject({ status: 'CANCELLED' });
    expect(cancelled.broadcast.finishedAt).not.toBeNull();
    bc.answer(await start(owner, second));
    bc.answer(await bc.act(owner, second, 'cancel'));
    const third = await bc.tested(owner);
    expect(fieldsOf(await start(owner, third))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_DAILY_LIMIT' },
    ]);
    expect((await t.db().broadcast.findUniqueOrThrow({ where: { id: third } })).status).toBe(
      'DRAFT',
    );
  });

  it('cancel: a draft or a sending one; a finished one is refused', async () => {
    const draft = await bc.create(owner);
    expect(bc.answer(await bc.act(owner, draft, 'cancel')).broadcast.status).toBe('CANCELLED');
    expect(fieldsOf(await bc.act(owner, draft, 'cancel'))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_FINISHED' },
    ]);
    expect(fieldsOf(await bc.act(owner, draft, 'test'))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_NOT_DRAFT' },
    ]);
    const done = await bc.tested(owner);
    bc.answer(await start(owner, done));
    await t
      .db()
      .broadcast.update({ where: { id: done }, data: { status: 'DONE', finishedAt: new Date() } });
    expect(fieldsOf(await bc.act(owner, done, 'cancel'))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_FINISHED' },
    ]);
  });

  it('an unknown broadcast is 404 for every write and gets no code', async () => {
    const unknown = 'c'.repeat(24);
    for (const what of ['test', 'send', 'cancel'] as const) {
      expect((await bc.act(owner, unknown, what)).statusCode).toBe(404);
    }
    const body = { action: 'broadcasts.send', targetId: unknown };
    const res = await kit.post(owner, 'confirmations', body, null);
    expect(res.statusCode).toBe(404);
  });
});
