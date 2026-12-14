import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderApp } from '../../auth/__tests__/test-utils';
import { useTranslations } from 'next-intl';
import { PromoCarousel } from '../PromoCarousel';
import { defaultPromoSlides, type PromoSlide } from '../promo-banners';

/** The built-in banners, built from the page's texts as CatalogView builds them. */
function Defaults({ giftHref }: { giftHref: string | null }) {
  const t = useTranslations('store.catalog.promo');
  const texts = (id: 'referral' | 'gift') => ({
    title: t(`${id}.title`),
    sub: t(`${id}.sub`),
    cta: t(`${id}.cta`),
  });
  const slides = defaultPromoSlides(
    { referral: texts('referral'), gift: texts('gift') },
    { referralHref: '/store/profile', giftHref },
  );
  return <PromoCarousel slides={slides} />;
}

const open = (giftHref: string | null, locale: 'uz' | 'ru' = 'uz') =>
  renderApp(<Defaults giftHref={giftHref} />, { locale });

describe('PromoCarousel', () => {
  it('shows the referral banner first and leads to the profile', () => {
    open('/store/products/telegram-premium');
    expect(screen.getByRole('link', { name: 'Havolani olish' })).toHaveAttribute(
      'href',
      '/store/profile',
    );
    // The other slide is out of reach (aria-hidden + inert), so only one link can be tabbed to.
    expect(screen.queryByRole('link', { name: 'Sovg‘a qilish' })).toBeNull();
  });

  it('the dots move to the second slide: its link becomes reachable, the first leaves', async () => {
    const user = userEvent.setup();
    open('/store/products/telegram-premium');
    await user.click(screen.getByRole('button', { name: '2-eʼlon' }));
    expect(screen.getByRole('link', { name: 'Sovg‘a qilish' })).toHaveAttribute(
      'href',
      '/store/products/telegram-premium',
    );
    expect(screen.queryByRole('link', { name: 'Havolani olish' })).toBeNull();
    expect(screen.getByRole('button', { name: '2-eʼlon' })).toHaveAttribute('aria-current', 'true');
  });

  it('without a Premium product in the catalog there is one banner and no dots', () => {
    open(null);
    expect(screen.getByRole('link', { name: 'Havolani olish' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('never turns by itself (owner decision 2026-11-09, WCAG 2.2.2): a minute later it is still on the first slide', () => {
    vi.useFakeTimers();
    try {
      open('/store/products/telegram-premium');
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByRole('link', { name: 'Havolani olish' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Premiumni' })).toBeNull();
      expect(screen.getByRole('button', { name: '1-eʼlon' })).toHaveAttribute(
        'aria-current',
        'true',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('Uzbek gift title is written "Premiumni" (no apostrophe)', async () => {
    const user = userEvent.setup();
    open('/store/products/telegram-premium');
    await user.click(screen.getByRole('button', { name: '2-eʼlon' }));
    expect(screen.getByText(/^Premiumni do‘stingizga/)).toBeInTheDocument();
  });

  it('the role descriptions are words of the page language (uz and ru), not English', () => {
    const { container, unmount } = open('/store/products/telegram-premium');
    expect(container.querySelector('section')?.getAttribute('aria-roledescription')).toBe(
      'karusel',
    );
    expect(container.querySelector('[data-slide]')?.getAttribute('aria-roledescription')).toBe(
      'eʼlon',
    );
    unmount();
    const ru = open('/store/products/telegram-premium', 'ru');
    expect(ru.container.querySelector('section')?.getAttribute('aria-roledescription')).toBe(
      'карусель',
    );
    expect(ru.container.querySelector('[data-slide]')?.getAttribute('aria-roledescription')).toBe(
      'слайд',
    );
  });

  it('Russian text', () => {
    open('/store/products/telegram-premium', 'ru');
    expect(screen.getByRole('link', { name: 'Получить ссылку' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Объявление 2' })).toBeInTheDocument();
  });
});

describe('PromoCarousel: admin banners', () => {
  const slide = (extra: Partial<PromoSlide>): PromoSlide => ({
    id: 'b1',
    title: 'Yangi aksiya',
    text: null,
    imageUrl: null,
    icon: null,
    theme: 'accent',
    cta: null,
    ...extra,
  });

  it('a theme is its token classes; no text, no button and no glyph draw nothing', () => {
    const { container } = renderApp(<PromoCarousel slides={[slide({})]} />);
    const group = container.querySelector('[data-slide]');
    expect(group?.className).toContain('bg-accent');
    expect(group?.className).toContain('text-accent-foreground');
    expect(screen.getByText('Yangi aksiya')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(group?.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it('an https button opens another site in a new tab without the opener', () => {
    const cta = { label: 'Bot', href: 'https://t.me/ggpin_bot', external: true };
    renderApp(<PromoCarousel slides={[slide({ cta, theme: 'soft' })]} />);
    const link = screen.getByRole('link', { name: 'Bot' });
    expect(link).toHaveAttribute('href', 'https://t.me/ggpin_bot');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('an uploaded picture fills the round badge, decorative (empty alt)', () => {
    const imageUrl = `/media/${'a'.repeat(64)}.png`;
    const { container } = renderApp(<PromoCarousel slides={[slide({ imageUrl, icon: 'star' })]} />);
    const img = container.querySelector('img');
    expect(new URL(img?.getAttribute('src') ?? '', 'https://site.test').pathname).toBe(imageUrl);
    expect(img?.getAttribute('alt')).toBe('');
  });
});
