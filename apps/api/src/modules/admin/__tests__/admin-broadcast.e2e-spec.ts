import { randomUUID } from 'node:crypto';
import {
  AdminBroadcastAudienceResponseSchema,
  AdminBroadcastSchema,
  CSRF_HEADER,
} from '@repo/shared';
import { DRAFT, broadcastKit, fieldsOf } from './admin-broadcast.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// D-106, docs/04 «Rassilka»: who may do what, CSRF and Idempotency-Key, the audience count and
// the draft rules. The send rules: admin-broadcast-send.e2e-spec.ts. The send engine:
// notifications/broadcast/__tests__/broadcast-engine.e2e-spec.ts.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const bc = broadcastKit(t);

describe('broadcasts: roles, CSRF, idempotency (docs/04 «Rassilka»)', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it('OWNER creates a draft: 200, applied, one BROADCAST_CREATE audit row on the new id', async () => {
    const res = bc.answer(await bc.send(owner, 'POST', 'broadcasts', DRAFT));
    expect(res).toMatchObject({
      applied: true,
      broadcast: { status: 'DRAFT', textUz: DRAFT.textUz, button: DRAFT.button, testSentAt: null },
    });
    expect(res.broadcast.recipientCount).toBeGreaterThanOrEqual(0);
    const [row, ...more] = await bc.audits(res.broadcast.id);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      id: res.auditId,
      action: 'BROADCAST_CREATE',
      actorId: owner.admin.id,
    });
    expect(row?.after).toMatchObject({
      broadcastId: res.broadcast.id,
      textUz: DRAFT.textUz,
      adminRole: 'OWNER',
    });
  });

  it.each(['OPERATOR', 'SUPPORT'] as const)(
    '%s reads (list, detail, audience) and writes nothing: 404',
    async (role) => {
      const id = await bc.create(owner);
      const who = await kit.session(role);
      const list = await bc.send(who, 'GET', 'broadcasts?limit=100');
      expect(list.statusCode).toBe(200);
      expect(dataOf<{ id: string }[]>(list).map((row) => row.id)).toContain(id);
      const detail = await bc.send(who, 'GET', `broadcasts/${id}`);
      expect(AdminBroadcastSchema.parse(dataOf(detail)).id).toBe(id);
      expect((await bc.send(who, 'GET', 'broadcasts/audience?kind=all')).statusCode).toBe(200);
      for (const [method, path, body] of [
        ['POST', 'broadcasts', DRAFT],
        ['PATCH', `broadcasts/${id}`, DRAFT],
        ['POST', `broadcasts/${id}/test`, {}],
        ['POST', `broadcasts/${id}/send`, {}],
        ['POST', `broadcasts/${id}/cancel`, {}],
      ] as const) {
        const res = await bc.send(who, method, path, body);
        expect(res.statusCode).toBe(404);
      }
      expect(await t.db().broadcast.count()).toBe(1);
    },
  );

  it('no session, no CSRF header, or a list limit over 100: refused', async () => {
    const id = await bc.create(owner);
    expect((await bc.send(null, 'GET', 'broadcasts')).statusCode).toBe(404);
    expect((await bc.send(null, 'POST', 'broadcasts', DRAFT)).statusCode).toBe(404);
    const spa = t.spa({ cookie: owner.cookie, 'idempotency-key': randomUUID() });
    const noCsrf = Object.fromEntries(Object.entries(spa).filter(([name]) => name !== CSRF_HEADER));
    const res = await t.request(
      'POST',
      `/api/v1/admin/broadcasts/${id}/cancel`,
      noCsrf,
      undefined,
      {},
    );
    expect(res.statusCode).toBe(404);
    expect((await t.db().broadcast.findUniqueOrThrow({ where: { id } })).status).toBe('DRAFT');
    expect((await bc.send(owner, 'GET', 'broadcasts?limit=101')).statusCode).toBe(400);
  });

  it('the same key and body replays (applied false, first auditId); another body is 409', async () => {
    const key = randomUUID();
    const first = bc.answer(await bc.send(owner, 'POST', 'broadcasts', DRAFT, key));
    const again = bc.answer(await bc.send(owner, 'POST', 'broadcasts', DRAFT, key));
    expect(again).toMatchObject({
      applied: false,
      auditId: first.auditId,
      broadcast: { id: first.broadcast.id },
    });
    const other = await bc.send(owner, 'POST', 'broadcasts', { ...DRAFT, textUz: 'boshqa' }, key);
    expect(other.statusCode).toBe(409);
    expect(errorOf(other).code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await t.db().broadcast.count()).toBe(1);
    // A replayed test queues nothing again.
    const testKey = randomUUID();
    const tested = bc.answer(await bc.act(owner, first.broadcast.id, 'test', testKey));
    const replay = bc.answer(await bc.act(owner, first.broadcast.id, 'test', testKey));
    expect(replay).toMatchObject({ applied: false, auditId: tested.auditId });
    expect(await bc.audits(first.broadcast.id)).toHaveLength(2);
  });

  it('a write without an Idempotency-Key is refused', async () => {
    const res = await bc.send(owner, 'POST', 'broadcasts', DRAFT, null);
    expect(res.statusCode).toBe(400);
    expect(await t.db().broadcast.count()).toBe(0);
  });
});

describe('broadcasts: drafts, test, audience (D-72 (11), D-106)', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it('the test goes to the acting OWNER only, in uz and ru; an edit clears it; a same edit is a no-op', async () => {
    const id = await bc.create(owner);
    const tested = bc.answer(await bc.act(owner, id, 'test'));
    expect(tested.broadcast.testSentAt).not.toBeNull();
    for (const locale of ['uz', 'ru']) {
      const job = await bc.job(`bctest-${id}-${tested.auditId ?? ''}-${locale}`);
      expect(job?.data).toEqual({
        broadcastId: id,
        chatId: owner.admin.telegramId.toString(),
        userId: null,
        locale,
      });
    }
    const same = bc.answer(await bc.send(owner, 'PATCH', `broadcasts/${id}`, DRAFT));
    expect(same).toMatchObject({ applied: false, auditId: null });
    expect(same.broadcast.testSentAt).not.toBeNull();
    const edited = bc.answer(
      await bc.send(owner, 'PATCH', `broadcasts/${id}`, { ...DRAFT, textRu: 'BC e2e: правка' }),
    );
    expect(edited).toMatchObject({
      applied: true,
      broadcast: { testSentAt: null, textRu: 'BC e2e: правка' },
    });
    // D-106: no send code is issued for a draft whose test the edit cleared.
    const refused = await kit.post(
      owner,
      'confirmations',
      { action: 'broadcasts.send', targetId: id },
      null,
    );
    expect(fieldsOf(refused)).toEqual([{ path: 'broadcast', code: 'BROADCAST_TEST_REQUIRED' }]);
    expect((await bc.audits(id)).map((row) => row.action)).toEqual([
      'BROADCAST_CREATE',
      'BROADCAST_TEST',
      'BROADCAST_UPDATE',
    ]);
  });

  it('typed HTML is stored as text; a non-https or user-info button URL is refused', async () => {
    const id = await bc.create(owner, { ...DRAFT, textUz: '<b>qalin</b> & <a href="x">' });
    expect((await t.db().broadcast.findUniqueOrThrow({ where: { id } })).textUz).toBe(
      '<b>qalin</b> & <a href="x">',
    );
    for (const url of [
      'http://ggpin.uz/',
      'javascript:alert(1)',
      'https://ggpin.uz\\@evil.test/',
    ]) {
      const res = await bc.send(owner, 'POST', 'broadcasts', {
        ...DRAFT,
        button: { ...DRAFT.button, url },
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('a picture must be uploaded; with one the text is a caption (1024), per language', async () => {
    const missing = await bc.send(owner, 'POST', 'broadcasts', {
      ...DRAFT,
      imageSha256: 'f'.repeat(64),
    });
    expect(fieldsOf(missing)).toEqual([{ path: 'imageSha256', code: 'MEDIA_NOT_FOUND' }]);
    const long = { ...DRAFT, textRu: 'я'.repeat(1025), imageSha256: 'f'.repeat(64) };
    expect(fieldsOf(await bc.send(owner, 'POST', 'broadcasts', long))).toEqual([
      { path: 'textRu', code: 'CAPTION_TOO_LONG' },
    ]);
    // Without a picture the same text is fine (4096).
    expect(
      (await bc.send(owner, 'POST', 'broadcasts', { ...long, imageSha256: null })).statusCode,
    ).toBe(200);
  });

  it('the audience count excludes opted-out, blocked and bot-blocked users', async () => {
    const count = async () =>
      AdminBroadcastAudienceResponseSchema.parse(
        dataOf(await bc.send(owner, 'GET', 'broadcasts/audience?kind=locale&locale=ru')),
      ).recipientCount;
    const before = await count();
    const userId = await kit.user();
    await t.db().user.update({ where: { id: userId }, data: { locale: 'ru' } });
    expect(await count()).toBe(before + 1);
    for (const change of [
      { marketingOptOut: true },
      { isBlocked: true },
      { botBlockedAt: new Date() },
    ]) {
      await t.db().user.update({ where: { id: userId }, data: change });
      expect(await count()).toBe(before);
      await t.db().user.update({
        where: { id: userId },
        data: { marketingOptOut: false, isBlocked: false, botBlockedAt: null },
      });
    }
    expect((await bc.send(owner, 'GET', 'broadcasts/audience?kind=active')).statusCode).toBe(400);
  });
});
