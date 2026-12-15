import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expectCheck, expectPrismaCode } from './check-helpers';
import { db } from './client';

// Migration banner: Banner_values_check keeps every store banner inside the admin body's bounds
// (texts, the uz/ru pair, the button triple, an internal path or https link, the theme and glyph
// lists, sortOrder 0..9999), and a banner's picture is an uploaded MediaAsset (FK, RESTRICT).

const row = {
  titleUz: 'Sarlavha',
  titleRu: 'Заголовок',
  textUz: 'Matn',
  textRu: 'Текст',
  buttonTextUz: 'Ochish',
  buttonTextRu: 'Открыть',
  href: '/store/profile',
  icon: 'gift',
  theme: 'primary',
  sortOrder: 0,
};

/** The INSERT of the two default banners, as the migration runs it. */
function seedBlock(): string {
  const sql = readFileSync(
    new URL('../prisma/migrations/20261214100000_banner/migration.sql', import.meta.url),
    'utf8',
  );
  const from = sql.indexOf('INSERT INTO "Banner"');
  if (from < 0) throw new Error('banner seed not found in the migration');
  return sql.slice(from);
}

describe('Banner (store banners)', () => {
  it('accepts a full banner, a bare one and the edges', async () => {
    await db.banner.create({ data: row });
    await db.banner.create({
      data: {
        titleUz: 'x',
        titleRu: 'y',
        theme: 'soft',
        sortOrder: 9999,
        isActive: false,
      },
    });
    await db.banner.create({
      data: { ...row, titleUz: 'x'.repeat(120), href: 'https://t.me/ggpin_bot', icon: null },
    });
    await db.banner.create({ data: { ...row, href: '/' } });
  });

  it.each([
    ['an empty title', { titleUz: '' }],
    ['a 121-character title', { titleRu: 'x'.repeat(121) }],
    ['a text in one language only', { textRu: null }],
    ['a 301-character text', { textUz: 'x'.repeat(301) }],
    ['a button without its link', { href: null }],
    ['a link without its button texts', { buttonTextUz: null, buttonTextRu: null }],
    ['a 33-character button text', { buttonTextUz: 'x'.repeat(33) }],
    ['an http link', { href: 'http://ggpin.uz/' }],
    ['a javascript link', { href: 'javascript:alert(1)' }],
    ['a protocol-relative link', { href: '//evil.test/' }],
    ['a backslash link', { href: '/\\evil.test' }],
    ['a link with a space', { href: '/store profile' }],
    ['a relative link', { href: 'store/profile' }],
    ['a bare https://', { href: 'https://' }],
    ['a link longer than 512', { href: `/${'a'.repeat(512)}` }],
    ['a free colour', { theme: '#ff0000' }],
    ['an unknown glyph', { icon: 'skull' }],
    ['a negative sortOrder', { sortOrder: -1 }],
    ['a sortOrder above 9999', { sortOrder: 10_000 }],
  ])('refuses %s', async (_name, change) => {
    await expectCheck(db.banner.create({ data: { ...row, ...change } }), 'Banner_values_check');
  });

  it('a picture must be an uploaded MediaAsset, which then cannot go away', async () => {
    await expectPrismaCode(
      db.banner.create({ data: { ...row, imageSha256: 'a'.repeat(64) } }),
      'P2003',
    );
    const admin = await db.adminUser.create({
      data: { telegramId: 42n, name: 'a', role: 'OWNER' },
    });
    const bytes = Buffer.from([1, 2, 3]);
    const sha256 = 'b'.repeat(64);
    await db.$executeRaw`INSERT INTO "MediaAsset" ("id", "sha256", "mime", "bytes", "sizeBytes",
      "width", "height", "createdById") VALUES ('m1', ${sha256}, 'image/png', ${bytes}, 3, 1, 1,
      ${admin.id})`;
    await db.banner.create({ data: { ...row, imageSha256: sha256 } });
    await expectPrismaCode(db.mediaAsset.delete({ where: { sha256 } }), 'P2003');
  });

  it('the migration’s two default banners pass the check, and running it twice adds nothing', async () => {
    await db.$executeRawUnsafe(seedBlock());
    await db.$executeRawUnsafe(seedBlock());
    const rows = await db.banner.findMany({ orderBy: { sortOrder: 'asc' } });
    expect(rows.map((banner) => [banner.id, banner.theme, banner.icon, banner.href])).toEqual([
      ['banner-default-referral', 'primary', 'percent', '/store/profile'],
      ['banner-default-gift', 'premium', 'gift', '/store/products/telegram-premium'],
    ]);
    expect(rows.every((banner) => banner.isActive)).toBe(true);
  });
});
