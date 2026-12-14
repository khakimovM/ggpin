import { isBannerHref, type BannerIcon, type BannerTheme, type CatalogBanner } from '@repo/shared';

/** One slide of the catalog's banner strip, whatever its source (the API or the defaults). */
export interface PromoSlide {
  readonly id: string;
  readonly title: string;
  readonly text: string | null;
  /** `/media/...` of an uploaded picture; drawn in the round badge instead of the glyph. */
  readonly imageUrl: string | null;
  readonly icon: BannerIcon | null;
  readonly theme: BannerTheme;
  readonly cta: PromoCta | null;
}

export interface PromoCta {
  readonly label: string;
  /** An internal path already in the page language, or a public https URL. */
  readonly href: string;
  /** A link to another site: opens in a new tab, without the opener. */
  readonly external: boolean;
}

/** The texts of the two built-in banners (i18n `store.catalog.promo.{referral,gift}.*`). */
export interface DefaultPromoTexts {
  readonly referral: { title: string; sub: string; cta: string };
  readonly gift: { title: string; sub: string; cta: string };
}

/**
 * The banners the store drew before the admin panel managed them, and still draws when the
 * banners request fails: the referral 1% and, when Premium is on sale, the gift.
 */
export function defaultPromoSlides(
  texts: DefaultPromoTexts,
  links: { referralHref: string; giftHref: string | null },
): PromoSlide[] {
  const referral: PromoSlide = {
    id: 'referral',
    title: texts.referral.title,
    text: texts.referral.sub,
    imageUrl: null,
    icon: 'percent',
    theme: 'primary',
    cta: { label: texts.referral.cta, href: links.referralHref, external: false },
  };
  if (links.giftHref === null) return [referral];
  const gift: PromoSlide = {
    id: 'gift',
    title: texts.gift.title,
    text: texts.gift.sub,
    imageUrl: null,
    icon: 'gift',
    theme: 'premium',
    cta: { label: texts.gift.cta, href: links.giftHref, external: false },
  };
  return [referral, gift];
}

/**
 * The API banners as slides; an internal link gets the page-language prefix (`localize`). A link
 * the shared rule refuses (a broken row) loses its button rather than leading anywhere unchecked.
 */
export function apiPromoSlides(
  banners: readonly CatalogBanner[],
  localize: (path: `/${string}`) => string,
): PromoSlide[] {
  return banners.map((banner) => ({
    id: banner.id,
    title: banner.title,
    text: banner.text,
    imageUrl: banner.imageUrl,
    icon: banner.icon,
    theme: banner.theme,
    cta: ctaOf(banner.cta, localize),
  }));
}

function ctaOf(
  cta: CatalogBanner['cta'],
  localize: (path: `/${string}`) => string,
): PromoCta | null {
  if (cta === null || !isBannerHref(cta.href)) return null;
  const href = cta.href;
  if (isInternal(href)) return { label: cta.label, href: localize(href), external: false };
  return { label: cta.label, href, external: true };
}

function isInternal(href: string): href is `/${string}` {
  return href.startsWith('/');
}

/**
 * What the strip shows (owner decision 2026-12-14): null while the banners load (nothing, so the
 * defaults do not flash and get swapped); the API's banners when it answered, and null (no strip)
 * when the admin has no active banner, since the owner decides whether the store shows any; the
 * built-in defaults only when the request failed.
 */
export function chooseSlides(
  query: { readonly isPending: boolean; readonly data: readonly CatalogBanner[] | undefined },
  fromApi: (banners: readonly CatalogBanner[]) => PromoSlide[],
  defaults: () => PromoSlide[],
): PromoSlide[] | null {
  if (query.data !== undefined) {
    const slides = fromApi(query.data);
    return slides.length > 0 ? slides : null;
  }
  if (query.isPending) return null;
  return defaults();
}
