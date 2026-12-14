import type { BannerIcon } from '@repo/shared';
import { BANNER_ICON_GLYPHS, Icon, cn } from '@repo/ui';

interface Props {
  /** The uploaded picture's source; drawn instead of the glyph when there is one. */
  imageSrc: string | null;
  icon: BannerIcon | null;
  /** Icon size in px; the «1%» text scales with it. */
  size: number;
  className?: string;
}

/**
 * What the round badge at the banner's right edge holds, as the store draws it (web
 * PromoCarousel): the picture, else the «1%» of the referral banner or an icon. Decorative.
 */
export function BannerGlyph({ imageSrc, icon, size, className }: Props) {
  if (imageSrc !== null) {
    return <img src={imageSrc} alt="" className={cn('size-full object-cover', className)} />;
  }
  if (icon === null) return null;
  if (icon === 'percent') {
    return (
      <span
        className={cn('font-display leading-none font-bold tracking-[-.04em]', className)}
        style={{ fontSize: Math.round(size * 0.73) }}
      >
        1%
      </span>
    );
  }
  return <Icon icon={BANNER_ICON_GLYPHS[icon]} size={size} className={className} />;
}
