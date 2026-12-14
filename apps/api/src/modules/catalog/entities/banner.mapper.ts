import type { Prisma } from '@repo/db';
import {
  BannerIconSchema,
  BannerThemeSchema,
  MediaMimeSchema,
  mediaPathOf,
  type CatalogBanner,
  type CatalogLocaleQuery,
} from '@repo/shared';

export const PUBLIC_BANNER_SELECT = {
  id: true,
  titleUz: true,
  titleRu: true,
  textUz: true,
  textRu: true,
  buttonTextUz: true,
  buttonTextRu: true,
  href: true,
  imageSha256: true,
  icon: true,
  theme: true,
  image: { select: { mime: true } },
} as const satisfies Prisma.BannerSelect;

export type PublicBannerRow = Prisma.BannerGetPayload<{ select: typeof PUBLIC_BANNER_SELECT }>;

/**
 * One active banner in the asked language, or null for a row the store must not draw (a theme or
 * glyph the CHECK would refuse: a broken row is left out, never shown half-styled).
 */
export function toCatalogBanner(
  row: PublicBannerRow,
  locale: CatalogLocaleQuery['locale'],
): CatalogBanner | null {
  const theme = BannerThemeSchema.safeParse(row.theme);
  const icon = row.icon === null ? null : BannerIconSchema.safeParse(row.icon);
  if (!theme.success || (icon !== null && !icon.success)) return null;
  const mime = MediaMimeSchema.safeParse(row.image?.mime);
  const uz = locale === 'uz';
  const label = uz ? row.buttonTextUz : row.buttonTextRu;
  return {
    id: row.id,
    title: uz ? row.titleUz : row.titleRu,
    text: uz ? row.textUz : row.textRu,
    imageUrl:
      row.imageSha256 !== null && mime.success ? mediaPathOf(row.imageSha256, mime.data) : null,
    icon: icon === null ? null : icon.data,
    theme: theme.data,
    cta: row.href === null || label === null ? null : { label, href: row.href },
  };
}
