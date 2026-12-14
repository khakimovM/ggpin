// Store banners of the dev mock (docs/04 «Bannerlar»): the two the store drew before the panel
// managed them (referral 1 %, Premium gift) and one switched off with an outside link. Parsed with
// the shared schema on load, like every fixture.
import { AdminBannerSchema, type AdminBanner } from '@repo/shared';
import { ago, mid } from './data-common';

const at = ago(60 * 24 * 3);

export const BANNER_FIXTURES: readonly AdminBanner[] = [
  {
    id: mid('bnr', 1),
    titleUz: 'Do‘stlaringizni taklif qiling — har xariddan 1% bonus',
    titleRu: 'Приглашайте друзей — 1% бонус с каждой покупки',
    textUz: 'Taklif havolasini «Profil» bo‘limidan oling.',
    textRu: 'Ссылку-приглашение возьмите в разделе «Профиль».',
    button: { textUz: 'Havolani olish', textRu: 'Получить ссылку', href: '/store/profile' },
    image: null,
    icon: 'percent',
    theme: 'primary',
    sortOrder: 10,
    isActive: true,
    createdAt: at,
    updatedAt: at,
  },
  {
    id: mid('bnr', 2),
    titleUz: 'Telegram Premium — do‘stingizga sovg‘a qiling',
    titleRu: 'Telegram Premium — подарите другу',
    textUz: null,
    textRu: null,
    button: {
      textUz: 'Sovg‘a qilish',
      textRu: 'Подарить',
      href: '/store/products/telegram-premium',
    },
    image: null,
    icon: 'gift',
    theme: 'premium',
    sortOrder: 20,
    isActive: true,
    createdAt: at,
    updatedAt: at,
  },
  {
    id: mid('bnr', 3),
    titleUz: 'Yangiliklar kanalimizga obuna bo‘ling',
    titleRu: 'Подпишитесь на наш канал новостей',
    textUz: 'Aksiyalar haqida birinchilardan bo‘lib biling.',
    textRu: 'Узнавайте об акциях первыми.',
    button: { textUz: 'Kanalga o‘tish', textRu: 'Перейти в канал', href: 'https://t.me/telegram' },
    image: null,
    icon: 'star',
    theme: 'accent',
    sortOrder: 30,
    isActive: false,
    createdAt: at,
    updatedAt: at,
  },
].map((one) => AdminBannerSchema.parse(one));
