import { LOCALES, type Locale } from '@repo/shared';
import { MESSAGES } from '../../../i18n/messages';
import { SEO_PRODUCTS, type SeoGlyph } from '../product/seo-products';
import { ogCardFile, type OgCardName } from './og-path';

export interface OgCardData {
  file: string;
  name: OgCardName;
  locale: Locale;
  title: string;
  /** The line under the title: how it is paid for. */
  pay: string;
  /** The product's glyph; `null` on the site's own card (it draws the brand's mark). */
  glyph: SeoGlyph | null;
}

/** Every share picture of the site: its own and one per product, in both languages. */
export const OG_CARDS: readonly OgCardData[] = LOCALES.flatMap((locale) => {
  const { og, product } = MESSAGES[locale].site;
  const card = (name: OgCardName, title: string, glyph: SeoGlyph | null): OgCardData => ({
    file: ogCardFile(name, locale),
    name,
    locale,
    title,
    pay: og.pay,
    glyph,
  });
  return [
    card('home', og.home, null),
    ...SEO_PRODUCTS.map(({ contentKey, glyph }) =>
      card(contentKey, product[contentKey].heading, glyph),
    ),
  ];
});
