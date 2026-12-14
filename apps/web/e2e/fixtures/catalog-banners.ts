// The fake `GET /catalog/banners` of installCatalogApi (catalog.ts), shaped like docs/04.

/**
 * `GET /catalog/banners`: `ok` — the migration's two default banners (the same texts as the
 * built-in ones); `empty` — the admin has no active banner; `error` — a 500 (the built-in ones
 * show); `badRow` — the referral, two rows the shared schema refuses (a look-alike host, a free
 * colour) and an external t.me banner, so the web keeps two.
 */
export type BannersMode = 'ok' | 'empty' | 'error' | 'badRow';

const bannerOf = (id: string, title: string, label: string, href: string, extra = {}) => ({
  id,
  title,
  text: null,
  imageUrl: null,
  icon: 'gift',
  theme: 'primary',
  cta: { label, href },
  ...extra,
});

const DEFAULT_BANNERS = {
  uz: [
    bannerOf(
      'banner-default-referral',
      'Do‘stlaringizni taklif qiling — har bir xariddan 1% bonus',
      'Havolani olish',
      '/store/profile',
      { icon: 'percent', text: 'Taklif havolangizni Profil sahifasida oling.' },
    ),
    bannerOf(
      'banner-default-gift',
      'Premiumni do‘stingizga sovg‘a qiling',
      'Sovg‘a qilish',
      '/store/products/telegram-premium',
      { theme: 'premium' },
    ),
  ],
  ru: [
    bannerOf(
      'banner-default-referral',
      'Приглашайте друзей — 1% бонус с каждой покупки',
      'Получить ссылку',
      '/store/profile',
      { icon: 'percent', text: 'Ссылку-приглашение возьмите в разделе «Профиль».' },
    ),
    bannerOf(
      'banner-default-gift',
      'Подарите Premium другу',
      'Подарить',
      '/store/products/telegram-premium',
      { theme: 'premium' },
    ),
  ],
};

/** The external banner of the `badRow` mode. */
export const EXTERNAL_BANNER = {
  title: 'E2E: kanalimiz',
  label: 'Kanalga o‘tish',
  href: 'https://t.me/ggpin_news',
};

export function bannersFor(mode: BannersMode, locale: 'uz' | 'ru'): unknown[] {
  if (mode === 'empty') return [];
  const [referral] = DEFAULT_BANNERS[locale];
  if (mode === 'ok' || referral === undefined) return DEFAULT_BANNERS[locale];
  return [
    referral,
    bannerOf('e2e-evil-host', 'E2E: o‘xshash domen', 'Ochish', 'https://ggpin.uz.evil.com/'),
    bannerOf('e2e-free-colour', 'E2E: erkin rang', 'Ochish', '/store', { theme: 'red' }),
    bannerOf('e2e-external', EXTERNAL_BANNER.title, EXTERNAL_BANNER.label, EXTERNAL_BANNER.href),
  ];
}
