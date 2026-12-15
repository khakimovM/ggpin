import { CatalogBannerSchema } from '@repo/shared';
import { toCatalogBanner, type PublicBannerRow } from '../entities/banner.mapper';

const SHA = 'f'.repeat(64);

const row: PublicBannerRow = {
  id: 'banner-default-referral',
  titleUz: 'Do‘stlaringizni taklif qiling',
  titleRu: 'Приглашайте друзей',
  textUz: 'Havolani oling.',
  textRu: 'Возьмите ссылку.',
  buttonTextUz: 'Havolani olish',
  buttonTextRu: 'Получить ссылку',
  href: '/store/profile',
  imageSha256: null,
  icon: 'percent',
  theme: 'primary',
  image: null,
};

describe('toCatalogBanner (GET /catalog/banners)', () => {
  it('gives the asked language only, in the public shape', () => {
    const uz = toCatalogBanner(row, 'uz');
    expect(uz).toEqual({
      id: row.id,
      title: 'Do‘stlaringizni taklif qiling',
      text: 'Havolani oling.',
      imageUrl: null,
      icon: 'percent',
      theme: 'primary',
      cta: { label: 'Havolani olish', href: '/store/profile' },
    });
    const ru = toCatalogBanner(row, 'ru');
    expect(ru).toMatchObject({ title: 'Приглашайте друзей', cta: { label: 'Получить ссылку' } });
    expect(CatalogBannerSchema.safeParse(uz).success).toBe(true);
    expect(CatalogBannerSchema.safeParse(ru).success).toBe(true);
  });

  it('no button and no text are null; a picture is its /media/ path', () => {
    const bare = {
      ...row,
      textUz: null,
      textRu: null,
      buttonTextUz: null,
      buttonTextRu: null,
      href: null,
      icon: null,
      imageSha256: SHA,
      image: { mime: 'image/webp' },
    };
    expect(toCatalogBanner(bare, 'uz')).toMatchObject({
      text: null,
      cta: null,
      icon: null,
      imageUrl: `/media/${SHA}.webp`,
    });
  });

  it.each(['https://ggpin.uz.evil.com/', 'https://example.com/', '/%2F%2Fevil.test', '/ru/store'])(
    'a stored link the shared rule refuses (%s) loses its button',
    (href) => {
      const banner = toCatalogBanner({ ...row, href }, 'uz');
      expect(banner).toMatchObject({ id: row.id, cta: null });
      expect(CatalogBannerSchema.safeParse(banner).success).toBe(true);
    },
  );

  it('a row with a theme or glyph outside the lists is left out, never drawn half-styled', () => {
    expect(toCatalogBanner({ ...row, theme: 'red' }, 'uz')).toBeNull();
    expect(toCatalogBanner({ ...row, icon: 'skull' }, 'uz')).toBeNull();
  });
});
