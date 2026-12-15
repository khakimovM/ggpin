// Mobile Legends for the fake of e2e/fixtures/product.ts, shaped like docs/04 (D-107): an id and a zone,
// packages in two groups, listed by quantity as the API does (so the weekly pass comes first).
import type { Lang } from './product-detail';

export const GAME_SLUG = 'mobile-legends';
export const GAME_ID = 'id_mobile_legends';
export const GAME_NICK = 'SardorPRO';
export const GAME_PRICE: Record<string, string> = {
  wdp: '2190000',
  d86: '1990000',
  d172: '3950000',
  d257: '5890000',
  d706: '15900000',
  d5532: '121500000',
};

const PACKS: [string, number][] = [
  ['d86', 86],
  ['d172', 172],
  ['d257', 257],
  ['d706', 706],
  ['d5532', 5532],
];
const TEXTS = {
  uz: {
    description: 'Olmoslar User ID va Zone ID orqali tushadi',
    help: 'O‘yinda chap yuqoridagi avatarga bosing.\nNik ostida “ID: 12345678 (1234)” ko‘rinadi.\nBirinchi raqam — User ID, qavsdagisi — Zone ID.',
    pass: 'Haftalik olmos',
    unit: 'olmos',
  },
  ru: {
    description: 'Алмазы зачисляются по User ID и Zone ID',
    help: 'В игре нажмите на аватар слева вверху.\nПод ником будет «ID: 12345678 (1234)».\nПервое число — User ID, в скобках — Zone ID.',
    pass: 'Недельный алмазный пропуск',
    unit: 'алмазов',
  },
};

export function gameDetail(lang: Lang) {
  const text = TEXTS[lang];
  const sku = (id: string, label: string, quantity: number, tab: string) => ({
    id,
    label,
    quantity,
    tab: `store.product.tabs.${tab}`,
    fromPriceTiyin: GAME_PRICE[id] ?? null,
  });
  return {
    id: GAME_ID,
    slug: GAME_SLUG,
    name: 'Mobile Legends',
    description: text.description,
    help: text.help,
    imageUrl: '/assets/products/telegram-stars.svg',
    deliveryType: 'GAME_ID',
    regionBadge: 'GLOBAL',
    isAuto: true,
    allowCustomQty: false,
    minQty: null,
    maxQty: null,
    inputSchema: [
      { key: 'playerId', type: 'digits', label: 'fields.userId', min: 6, max: 12 },
      { key: 'zone', type: 'digits', label: 'fields.zone', min: 3, max: 5 },
    ],
    skus: [
      sku('wdp', text.pass, 1, 'passes'),
      ...PACKS.map(([id, quantity]) =>
        sku(id, `${quantity.toLocaleString('ru')} ${text.unit}`, quantity, 'diamonds'),
      ),
    ],
    unitPriceTiyin: null,
    stock: null,
    currency: 'UZS',
  };
}
