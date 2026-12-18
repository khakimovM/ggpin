import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HIDE_BACKDROP_WHEN_LOADED } from '../../../catalog/picture-backdrop';
import type { LandingTile } from '../landing-products';
import { SiteProductCard, type SiteProductCardLabels } from '../SiteProductCard';

const LABELS: SiteProductCardLabels = {
  popular: 'Popular',
  auto: 'Auto',
  code: 'Code',
  soldOut: 'Sold out',
  soon: 'Soon',
  soonNote: 'We will tell you',
};

const live = (extra: Partial<LandingTile> = {}): LandingTile => ({
  kind: 'live',
  slug: 'telegram-stars',
  name: 'Telegram Stars',
  nameKey: null,
  path: '/store/products/telegram-stars',
  fromPriceTiyin: '550000',
  regionBadge: null,
  featured: false,
  delivery: 'auto',
  inStock: true,
  imageUrl: null,
  ...extra,
});

const soon: LandingTile = {
  ...live(),
  kind: 'soon',
  slug: 'pubg-mobile',
  name: null,
  nameKey: 'pubg',
  path: null,
  fromPriceTiyin: null,
  delivery: null,
};

function draw(tile: LandingTile, extra: { price?: string | null; href?: string | null } = {}) {
  const { price = '5 500 so‘m', href = '/store/products/telegram-stars' } = extra;
  return render(
    <ul>
      <SiteProductCard
        tile={tile}
        name={tile.name ?? 'PUBG Mobile'}
        href={href}
        price={price}
        labels={LABELS}
      />
    </ul>,
  );
}

describe('SiteProductCard', () => {
  it('is a link with the product name, the delivery badge and the price', () => {
    draw(live());
    const link = screen.getByRole('link', { name: /Telegram Stars/ });
    expect(link).toHaveAttribute('href', '/store/products/telegram-stars');
    expect(within(link).getByText('Auto')).toBeInTheDocument();
    expect(within(link).getByText('5 500 so‘m')).toBeInTheDocument();
  });

  it('draws no price line when the caller has no price (an API without a fresh price)', () => {
    draw(live({ fromPriceTiyin: null }), { price: null });
    expect(screen.queryByText(/so‘m/)).toBeNull();
  });

  it('shows the popular and region badges and the sold-out chip when they apply', () => {
    draw(live({ featured: true, regionBadge: 'GLOBAL', inStock: false }));
    expect(screen.getByText('Popular')).toBeInTheDocument();
    expect(screen.getByText('GLOBAL')).toBeInTheDocument();
    expect(screen.getByText('Sold out')).toBeInTheDocument();
  });

  // Site.dc.html: the "Mashhur" badge carries a flame, and the delivery chip is plain text.
  it('draws the popular badge with a flame and the delivery chip without an icon', () => {
    draw(live({ featured: true }));
    expect(screen.getByText('Popular').querySelector('svg.lucide-flame')).not.toBeNull();
    expect(screen.getByText('Auto').querySelector('svg')).toBeNull();
  });

  it('marks a voucher as a code', () => {
    draw(live({ delivery: 'code' }));
    expect(screen.getByText('Code')).toBeInTheDocument();
    expect(screen.queryByText('Auto')).toBeNull();
  });

  it('draws a "soon" tile that is not a link, with no price and no delivery badge', () => {
    draw(soon, { href: null, price: null });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Soon')).toBeInTheDocument();
    expect(screen.getByText('We will tell you')).toBeInTheDocument();
    expect(screen.queryByText('Auto')).toBeNull();
    expect(screen.queryByText(/so‘m/)).toBeNull();
  });

  it('gives Stars and Premium a glyph, not a broken picture slot', () => {
    const { container } = draw(live());
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  // The picture uploaded in the admin panel (D-105) wins over the glyph; the glyph stays under it
  // as the fallback (no picture, or one that fails to load).
  it('draws the uploaded picture of Stars over its glyph', () => {
    const { container } = draw(live({ imageUrl: '/media/products/stars.webp' }));
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toMatch(/\/media\/products\/stars\.webp$/);
    expect(img?.getAttribute('alt')).toBe('');
    expect(container.querySelector('svg.lucide-star')).not.toBeNull();
  });

  it('draws the uploaded picture of Premium too', () => {
    const { container } = draw(
      live({ slug: 'telegram-premium', name: 'Telegram Premium', imageUrl: '/media/p.png' }),
    );
    expect(container.querySelector('img')?.getAttribute('src')).toMatch(/\/media\/p\.png$/);
    expect(container.querySelector('svg.lucide-crown')).not.toBeNull();
  });

  // A picture with a transparent background must not show the glyph through it: the glyph is
  // hidden (visibility only, nothing moves) once the picture has loaded, and stays until then.
  it('hides the glyph behind the picture once it has loaded, not before', async () => {
    const { container } = draw(live({ imageUrl: '/media/products/stars.webp' }));
    const img = container.querySelector('img');
    const glyph = container.querySelector('svg.lucide-star');
    const box = img?.parentElement;
    expect(glyph).toHaveAttribute('data-picture-backdrop');
    expect(box?.className).toContain(HIDE_BACKDROP_WHEN_LOADED);
    expect(box?.contains(glyph ?? null)).toBe(true);
    expect(img).not.toHaveAttribute('data-loaded');
    if (img) fireEvent.load(img);
    // next/image reports the load after the picture has decoded, so a moment later.
    await waitFor(() => expect(container.querySelector('img')).toHaveAttribute('data-loaded', ''));
  });

  it('keeps the glyph when the picture fails to load', () => {
    const { container } = draw(live({ imageUrl: '/media/products/stars.webp' }));
    const img = container.querySelector('img');
    if (img) fireEvent.error(img);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg.lucide-star')).not.toBeNull();
  });

  it('keeps the glyph when the picture path is not one of ours', () => {
    const { container } = draw(live({ imageUrl: 'https://evil.example/x.png' }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg.lucide-star')).not.toBeNull();
  });
});
