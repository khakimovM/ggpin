import type { AdminBanner } from '@repo/shared';
import { BANNER_THEME_CLASSES, cn } from '@repo/ui';
import { useTranslations } from 'use-intl';
import { adminMediaSrc } from '../catalog/product-image-file';
import { BannerGlyph } from './BannerGlyph';

/**
 * The list's small picture of a banner: its colour with the round badge (picture or glyph) at the
 * right, as on the store. The colour is told in words too (screen readers, never colour alone).
 */
export function BannerThumb({ banner }: { banner: Pick<AdminBanner, 'theme' | 'icon' | 'image'> }) {
  const t = useTranslations();
  const look = BANNER_THEME_CLASSES[banner.theme];
  const imageSrc = banner.image === null ? null : adminMediaSrc(banner.image.url);
  const hasGlyph = banner.image !== null || banner.icon !== null;
  return (
    <span
      role="img"
      aria-label={t('admin.banner.list.thumb', { theme: t(`admin.banner.theme.${banner.theme}`) })}
      className={cn(
        'relative flex h-10 w-[72px] items-center overflow-hidden rounded-[9px] border border-border',
        look.surface,
      )}
    >
      <span aria-hidden="true" className="ml-2 h-1.5 w-6 rounded-full bg-current opacity-70" />
      {hasGlyph ? (
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center overflow-hidden rounded-full',
            look.glyphSurface,
          )}
        >
          <BannerGlyph imageSrc={imageSrc} icon={banner.icon} size={14} />
        </span>
      ) : null}
    </span>
  );
}
