import type { Locale } from '@repo/shared';
import { cn } from '@repo/ui';
import { getTranslations } from 'next-intl/server';
import { LANDING_CONTAINER } from '../landing/landing-styles';
import { PRODUCT_H2, PRODUCT_SECTION_Y } from './product-styles';
import { StepCards } from './StepCards';
import type { SeoProduct } from './seo-products';

const STEPS = ['s1', 's2', 's3'] as const;

/** Site.dc.html "qanday sotib olinadi": three numbered cards on the page's own copy. */
export async function HowToBuy({ locale, seo }: { locale: Locale; seo: SeoProduct }) {
  const copy = await getTranslations({ locale, namespace: `site.product.${seo.contentKey}` });
  // The three steps are the same for every game, only the id it asks for differs.
  const game = await getTranslations({ locale, namespace: 'site.product.game.how' });
  const isGame = seo.packs !== undefined;
  const steps = STEPS.map((step) =>
    isGame
      ? {
          title: game(`${step}.title`),
          text: step === 's1' ? game('s1.text', { id: copy('idName') }) : game(`${step}.text`),
        }
      : { title: copy(`how.${step}.title`), text: copy(`how.${step}.text`) },
  );

  return (
    <section
      aria-labelledby="product-how"
      className={cn(PRODUCT_SECTION_Y, 'border-y border-border bg-surface')}
    >
      <div className={cn(LANDING_CONTAINER, 'flex flex-col gap-7')}>
        <h2 id="product-how" className={PRODUCT_H2}>
          {copy('how.title')}
        </h2>
        <StepCards steps={steps} />
      </div>
    </section>
  );
}
