import { randomUUID } from 'node:crypto';
import {
  AdminBannerDeleteResponseSchema,
  AdminBannerResponseSchema,
  AdminBannerSchema,
  BANNER_MAX_COUNT,
  CSRF_HEADER,
  CatalogBannerSchema,
  type AdminBannerResponse,
} from '@repo/shared';
import { PNG_1X1, distinctPicture } from '../../media/__tests__/media-fixtures';
import type { Res } from './admin-e2e.api';
import { useAdminE2e } from './admin-e2e.harness';
import { fieldsOf } from './admin-broadcast.e2e-kit';
import { ACCEPTED_EXTERNAL_BANNER_HREFS, REFUSED_BANNER_HREFS } from './admin-banner.e2e-hrefs';
import { restoreDefaultBanners } from './admin-banner.e2e-seed';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// docs/04 «Bannerlar» + «Katalog» `GET /catalog/banners`: who may do what, CSRF and
// Idempotency-Key, the audit rows, validation, the BANNER_LIMIT and the public read (active only,
// by sortOrder, in the asked language). Banner rows are made only by this suite and the void
// table, so each test starts with none; the migration's two default banners come back at the end.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const API = '/api/v1/admin';

const BODY = {
  titleUz: 'E2E: yangi aksiya',
  titleRu: 'E2E: новая акция',
  textUz: 'Faqat bugun',
  textRu: 'Только сегодня',
  button: { textUz: 'Ochish', textRu: 'Открыть', href: '/store/products/telegram-stars' },
  imageSha256: null,
  icon: 'star',
  theme: 'accent',
  sortOrder: 20,
  isActive: true,
} as const;

beforeEach(() => t.db().banner.deleteMany({}));
t.onClose(async () => {
  await t.db().banner.deleteMany({});
  await restoreDefaultBanners(t.db());
});
const shas: string[] = [];
t.onClose(() => t.db().mediaAsset.deleteMany({ where: { sha256: { in: shas } } }));

const send = (
  who: Session | null,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: object,
  key: string | null = randomUUID(),
): Promise<Res> =>
  t.request(
    method,
    `${API}/${path}`,
    t.spa({
      ...(who === null ? {} : { cookie: who.cookie }),
      ...(key === null || method === 'GET' ? {} : { 'idempotency-key': key }),
    }),
    undefined,
    body,
  );

const answer = (res: Res): AdminBannerResponse => {
  if (res.statusCode !== 200) throw new Error(`banner ${String(res.statusCode)} ${res.body}`);
  return AdminBannerResponseSchema.parse(dataOf(res));
};
const create = async (who: Session, body: object = BODY) =>
  answer(await send(who, 'POST', 'banners', body)).banner.id;
const audits = (id: string) =>
  t.db().auditLog.findMany({
    where: { targetType: 'Banner', targetId: id },
    orderBy: { createdAt: 'asc' },
  });
const store = async (locale: 'uz' | 'ru') => {
  const res = await t.request('GET', `/api/v1/catalog/banners?locale=${locale}`);
  expect(res.statusCode).toBe(200);
  return CatalogBannerSchema.array().parse(dataOf(res));
};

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

const withHref = (href: string) => ({ ...BODY, button: { ...BODY.button, href } });
const hrefCases = REFUSED_BANNER_HREFS.map(([name, href]): [string, object] => [
  name,
  withHref(href),
]);

describe('banners: validation', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it.each<[string, object]>([
    ['an unknown key', { ...BODY, color: '#ff0000' }],
    ['a free colour', { ...BODY, theme: 'red' }],
    ['an unknown glyph', { ...BODY, icon: 'skull' }],
    ['text in one language', { ...BODY, textRu: null }],
    ['an http link', { ...BODY, button: { ...BODY.button, href: 'http://ggpin.uz/' } }],
    ['a javascript link', { ...BODY, button: { ...BODY.button, href: 'javascript:alert(1)' } }],
    ['a protocol-relative link', { ...BODY, button: { ...BODY.button, href: '//evil.test/' } }],
    ['an IP literal link', { ...BODY, button: { ...BODY.button, href: 'https://10.0.0.1/' } }],
    [
      'a punycode link',
      { ...BODY, button: { ...BODY.button, href: 'https://xn--80ak6aa92e.com/' } },
    ],
    ['a sortOrder above 9999', { ...BODY, sortOrder: 10_000 }],
    ['a 121-character title', { ...BODY, titleUz: 'x'.repeat(121) }],
    ...hrefCases,
  ])('refuses %s: 400, nothing written', async (_name, body) => {
    const res = await send(owner, 'POST', 'banners', body);
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).code).toBe('VALIDATION_ERROR');
    expect(await t.db().banner.count()).toBe(0);
  });

  // Audit M-1: an edit cannot point an existing banner at another host either.
  it.each(hrefCases)('an edit to %s: 400, the banner unchanged', async (_name, body) => {
    const id = await create(owner);
    const res = await send(owner, 'PATCH', `banners/${id}`, body);
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).code).toBe('VALIDATION_ERROR');
    const stored = await t.db().banner.findUniqueOrThrow({ where: { id } });
    expect(stored.href).toBe(BODY.button.href);
  });

  it('a link to the brand domain, a subdomain of it or t.me is accepted', async () => {
    for (const href of ACCEPTED_EXTERNAL_BANNER_HREFS) {
      const made = answer(await send(owner, 'POST', 'banners', withHref(href)));
      expect(made.banner.button?.href).toBe(href);
    }
  });

  it('a picture must be uploaded (MEDIA_NOT_FOUND); an uploaded one is served as /media/', async () => {
    const missing = await send(owner, 'POST', 'banners', { ...BODY, imageSha256: 'a'.repeat(64) });
    expect(missing.statusCode).toBe(400);
    expect(fieldsOf(missing)).toEqual([{ path: 'imageSha256', code: 'MEDIA_NOT_FOUND' }]);
    const picture = distinctPicture(PNG_1X1).toString('base64');
    const uploaded = await send(owner, 'POST', 'media', { fileBase64: picture });
    const sha256 = dataOf<{ media: { sha256: string } }>(uploaded).media.sha256;
    shas.push(sha256);
    const made = answer(await send(owner, 'POST', 'banners', { ...BODY, imageSha256: sha256 }));
    expect(made.banner.image).toEqual({
      sha256,
      mime: 'image/png',
      url: `/media/${sha256}.png`,
    });
    const [shown] = await store('uz');
    expect(shown?.imageUrl).toBe(`/media/${sha256}.png`);
  });

  it(`at ${String(BANNER_MAX_COUNT)} banners a create is BANNER_LIMIT`, async () => {
    await t.db().banner.createMany({
      data: Array.from({ length: BANNER_MAX_COUNT }, (_, i) => ({
        titleUz: `E2E ${String(i)}`,
        titleRu: `E2E ${String(i)}`,
        theme: 'soft',
      })),
    });
    const res = await send(owner, 'POST', 'banners', BODY);
    expect(res.statusCode).toBe(400);
    expect(fieldsOf(res)).toEqual([{ path: 'banner', code: 'BANNER_LIMIT' }]);
    expect(await t.db().banner.count()).toBe(BANNER_MAX_COUNT);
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
