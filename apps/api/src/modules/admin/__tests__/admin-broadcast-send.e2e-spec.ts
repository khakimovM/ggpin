import { broadcastKit, fieldsOf, quietHoursAhead } from './admin-broadcast.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, type Session } from './admin-write.e2e-kit';

// D-106, docs/04 «Rassilka»: starting and cancelling a broadcast — test required, one SENDING at
// a time, BROADCAST_DAILY_MAX (2 a Tashkent day), the quiet hours, cancel, the audit rows and the
// owners' alert. Quiet hours here start 30 minutes after the run (quietHoursAhead).
const t = useAdminE2e({
  env: { BROADCAST_QUIET_HOURS: quietHoursAhead(), BROADCAST_DAILY_MAX: '2' },
});
const kit = adminWriteKit(t);
const bc = broadcastKit(t);

describe('broadcast send and cancel', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
    await kit.user(); // somebody to send to
  });

  it('a tested draft starts: SENDING, its first page queued, audited, the owners alerted', async () => {
    const id = await bc.tested(owner);
    const sent = bc.answer(await bc.act(owner, id, 'send'));
    expect(sent).toMatchObject({
      applied: true,
      broadcast: { status: 'SENDING', pausedUntil: null },
    });
    expect(sent.broadcast.startedAt).not.toBeNull();
    expect(await bc.job(`bcp-${id}-start`)).toBeDefined();
    const audits = await bc.audits(id);
    expect(audits.map((row) => row.action)).toEqual([
      'BROADCAST_CREATE',
      'BROADCAST_TEST',
      'BROADCAST_SEND',
    ]);
    expect(audits[2]?.after).toMatchObject({ status: 'SENDING', adminRole: 'OWNER' });
    expect(await kit.alerts('adminAction', sent.auditId ?? '')).toBe(1);
    // Not a draft any more: no edit, no second send.
    const again = await bc.act(owner, id, 'send');
    expect(fieldsOf(again)).toEqual([{ path: 'broadcast', code: 'BROADCAST_NOT_DRAFT' }]);
  });

  it('one SENDING at a time; the Tashkent day allows two starts, a cancelled one counts', async () => {
    const first = await bc.tested(owner);
    const second = await bc.tested(owner);
    bc.answer(await bc.act(owner, first, 'send'));
    expect(fieldsOf(await bc.act(owner, second, 'send'))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_ALREADY_SENDING' },
    ]);
    const cancelled = bc.answer(await bc.act(owner, first, 'cancel'));
    expect(cancelled.broadcast).toMatchObject({ status: 'CANCELLED' });
    expect(cancelled.broadcast.finishedAt).not.toBeNull();
    bc.answer(await bc.act(owner, second, 'send'));
    bc.answer(await bc.act(owner, second, 'cancel'));
    const third = await bc.tested(owner);
    expect(fieldsOf(await bc.act(owner, third, 'send'))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_DAILY_LIMIT' },
    ]);
    expect((await t.db().broadcast.findUniqueOrThrow({ where: { id: third } })).status).toBe(
      'DRAFT',
    );
  });

  it('inside the quiet hours a send is refused (nothing written); a test still goes', async () => {
    const id = await bc.tested(owner);
    t.clock.advanceSec(35 * 60);
    expect(fieldsOf(await bc.act(owner, id, 'send'))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_QUIET_HOURS' },
    ]);
    expect((await t.db().broadcast.findUniqueOrThrow({ where: { id } })).status).toBe('DRAFT');
    expect((await bc.act(owner, id, 'test')).statusCode).toBe(200);
  });

  it('a SENDING broadcast seen inside the quiet hours shows when it resumes', async () => {
    const id = await bc.tested(owner);
    bc.answer(await bc.act(owner, id, 'send'));
    t.clock.advanceSec(35 * 60);
    const detail = await bc.send(owner, 'GET', `broadcasts/${id}`);
    expect(detail.json<{ data: { pausedUntil: string | null } }>().data.pausedUntil).not.toBeNull();
    bc.answer(await bc.act(owner, id, 'cancel'));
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
    bc.answer(await bc.act(owner, done, 'send'));
    await t
      .db()
      .broadcast.update({ where: { id: done }, data: { status: 'DONE', finishedAt: new Date() } });
    expect(fieldsOf(await bc.act(owner, done, 'cancel'))).toEqual([
      { path: 'broadcast', code: 'BROADCAST_FINISHED' },
    ]);
  });

  it('an unknown broadcast is 404 for every write', async () => {
    for (const what of ['test', 'send', 'cancel'] as const) {
      expect((await bc.act(owner, 'c'.repeat(24), what)).statusCode).toBe(404);
    }
  });
});
