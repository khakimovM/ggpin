import { describe, expect, it } from 'vitest';
import {
  BANNER_HREF_MAX_LENGTH,
  CatalogBannerSchema,
  isBannerHref,
} from '../catalog/banner-schemas';
import {
  AdminBannerBodySchema,
  AdminBannerDeleteBodySchema,
  AdminBannerDeleteResponseSchema,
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
    '/ru/store#top',
    'https://t.me/ggpin_bot',
    'https://ggpin.uz/store',
    'https://example.com/a?b=c',
  ])('accepts %s', (href) => {
    expect(isBannerHref(href)).toBe(true);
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
