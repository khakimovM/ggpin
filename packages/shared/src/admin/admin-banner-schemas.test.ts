import { describe, expect, it } from 'vitest';
import { BRAND } from '../brand';
import {
  BANNER_EXTERNAL_HOSTS,
  BANNER_HREF_MAX_LENGTH,
  CatalogBannerSchema,
  isAllowedBannerHost,
  isBannerHref,
} from '../catalog/banner-schemas';
import {
  AdminBannerBodySchema,
  AdminBannerDeleteBodySchema,
  AdminBannerDeleteResponseSchema,
  AdminBannerSchema,
  type AdminBannerBody,
} from './admin-banner-schemas';

const SHA = 'a'.repeat(64);

const body = (extra: Partial<Record<keyof AdminBannerBody, unknown>> = {}): unknown => ({
  titleUz: 'Do‘stlaringizni taklif qiling',
  titleRu: 'Приглашайте друзей',
  textUz: 'Havolani Profil sahifasida oling.',
  textRu: 'Ссылка — в разделе «Профиль».',
  button: { textUz: 'Havolani olish', textRu: 'Получить ссылку', href: '/store/profile' },
  imageSha256: null,
  icon: 'percent',
  theme: 'primary',
  sortOrder: 10,
  isActive: true,
  ...extra,
});

const ok = (value: unknown) => AdminBannerBodySchema.safeParse(value).success;

describe('banner link (isBannerHref)', () => {
  it.each([
    '/store/profile',
    '/store/products/telegram-premium',
    '/store?category=games',
    '/store#top',
    '/store/products/a%20b',
    '/russia',
    '/uzum/store',
    'https://t.me/ggpin_bot',
    'https://ggpin.uz/store',
    'https://ggpin.uz/',
    'https://www.ggpin.uz/a?b=c',
    'https://shop.ggpin.uz/x#y',
  ])('accepts %s', (href) => {
    expect(isBannerHref(href)).toBe(true);
  });

  it('takes the allowed domain from the brand constant', () => {
    expect(BANNER_EXTERNAL_HOSTS).toEqual([
      { host: BRAND.domain, subdomains: true },
      { host: 't.me', subdomains: false },
    ]);
    expect(isBannerHref(`https://${BRAND.domain}/store`)).toBe(true);
  });

  // M-1: an external link leads only to the brand's own domain (and its subdomains) or t.me.
  it.each([
    ['another site', 'https://example.com/a?b=c'],
    ['brand domain as a prefix of another host', 'https://ggpin.uz.evil.com/'],
    ['brand domain inside a label', 'https://evilggpin.uz/'],
    ['brand domain with a trailing dot', 'https://ggpin.uz./'],
    ['subdomain with a trailing dot', 'https://www.ggpin.uz./'],
    ['empty label before the domain', 'https://.ggpin.uz/'],
    ['empty label inside', 'https://a..ggpin.uz/'],
    ['localhost with a trailing dot', 'https://localhost./'],
    ['IP through a wildcard DNS', 'https://127.0.0.1.nip.io/'],
    ['subdomain of t.me', 'https://evil.t.me/'],
    ['t.me as a prefix', 'https://t.me.evil.com/'],
    ['telegram.me (not on the list)', 'https://telegram.me/ggpin_bot'],
    ['upper-case brand host (not canonical)', 'https://GGPIN.UZ/'],
    ['user info before the brand', 'https://evil.com@ggpin.uz/'],
    ['port on the brand host', 'https://ggpin.uz:443x/'],
  ])('refuses an external host: %s', (_name, href) => {
    expect(isBannerHref(href)).toBe(false);
  });

  it('host check: exact match or a dot-suffix subdomain only', () => {
    expect(isAllowedBannerHost('ggpin.uz')).toBe(true);
    expect(isAllowedBannerHost('a.b.ggpin.uz')).toBe(true);
    expect(isAllowedBannerHost('t.me')).toBe(true);
    expect(isAllowedBannerHost('x.t.me')).toBe(false);
    expect(isAllowedBannerHost('xggpin.uz')).toBe(false);
    expect(isAllowedBannerHost('ggpin.uz.')).toBe(false);
    expect(isAllowedBannerHost('ggpin.uz.evil.com')).toBe(false);
    expect(isAllowedBannerHost('')).toBe(false);
  });

  // L-1: an internal path that a decoding hop or the web's locale prefix would turn into another one.
  it.each([
    ['escaped slash', '/%2F%2Fevil.test'],
    ['escaped slash, lower case', '/store%2fprofile'],
    ['escaped backslash', '/%5Cevil.test'],
    ['escaped backslash, lower case', '/store%5cx'],
    ['escaped NUL', '/store%00'],
    ['escaped control (unit separator)', '/store%1F'],
    ['escaped control, lower case', '/store%0a'],
    ['escaped DEL', '/store%7F'],
    ['escape in the query', '/store?next=%2F%2Fevil.test'],
    ['broken escape', '/store%'],
    ['broken escape (one digit)', '/store%A'],
    ['broken UTF-8 escape', '/store%E0%A4'],
    ['not hex', '/store%zz'],
    ['uz locale prefix', '/uz/store'],
    ['ru locale prefix', '/ru/store#top'],
    ['locale alone', '/ru'],
    ['locale with a query', '/uz?x=1'],
    ['upper-case locale', '/RU/store'],
    ['escaped locale', '/%72u/store'],
  ])('refuses an internal path: %s', (_name, href) => {
    expect(isBannerHref(href)).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['protocol-relative', '//evil.test/x'],
    ['backslash host', '/\\evil.test'],
    ['backslash inside', '/store\\profile'],
    ['space', '/store profile'],
    ['newline', '/store\n'],
    ['dot segments (not canonical)', '/store/../admin'],
    ['non-ASCII path (not canonical)', '/do‘kon'],
    ['no leading slash', 'store/profile'],
    ['http', 'http://ggpin.uz/'],
    ['javascript', 'javascript:alert(1)'],
    ['data', 'data:text/html,x'],
    ['user info', 'https://ggpin.uz@evil.test/'],
    ['IPv4 literal', 'https://127.0.0.1/'],
    ['IPv4 in hex (normalised to a literal)', 'https://0x7f.1/'],
    ['IPv6 literal', 'https://[::1]/'],
    ['punycode', 'https://xn--ggpn-9ta.uz/'],
    ['punycode label inside', 'https://shop.xn--80ak6aa92e.com/'],
    ['Unicode host (written as punycode by WHATWG)', 'https://ггпин.uz/'],
    ['port', 'https://ggpin.uz:8443/'],
    ['no dot in host', 'https://localhost/'],
    ['not canonical (upper-case host)', 'https://GGPIN.uz/'],
    ['not canonical (no trailing slash)', 'https://ggpin.uz'],
  ])('refuses %s', (_name, href) => {
    expect(isBannerHref(href)).toBe(false);
  });

  // L-3: the web and the panel run this rule in browsers that lack `URL.canParse`.
  it('works without URL.canParse (missing before Safari 17)', () => {
    const original = Object.getOwnPropertyDescriptor(URL, 'canParse');
    Reflect.deleteProperty(URL, 'canParse');
    try {
      expect('canParse' in URL).toBe(false);
      expect(isBannerHref('https://t.me/ggpin_bot')).toBe(true);
      expect(isBannerHref('/store/profile')).toBe(true);
      expect(isBannerHref('https://ggpin.uz:443x/')).toBe(false);
      expect(isBannerHref('https://')).toBe(false);
    } finally {
      if (original !== undefined) Object.defineProperty(URL, 'canParse', original);
    }
  });

  it('refuses a link longer than the limit', () => {
    const long = `/store/${'a'.repeat(BANNER_HREF_MAX_LENGTH)}`;
    expect(isBannerHref(long)).toBe(false);
  });
});

describe('AdminBannerBodySchema', () => {
  it('accepts a whole banner, with or without text, button, picture and glyph', () => {
    expect(ok(body())).toBe(true);
    expect(ok(body({ textUz: null, textRu: null, button: null, icon: null }))).toBe(true);
    expect(ok(body({ imageSha256: SHA, reason: 'yangi aksiya banneri' }))).toBe(true);
  });

  it('is strict: an unknown key, a missing field or a free colour is a 400', () => {
    expect(ok({ ...(body() as object), color: '#ff0000' })).toBe(false);
    expect(ok(body({ theme: 'red' }))).toBe(false);
    expect(ok(body({ theme: 'bg-[url(x)]' }))).toBe(false);
    expect(ok(body({ icon: 'skull' }))).toBe(false);
    const { sortOrder: _sortOrder, ...partial } = body() as Record<string, unknown>;
    expect(ok(partial)).toBe(false);
  });

  it('keeps the text in both languages or in neither', () => {
    expect(ok(body({ textUz: null }))).toBe(false);
    expect(ok(body({ textRu: null }))).toBe(false);
  });

  it('bounds texts and refuses invisible characters', () => {
    expect(ok(body({ titleUz: 'x'.repeat(120) }))).toBe(true);
    expect(ok(body({ titleUz: 'x'.repeat(121) }))).toBe(false);
    expect(ok(body({ titleUz: '   ' }))).toBe(false);
    expect(ok(body({ titleRu: 'a‮b' }))).toBe(false);
    expect(ok(body({ textUz: 'x'.repeat(301) }))).toBe(false);
    expect(ok(body({ textUz: 'line\nbreak' }))).toBe(false);
    const button = { textUz: 'x'.repeat(33), textRu: 'Ок', href: '/store' };
    expect(ok(body({ button }))).toBe(false);
  });

  it('checks the button link and the picture hash', () => {
    const button = (href: string) => ({ textUz: 'Ochish', textRu: 'Открыть', href });
    expect(ok(body({ button: button('https://t.me/ggpin_bot') }))).toBe(true);
    expect(ok(body({ button: button('//evil.test') }))).toBe(false);
    expect(ok(body({ button: button('https://1.2.3.4/') }))).toBe(false);
    expect(ok(body({ imageSha256: 'A'.repeat(64) }))).toBe(false);
    expect(ok(body({ imageSha256: '/media/x.png' }))).toBe(false);
  });

  it('bounds sortOrder to 0..9999 integers', () => {
    expect(ok(body({ sortOrder: 0 }))).toBe(true);
    expect(ok(body({ sortOrder: 9999 }))).toBe(true);
    expect(ok(body({ sortOrder: -1 }))).toBe(false);
    expect(ok(body({ sortOrder: 10_000 }))).toBe(false);
    expect(ok(body({ sortOrder: 1.5 }))).toBe(false);
  });

  it('delete takes only an optional reason', () => {
    expect(AdminBannerDeleteBodySchema.safeParse({}).success).toBe(true);
    expect(AdminBannerDeleteBodySchema.safeParse({ reason: 'eski aksiya tugadi' }).success).toBe(
      true,
    );
    expect(AdminBannerDeleteBodySchema.safeParse({ force: true }).success).toBe(false);
    const answer = { id: 'b1', auditId: null, applied: false };
    expect(AdminBannerDeleteResponseSchema.safeParse(answer).success).toBe(true);
  });
});

describe('AdminBannerSchema (the panel reads)', () => {
  const row = {
    id: 'banner-default-referral',
    titleUz: 'Sarlavha',
    titleRu: 'Заголовок',
    textUz: null,
    textRu: null,
    button: { textUz: 'Ochish', textRu: 'Открыть', href: 'https://example.com/' },
    image: null,
    icon: null,
    theme: 'soft',
    sortOrder: 10,
    isActive: true,
    createdAt: '2026-12-14T10:00:00.000Z',
    updatedAt: '2026-12-14T10:00:00.000Z',
  };

  it('a stored link the write rule refuses still parses (one old row never breaks the list)', () => {
    expect(isBannerHref(row.button.href)).toBe(false);
    expect(AdminBannerSchema.safeParse(row).success).toBe(true);
    // The write body keeps the strict rule.
    expect(ok(body({ button: row.button }))).toBe(false);
  });

  it('the stored link is still bounded and non-empty', () => {
    const withHref = (href: string) => ({ ...row, button: { ...row.button, href } });
    expect(AdminBannerSchema.safeParse(withHref('')).success).toBe(false);
    const long = `/${'a'.repeat(BANNER_HREF_MAX_LENGTH)}`;
    expect(AdminBannerSchema.safeParse(withHref(long)).success).toBe(false);
  });
});

describe('CatalogBannerSchema (public)', () => {
  it('describes one banner in one language; a picture is a /media/ path', () => {
    const banner = {
      id: 'banner-default-referral',
      title: 'Приглашайте друзей',
      text: null,
      imageUrl: `/media/${SHA}.png`,
      icon: null,
      theme: 'soft',
      cta: { label: 'Открыть', href: '/store/profile' },
    };
    expect(CatalogBannerSchema.safeParse(banner).success).toBe(true);
    expect(
      CatalogBannerSchema.safeParse({ ...banner, imageUrl: 'https://x.test/a.png' }).success,
    ).toBe(false);
    const evil = { ...banner, cta: { label: 'x', href: 'javascript:alert(1)' } };
    expect(CatalogBannerSchema.safeParse(evil).success).toBe(false);
  });
});
