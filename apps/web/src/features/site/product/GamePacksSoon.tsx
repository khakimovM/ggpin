import type { Locale } from '@repo/shared';
import { cn, Icon } from '@repo/ui';
import { getTranslations } from 'next-intl/server';
import { glyphLook } from './product-glyphs';
import { PICKER_CARD, PICKER_HEAD, PICKER_NOTE, PICKER_ROW, PICKER_ROWS } from './product-styles';
import type { SeoProduct } from './seo-products';

/**
 * The packs of a game that is not on sale yet: the package list of the design without prices,
 * choices or a buy button, and a note that says why. It has the rows and the sizes of the real
 * list, so the placeholder (BuyPanelSkeleton) stands in for both.
 */
export async function GamePacksSoon({ locale, seo }: { locale: Locale; seo: SeoProduct }) {
  const [game, copy] = await Promise.all([
    getTranslations({ locale, namespace: 'site.product.game' }),
    getTranslations({ locale, namespace: `site.product.${seo.contentKey}` }),
  ]);
  const look = glyphLook(seo.glyph);

  return (
    <div className={PICKER_CARD}>
      <div aria-hidden="true" className={cn(PICKER_HEAD, 'text-foreground-muted')}>
        <span>{copy('packages.amount')}</span>
      </div>
      <ul aria-label={copy('packages.label')} className={cn(PICKER_ROWS, 'm-0 list-none p-0')}>
        {(seo.packs ?? []).map((quantity) => (
          <li key={quantity} className={cn(PICKER_ROW, 'border-transparent')}>
            <span
              aria-hidden="true"
              className={cn(
                'grid size-8 flex-none place-items-center rounded-sm',
                look.box,
                look.glyph,
              )}
            >
              <Icon icon={look.icon} size={16} />
            </span>
            <span className="min-w-0 text-base leading-[22px] font-extrabold tabular-nums">
              {copy('packages.pack', { count: quantity })}
            </span>
          </li>
        ))}
      </ul>
      <p className={cn(PICKER_NOTE, 'text-foreground-muted')}>{game('soon')}</p>
    </div>
  );
}
