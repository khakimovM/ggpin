import type { Locale } from '@repo/shared';
import { cn } from '@repo/ui';
import { getTranslations } from 'next-intl/server';
import { LANDING_CONTAINER } from '../landing/landing-styles';
import { PRODUCT_H2 } from './product-styles';
import { StepCards } from './StepCards';
import type { SeoProduct } from './seo-products';

/**
 * Where the player finds the id a game's top-up asks for: the step people get wrong, and a thing
 * they search for. Same cards as "how to buy". PUBG Mobile and Mobile Legends have the texts of the
 * approved design (Product.dc.html, sheets `gameid`, `gameid2`).
 */
export async function GameIdHelp({ locale, seo }: { locale: Locale; seo: SeoProduct }) {
  const copy = await getTranslations({ locale, namespace: `site.product.${seo.contentKey}` });

  return (
    <section aria-labelledby="product-id" className="pt-[clamp(48px,6vw,88px)]">
      <div className={cn(LANDING_CONTAINER, 'flex flex-col gap-7')}>
        <h2 id="product-id" className={PRODUCT_H2}>
          {copy('id.title')}
        </h2>
        <StepCards
          steps={[{ text: copy('id.s1') }, { text: copy('id.s2') }, { text: copy('id.s3') }]}
        />
      </div>
    </section>
  );
}
