import { randomUUID } from 'node:crypto';
import { AdminBannerDeleteResponseSchema, AdminBannerSchema, CSRF_HEADER } from '@repo/shared';
import { API, BODY, useBannerE2e } from './admin-banner.e2e-kit';
import { dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// docs/04 «Bannerlar» + «Katalog» `GET /catalog/banners`: who may do what, CSRF and
// Idempotency-Key, the audit rows, replays and the public read (active only, by sortOrder, in the
// asked language). Validation and the BANNER_LIMIT: admin-banner-validation.e2e-spec.ts.
const { t, kit, send, answer, create, audits, store } = useBannerE2e();

describe('banners: roles, CSRF, idempotency, audit (docs/04 «Bannerlar»)', () => {
  let owner: Session;
  // A session per test: the admin write limit is 30 a minute per session.
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it('OWNER creates, edits and deletes; each write is one audit row under its key', async () => {
    const made = answer(
      await send(owner, 'POST', 'banners', { ...BODY, reason: 'Yangi aksiya banneri' }),
    );
    expect(made).toMatchObject({ applied: true, banner: { titleUz: BODY.titleUz, icon: 'star' } });
    const id = made.banner.id;
    const edited = answer(
      await send(owner, 'PATCH', `banners/${id}`, { ...BODY, isActive: false, button: null }),
    );
    expect(edited).toMatchObject({ applied: true, banner: { isActive: false, button: null } });
    const gone = await send(owner, 'POST', `banners/${id}/delete`, {});
    expect(AdminBannerDeleteResponseSchema.parse(dataOf(gone))).toMatchObject({
      id,
      applied: true,
    });
    expect(await t.db().banner.count()).toBe(0);

    const rows = await audits(id);
    expect(rows.map((row) => [row.id, row.action, row.actorId])).toEqual([
      [made.auditId, 'BANNER_CREATE', owner.admin.id],
      [edited.auditId, 'BANNER_UPDATE', owner.admin.id],
      [dataOf<{ auditId: string }>(gone).auditId, 'BANNER_DELETE', owner.admin.id],
    ]);
    expect(rows[0]?.reason).toBe('Yangi aksiya banneri');
    expect(rows[0]?.after).toMatchObject({
      bannerId: id,
      titleUz: BODY.titleUz,
      adminRole: 'OWNER',
    });
    expect(rows[1]?.before).toMatchObject({ isActive: true, href: BODY.button.href });
    expect(rows[1]?.after).toMatchObject({ isActive: false, href: null });
    expect(rows[2]?.before).toMatchObject({ titleUz: BODY.titleUz, theme: 'accent' });
  });

  it.each(['OPERATOR', 'SUPPORT'] as const)(
    '%s reads (list, detail) and writes nothing: 404',
    async (role) => {
      const id = await create(owner);
      const who = await kit.session(role);
      const list = await send(who, 'GET', 'banners');
      expect(list.statusCode).toBe(200);
      expect(
        AdminBannerSchema.array()
          .parse(dataOf(list))
          .map((row) => row.id),
      ).toEqual([id]);
      const detail = await send(who, 'GET', `banners/${id}`);
      expect(AdminBannerSchema.parse(dataOf(detail)).id).toBe(id);
      for (const [method, path, body] of [
        ['POST', 'banners', BODY],
        ['PATCH', `banners/${id}`, { ...BODY, isActive: false }],
        ['POST', `banners/${id}/delete`, {}],
      ] as const) {
        expect((await send(who, method, path, body)).statusCode).toBe(404);
      }
      expect(await t.db().banner.findUniqueOrThrow({ where: { id } })).toMatchObject({
        isActive: true,
      });
      expect(await t.db().banner.count()).toBe(1);
      expect(await audits(id)).toHaveLength(1);
    },
  );

  it('no session, no CSRF header, no key, an unknown id: refused, nothing written', async () => {
    const id = await create(owner);
    expect((await send(null, 'GET', 'banners')).statusCode).toBe(404);
    expect((await send(null, 'POST', 'banners', BODY)).statusCode).toBe(404);
    const spa = t.spa({ cookie: owner.cookie, 'idempotency-key': randomUUID() });
    const noCsrf = Object.fromEntries(Object.entries(spa).filter(([name]) => name !== CSRF_HEADER));
    const res = await t.request('POST', `${API}/banners/${id}/delete`, noCsrf, undefined, {});
    expect(res.statusCode).toBe(404);
    expect((await send(owner, 'POST', 'banners', BODY, null)).statusCode).toBe(400);
    const unknown = 'cmnobanner000000000000001';
    expect((await send(owner, 'GET', `banners/${unknown}`)).statusCode).toBe(404);
    expect((await send(owner, 'PATCH', `banners/${unknown}`, BODY)).statusCode).toBe(404);
    expect((await send(owner, 'POST', `banners/${unknown}/delete`, {})).statusCode).toBe(404);
    expect(await t.db().banner.count()).toBe(1);
  });

  it('the same key and body replays (applied false, first auditId); another body is 409', async () => {
    const key = randomUUID();
    const first = answer(await send(owner, 'POST', 'banners', BODY, key));
    const again = answer(await send(owner, 'POST', 'banners', BODY, key));
    expect(again).toMatchObject({ applied: false, auditId: first.auditId });
    expect(again.banner.id).toBe(first.banner.id);
    const other = await send(owner, 'POST', 'banners', { ...BODY, titleUz: 'boshqa' }, key);
    expect(other.statusCode).toBe(409);
    expect(errorOf(other).code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await t.db().banner.count()).toBe(1);

    const deleteKey = randomUUID();
    const path = `banners/${first.banner.id}/delete`;
    const gone = dataOf<{ auditId: string }>(await send(owner, 'POST', path, {}, deleteKey));
    const replay = await send(owner, 'POST', path, {}, deleteKey);
    expect(replay.statusCode).toBe(200);
    expect(dataOf(replay)).toEqual({ id: first.banner.id, auditId: gone.auditId, applied: false });
  });

  it('an edit with the same body changes nothing: applied false, auditId null, no audit row', async () => {
    const id = await create(owner);
    const same = answer(await send(owner, 'PATCH', `banners/${id}`, BODY));
    expect(same).toMatchObject({ applied: false, auditId: null });
    expect(await audits(id)).toHaveLength(1);
  });
});

describe('banners: a replay after the banner was deleted (no 4xx after a commit)', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it('a create replays from its audit row: the banner as it was written, applied false', async () => {
    const key = randomUUID();
    const body = { ...BODY, reason: 'Yangi aksiya banneri' };
    const first = answer(await send(owner, 'POST', 'banners', body, key));
    answer(await send(owner, 'PATCH', `banners/${first.banner.id}`, { ...BODY, sortOrder: 7 }));
    expect((await send(owner, 'POST', `banners/${first.banner.id}/delete`, {})).statusCode).toBe(
      200,
    );
    const replay = answer(await send(owner, 'POST', 'banners', body, key));
    expect(replay).toMatchObject({ applied: false, auditId: first.auditId });
    const { createdAt: _c, updatedAt: _u, ...written } = first.banner;
    expect(replay.banner).toMatchObject(written);
    expect(await t.db().banner.count()).toBe(0);
  });

  it('an edit replays from its audit row too', async () => {
    const id = await create(owner);
    const key = randomUUID();
    const edit = { ...BODY, isActive: false, button: null };
    const first = answer(await send(owner, 'PATCH', `banners/${id}`, edit, key));
    expect((await send(owner, 'POST', `banners/${id}/delete`, {})).statusCode).toBe(200);
    const replay = answer(await send(owner, 'PATCH', `banners/${id}`, edit, key));
    expect(replay).toMatchObject({
      applied: false,
      auditId: first.auditId,
      banner: { id, isActive: false, button: null, titleUz: BODY.titleUz },
    });
  });
});

describe('GET /catalog/banners (public)', () => {
  it('active only, by sortOrder, in the asked language, publicly cacheable; no session needed', async () => {
    const owner = await kit.session('OWNER');
    await create(owner, { ...BODY, titleUz: 'Ikkinchi', titleRu: 'Второй', sortOrder: 20 });
    await create(owner, { ...BODY, titleUz: 'Birinchi', titleRu: 'Первый', sortOrder: 10 });
    await create(owner, { ...BODY, titleUz: 'Yashirin', titleRu: 'Скрытый', isActive: false });
    const uz = await store('uz');
    expect(uz.map((banner) => banner.title)).toEqual(['Birinchi', 'Ikkinchi']);
    expect(uz[0]).toMatchObject({
      text: 'Faqat bugun',
      icon: 'star',
      theme: 'accent',
      cta: { label: 'Ochish', href: BODY.button.href },
    });
    const ru = await store('ru');
    expect(ru.map((banner) => [banner.title, banner.cta?.label])).toEqual([
      ['Первый', 'Открыть'],
      ['Второй', 'Открыть'],
    ]);
    const res = await t.request('GET', '/api/v1/catalog/banners?locale=ru');
    expect(res.headers['cache-control']).toBe('public, max-age=60');
  });

  it('an unknown locale or key is 400; no banners is an empty list', async () => {
    expect((await t.request('GET', '/api/v1/catalog/banners?locale=en')).statusCode).toBe(400);
    expect((await t.request('GET', '/api/v1/catalog/banners?x=1')).statusCode).toBe(400);
    expect(await store('uz')).toEqual([]);
  });
});
