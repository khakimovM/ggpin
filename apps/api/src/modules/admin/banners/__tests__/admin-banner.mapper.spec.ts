import { AppError } from '../../../../common/exceptions/app-error';
import { bannerImageOf, toAdminBanner } from '../admin-banner.mapper';
import type { AdminBannerSource } from '../admin-banner.repository';

const SHA = 'c'.repeat(64);
const AT = new Date('2026-12-14T10:00:00.000Z');

const row: AdminBannerSource = {
  id: 'banner-1',
  titleUz: 'Sarlavha',
  titleRu: 'Заголовок',
  textUz: null,
  textRu: null,
  buttonTextUz: null,
  buttonTextRu: null,
  href: null,
  imageSha256: SHA,
  icon: null,
  theme: 'primary',
  sortOrder: 10,
  isActive: true,
  createdAt: AT,
  updatedAt: AT,
  image: { mime: 'image/webp' },
};

describe('admin banner picture (audit L-2)', () => {
  it('a stored picture keeps its sha256, type and /media/ path', () => {
    expect(toAdminBanner(row).image).toEqual({
      sha256: SHA,
      mime: 'image/webp',
      url: `/media/${SHA}.webp`,
    });
  });

  it('no picture is null', () => {
    expect(bannerImageOf({ ...row, imageSha256: null, image: null })).toBeNull();
  });

  // The panel sends the banner back whole (edit, on/off switch): a picture shown as «none» would be
  // cleared by the next write. A broken row fails loudly instead, as a theme outside the list does.
  it.each([
    ['an unknown type', { mime: 'image/gif' }],
    ['a missing asset row', null],
  ])('a picture with %s is a broken row, never «no picture»', (_name, image) => {
    expect(() => toAdminBanner({ ...row, image })).toThrow(AppError);
  });
});
