import type { CatalogBanner } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { apiPromoSlides, chooseSlides, defaultPromoSlides } from '../promo-banners';

const TEXTS = {
  referral: { title: 'R', sub: 'r', cta: 'Rc' },
  gift: { title: 'G', sub: 'g', cta: 'Gc' },
};
const defaults = () =>
  defaultPromoSlides(TEXTS, { referralHref: '/store/profile', giftHref: '/store/products/p' });
const localize = (path: `/${string}`) => `/ru${path}`;

const banner = (extra: Partial<CatalogBanner> = {}): CatalogBanner => ({
  id: 'b1',
  title: 'T',
  text: 't',
  imageUrl: null,
  icon: null,
  theme: 'soft',
  cta: { label: 'Go', href: '/store' },
  ...extra,
});

describe('promo banners', () => {
  it('the built-in banners: referral (1%, primary), and the gift only with a Premium link', () => {
    expect(defaults().map((s) => [s.id, s.icon, s.theme, s.cta?.href])).toEqual([
      ['referral', 'percent', 'primary', '/store/profile'],
      ['gift', 'gift', 'premium', '/store/products/p'],
    ]);
    const alone = defaultPromoSlides(TEXTS, { referralHref: '/store/profile', giftHref: null });
    expect(alone.map((s) => s.id)).toEqual(['referral']);
  });

  it('API slides: internal links localised, https links external, a bad link loses its button', () => {
    const [internal, external, broken, none] = apiPromoSlides(
      [
        banner(),
        banner({ id: 'b2', cta: { label: 'Bot', href: 'https://t.me/ggpin_bot' } }),
        banner({ id: 'b3', cta: { label: 'x', href: 'javascript:alert(1)' } }),
        banner({ id: 'b4', cta: null }),
      ],
      localize,
    );
    expect(internal?.cta).toEqual({ label: 'Go', href: '/ru/store', external: false });
    expect(external?.cta).toEqual({ label: 'Bot', href: 'https://t.me/ggpin_bot', external: true });
    expect(broken?.cta).toBeNull();
    expect(none?.cta).toBeNull();
  });

  it('chooses: API banners, nothing while loading or when the admin has none, defaults only on failure', () => {
    const fromApi = (rows: readonly CatalogBanner[]) => apiPromoSlides(rows, localize);
    expect(chooseSlides({ isPending: false, data: [banner()] }, fromApi, defaults)?.[0]?.id).toBe(
      'b1',
    );
    expect(chooseSlides({ isPending: true, data: undefined }, fromApi, defaults)).toBeNull();
    expect(chooseSlides({ isPending: false, data: undefined }, fromApi, defaults)?.[0]?.id).toBe(
      'referral',
    );
    // Owner decision 2026-12-14: no active banner in the panel means no strip on the site.
    expect(chooseSlides({ isPending: false, data: [] }, fromApi, defaults)).toBeNull();
  });
});
