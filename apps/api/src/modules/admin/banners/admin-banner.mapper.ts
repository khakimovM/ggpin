import type { Prisma } from '@repo/db';
import {
  BannerIconSchema,
  BannerThemeSchema,
  MediaMimeSchema,
  mediaPathOf,
  type AdminBanner,
  type AdminBannerBody,
  type AdminBannerButton,
  type BannerIcon,
  type BannerTheme,
} from '@repo/shared';
import { AppError } from '../../../common/exceptions/app-error';
import type { AdminBannerSource, BannerData } from './admin-banner.repository';

/** The stored theme (CHECK Banner_values_check): anything else is a broken row. */
export function bannerThemeOf(value: string): BannerTheme {
  const theme = BannerThemeSchema.safeParse(value);
  if (!theme.success) throw new AppError('INTERNAL_ERROR');
  return theme.data;
}

export function bannerIconOf(value: string | null): BannerIcon | null {
  if (value === null) return null;
  const icon = BannerIconSchema.safeParse(value);
  if (!icon.success) throw new AppError('INTERNAL_ERROR');
  return icon.data;
}

function buttonOf(row: BannerData): AdminBannerButton | null {
  if (row.href === null || row.buttonTextUz === null || row.buttonTextRu === null) return null;
  return { textUz: row.buttonTextUz, textRu: row.buttonTextRu, href: row.href };
}

/**
 * The stored picture (FK to MediaAsset, whose CHECK keeps the type list). A picture whose type the
 * list does not know is a broken row, as a theme outside the list: never shown as «no picture»,
 * because the panel sends the banner back whole and would then clear the picture (audit L-2).
 */
export function bannerImageOf(row: AdminBannerSource): AdminBanner['image'] {
  if (row.imageSha256 === null) return null;
  const mime = MediaMimeSchema.safeParse(row.image?.mime);
  if (!mime.success) throw new AppError('INTERNAL_ERROR');
  return {
    sha256: row.imageSha256,
    mime: mime.data,
    url: mediaPathOf(row.imageSha256, mime.data),
  };
}

/** The panel's view of one banner (the list, the detail and every write's answer). */
export function toAdminBanner(row: AdminBannerSource): AdminBanner {
  return {
    id: row.id,
    titleUz: row.titleUz,
    titleRu: row.titleRu,
    textUz: row.textUz,
    textRu: row.textRu,
    button: buttonOf(row),
    image: bannerImageOf(row),
    icon: bannerIconOf(row.icon),
    theme: bannerThemeOf(row.theme),
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The columns of a body (the whole banner; `reason` goes to the audit row). */
export function bannerData(body: AdminBannerBody): BannerData {
  return {
    titleUz: body.titleUz,
    titleRu: body.titleRu,
    textUz: body.textUz,
    textRu: body.textRu,
    buttonTextUz: body.button?.textUz ?? null,
    buttonTextRu: body.button?.textRu ?? null,
    href: body.button?.href ?? null,
    imageSha256: body.imageSha256,
    icon: body.icon,
    theme: body.theme,
    sortOrder: body.sortOrder,
    isActive: body.isActive,
  };
}

/** The stored columns of a row, in the same shape as `bannerData`. */
export function storedBanner(row: AdminBannerSource): BannerData {
  return {
    titleUz: row.titleUz,
    titleRu: row.titleRu,
    textUz: row.textUz,
    textRu: row.textRu,
    buttonTextUz: row.buttonTextUz,
    buttonTextRu: row.buttonTextRu,
    href: row.href,
    imageSha256: row.imageSha256,
    icon: row.icon,
    theme: row.theme,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
  };
}

/** The banner as its audit row keeps it (owner-written content, no user data). */
export function auditBanner(data: BannerData): Prisma.InputJsonObject {
  return { ...data };
}

/** Whether two banners differ in any column (key order is fixed by BannerData). */
export function bannerChanged(before: BannerData, after: BannerData): boolean {
  return (Object.keys(after) as (keyof BannerData)[]).some((key) => before[key] !== after[key]);
}
