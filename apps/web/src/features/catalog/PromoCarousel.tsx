'use client';

import type { BannerIcon, BannerTheme } from '@repo/shared';
import {
  BANNER_ICON_GLYPHS,
  BANNER_THEME_CLASSES,
  HIT_AREA_44,
  HIT_AREA_44_Y,
  Icon,
  Skeleton,
} from '@repo/ui';
import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { ProductImage } from './ProductImage';
import type { PromoCta, PromoSlide } from './promo-banners';

export interface PromoCarouselProps {
  /** At least one slide: the admin's banners, or the built-in ones when the request failed. */
  slides: readonly PromoSlide[];
}

// The look is shared with the admin panel's preview (@repo/ui banner-look); the names match the
// shared lists, checked here at compile time.
const THEMES = BANNER_THEME_CLASSES satisfies Readonly<Record<BannerTheme, unknown>>;
const ICONS = BANNER_ICON_GLYPHS satisfies Readonly<
  Record<Exclude<BannerIcon, 'percent'>, unknown>
>;

function glyphOf(slide: PromoSlide): ReactNode {
  if (slide.imageUrl !== null) {
    return (
      <ProductImage src={slide.imageUrl} alt="" sizes="150px" decorative className="object-cover" />
    );
  }
  if (slide.icon === null) return null;
  // The referral banner's «1%» of the design.
  if (slide.icon === 'percent') {
    return (
      <span className="font-display text-[44px] leading-none font-bold tracking-[-.04em]">1%</span>
    );
  }
  return <Icon icon={ICONS[slide.icon]} size={60} />;
}

function CtaLink({ cta, className }: { cta: PromoCta; className: string }) {
  const content = (
    <>
      {cta.label}
      <Icon icon={ArrowRight} size={15} />
    </>
  );
  // Another site: a plain link in a new tab, without the opener or the referrer.
  if (cta.external) {
    return (
      <a href={cta.href} target="_blank" rel="noopener noreferrer" className={className}>
        {content}
      </a>
    );
  }
  return (
    <Link href={cta.href} className={className}>
      {content}
    </Link>
  );
}

/**
 * Store.dc.html catalog banner (web, desktop and tablet): the announcements in a strip that slides
 * (dur-slow, ease-standard) with dots under it. The banners come from the admin panel
 * (GET /catalog/banners); when that request fails, the built-in referral and gift banners
 * (promo-banners.ts). No active banner: no strip at all (CatalogView does not render it). Only the current slide is reachable by keyboard and screen reader; under
 * reduced motion the strip simply jumps.
 *
 * The strip never turns by itself, only by the dots (owner decision 2026-11-09, WCAG 2.2.2: moving
 * content that starts on its own needs a pause control, and a manual strip needs none).
 */
export function PromoCarousel({ slides }: PromoCarouselProps) {
  const t = useTranslations('store.catalog.promo');
  const [index, setIndex] = useState(0);
  const current = Math.min(index, slides.length - 1);

  return (
    <section
      aria-roledescription={t('roleCarousel')}
      aria-label={t('label')}
      className="hidden flex-col gap-2.5 md:flex"
      data-testid="promo"
    >
      <div className="overflow-hidden rounded-[24px]">
        <div
          className="flex transition-transform duration-slow ease-standard"
          style={{
            width: `${slides.length * 100}%`,
            transform: `translateX(-${(current * 100) / slides.length}%)`,
          }}
        >
          {slides.map((slide, position) => (
            <div
              key={slide.id}
              role="group"
              data-slide=""
              aria-roledescription={t('roleSlide')}
              aria-label={t('slide', { number: position + 1 })}
              aria-hidden={position === current ? undefined : true}
              inert={position === current ? undefined : true}
              style={{ width: `${100 / slides.length}%` }}
              className={`relative flex h-[200px] flex-col justify-center gap-2.5 overflow-hidden px-6 py-7 lg:h-[220px] lg:px-8 ${THEMES[slide.theme].surface}`}
            >
              <span className="relative z-10 max-w-[420px] font-display text-[22px] leading-[1.2] font-bold tracking-[-.03em] text-balance lg:max-w-[520px] lg:text-[26px]">
                {slide.title}
              </span>
              {slide.text === null ? null : (
                <span className="relative z-10 max-w-[440px] text-[15px] leading-[22px] font-semibold">
                  {slide.text}
                </span>
              )}
              {slide.cta === null ? null : (
                <CtaLink
                  cta={slide.cta}
                  className={`relative z-10 mt-1.5 flex h-10 items-center gap-1.5 self-start rounded-xl px-4 text-sm font-extrabold no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current ${HIT_AREA_44} ${THEMES[slide.theme].button}`}
                />
              )}
              {slide.imageUrl === null && slide.icon === null ? null : (
                <span
                  aria-hidden="true"
                  className={`absolute top-1/2 right-10 hidden size-[150px] -translate-y-1/2 -rotate-[10deg] place-items-center overflow-hidden rounded-full md:grid ${THEMES[slide.theme].glyphSurface}`}
                >
                  {glyphOf(slide)}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      {slides.length > 1 ? (
        <div className="flex justify-center gap-0.5">
          {slides.map((slide, position) => (
            <button
              key={slide.id}
              type="button"
              aria-label={t('slide', { number: position + 1 })}
              aria-current={position === current ? 'true' : undefined}
              onClick={() => setIndex(position)}
              data-hit="y"
              className={`relative grid h-6 w-6 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-ring ${HIT_AREA_44_Y}`}
            >
              <span
                className={`h-1.5 rounded-[3px] transition-[width] duration-base ${position === current ? 'w-5 bg-primary' : 'w-1.5 bg-input-border'}`}
              />
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The strip's room while its content is still unknown (PR #73 review): the same height as a strip
 * of two slides (a slide and the dots row), from 768 px only like the strip, so the heading and the
 * grid below do not jump when the banners arrive. Decorative: the page's own loading text speaks.
 */
export function PromoSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="hidden flex-col gap-2.5 md:flex"
      data-testid="promo-skeleton"
    >
      <Skeleton className="h-[200px] rounded-[24px] lg:h-[220px]" />
      <div className="h-6" />
    </div>
  );
}
