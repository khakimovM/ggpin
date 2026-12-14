import { BANNER_MAX_COUNT } from '@repo/shared';
import { PNG_1X1, distinctPicture } from '../../media/__tests__/media-fixtures';
import { fieldsOf } from './admin-broadcast.e2e-kit';
import { ACCEPTED_EXTERNAL_BANNER_HREFS, REFUSED_BANNER_HREFS } from './admin-banner.e2e-hrefs';
import { BODY, useBannerE2e } from './admin-banner.e2e-kit';
import { dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// docs/04 «Bannerlar»: what a banner write refuses (400, nothing written), the uploaded picture
// and the BANNER_LIMIT (also under concurrent creates, counted under the create lock).
const { t, kit, shas, send, answer, create, store } = useBannerE2e();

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

  const fillTo = (count: number) =>
    t.db().banner.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        titleUz: `E2E ${String(i)}`,
        titleRu: `E2E ${String(i)}`,
        theme: 'soft',
      })),
    });

  it(`at ${String(BANNER_MAX_COUNT)} banners a create is BANNER_LIMIT`, async () => {
    await fillTo(BANNER_MAX_COUNT);
    const res = await send(owner, 'POST', 'banners', BODY);
    expect(res.statusCode).toBe(400);
    expect(fieldsOf(res)).toEqual([{ path: 'banner', code: 'BANNER_LIMIT' }]);
    expect(await t.db().banner.count()).toBe(BANNER_MAX_COUNT);
  });

  it('two creates at once with one place left: exactly one wins, the other is BANNER_LIMIT', async () => {
    await fillTo(BANNER_MAX_COUNT - 1);
    const [a, b] = await Promise.all([
      send(owner, 'POST', 'banners', BODY),
      send(owner, 'POST', 'banners', { ...BODY, titleUz: 'Ikkinchi' }),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 400]);
    const refused = a.statusCode === 400 ? a : b;
    expect(fieldsOf(refused)).toEqual([{ path: 'banner', code: 'BANNER_LIMIT' }]);
    expect(await t.db().banner.count()).toBe(BANNER_MAX_COUNT);
  });
});
