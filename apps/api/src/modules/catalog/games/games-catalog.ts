import { BUYPIN_ADAPTER, type InputField } from '@repo/shared';
import {
  ARENA_BREAKOUT_HELP,
  BLOOD_STRIKE_HELP,
  DELTA_FORCE_HELP,
  FREE_FIRE_HELP,
  HONOR_OF_KINGS_HELP,
  MAGIC_CHESS_HELP,
  type GameHelp,
} from './games-help';
import { diamondLabels, unitLabels, type PackLabels } from './games-labels';

// The games topped up by a player id that the owner's CLI adds to the catalog (`catalog-games`,
// D-108): one product per game, its plain currency packs and the BuyPin code of each. Source of every
// code and quantity: BuyPin's public price lists, recorded in
// apps/worker/src/adapters/buypin/__fixtures__/public-products.json and read again on 2026-12-16;
// games-catalog.spec.ts compares the two.
//
// What is left out on purpose (D-108 (6)): passes, memberships, "2x" offers, bundles and chests,
// packs a person delivers (3850 and 8100 UC) and packs above GAME_PACK_MAX_USD.

/** A pack BuyPin sells for more is not offered (owner rule). */
export const GAME_PACK_MAX_USD = 200;

/** The route of every product here; created switched off. */
export const GAME_ROUTE = { adapter: BUYPIN_ADAPTER, priority: 1 } as const;

export interface GamePack {
  /** The product id inside the BuyPin list. */
  readonly id: string;
  /** What the player receives in all, a bonus included ("625+81" is 706). */
  readonly quantity: number;
}

/** One BuyPin price list: one request per cost run, so a product has as few as it can. */
export interface GameList {
  readonly key: string;
  /** Packs of two lists must not share a tab: the same quantity would appear twice. */
  readonly tab: string | null;
  readonly packs: readonly GamePack[];
}

export interface GameProduct {
  readonly slug: string;
  readonly nameUz: string;
  readonly nameRu: string;
  readonly descriptionUz: string;
  readonly descriptionRu: string;
  /** "How do I find my id?", one step per line; null: nobody wrote one yet, the page hides it. */
  readonly helpUz: string | null;
  readonly helpRu: string | null;
  /** Only where BuyPin's own list names a region. */
  readonly regionBadge: string | null;
  readonly inputSchema: readonly InputField[];
  /** False: no document says how many digits the id has (ANY_DIGITS). */
  readonly idLengthKnown: boolean;
  readonly labels: (quantity: number) => PackLabels;
  readonly lists: readonly GameList[];
}

const TAB_UC = 'store.product.tabs.uc';
const TAB_DIAMONDS = 'store.product.tabs.diamonds';

/**
 * No supplier document gives the length of an id, so the form takes any number of digits the field
 * type allows and BuyPin's own check decides, before the payment (owner decision 2026-12-16). A
 * guessed, tighter range would turn real players away.
 */
const ANY_DIGITS = { min: 1, max: 32 } as const;

const PLAYER_ID: InputField = {
  key: 'playerId',
  type: 'digits',
  label: 'fields.playerId',
  ...ANY_DIGITS,
};
const ZONE: InputField = { key: 'zone', type: 'digits', label: 'fields.zone', ...ANY_DIGITS };

const pack = (id: string, quantity: number): GamePack => ({ id, quantity });
/** Lists whose ids are the quantity and a suffix (`105_bc`). */
const packs = (suffix: string, quantities: readonly number[]): GamePack[] =>
  quantities.map((quantity) => pack(`${String(quantity)}${suffix}`, quantity));

/** No checked text says where the id is: the page hides "how do I find it" (games-help.ts). */
const NO_HELP = { helpUz: null, helpRu: null } as const;

/** A game with a player id alone, whose packs are counted in `unit` (the game's own word). */
function simpleGame(
  slug: string,
  name: string,
  unit: string,
  list: Omit<GameList, 'tab'>,
  help: GameHelp | typeof NO_HELP,
): GameProduct {
  return {
    slug,
    nameUz: name,
    nameRu: name,
    descriptionUz: `${unit} Player ID orqali tushadi`,
    descriptionRu: `Пополнение ${unit} по Player ID`,
    ...help,
    regionBadge: null,
    inputSchema: [PLAYER_ID],
    idLengthKnown: false,
    labels: unitLabels(unit),
    lists: [{ ...list, tab: null }],
  };
}

export const GAMES_CATEGORY = {
  slug: 'games',
  nameUz: 'O‘yinlar',
  nameRu: 'Игры',
  sort: 2,
} as const;

export const GAME_PRODUCTS: readonly GameProduct[] = [
  {
    slug: 'pubg-mobile',
    nameUz: 'PUBG Mobile',
    nameRu: 'PUBG Mobile',
    descriptionUz: 'UC Player ID orqali tushadi',
    descriptionRu: 'UC зачисляются по Player ID',
    // The approved design (design/handoff/Product.dc.html, sheet `gameid`).
    helpUz:
      'O‘yinni oching va chap yuqoridagi avatarga bosing.\nProfil sahifasida nik ostidagi ID raqamini toping.\nRaqamni nusxalab, shu yerga qo‘ying.',
    helpRu:
      'Откройте игру и нажмите на аватар слева вверху.\nНа странице профиля найдите номер ID под ником.\nСкопируйте номер и вставьте его сюда.',
    regionBadge: null,
    // 8 to 12 digits: the same design's text for a wrong id.
    inputSchema: [{ ...PLAYER_ID, min: 8, max: 12 }],
    idLengthKnown: true,
    labels: unitLabels('UC'),
    // The second list, `pubg-mobile-r2`, has only Prime and other packs: nothing of it is sold here.
    lists: [
      { key: 'pubg-mobile-buykos-v2', tab: TAB_UC, packs: packs('uc', [60, 325, 660, 1800]) },
    ],
  },
  {
    slug: 'mobile-legends',
    nameUz: 'Mobile Legends',
    nameRu: 'Mobile Legends',
    descriptionUz: 'Olmoslar User ID va Zone ID orqali tushadi',
    descriptionRu: 'Алмазы зачисляются по User ID и Zone ID',
    // The approved design (Product.dc.html, sheet `gameid2`).
    helpUz:
      'O‘yinda chap yuqoridagi avatarga bosing.\nNik ostida “ID: 12345678 (1234)” ko‘rinadi.\nBirinchi raqam — User ID, qavsdagisi — Zone ID.',
    helpRu:
      'В игре нажмите на аватар слева вверху.\nПод ником будет «ID: 12345678 (1234)».\nПервое число — User ID, в скобках — Zone ID.',
    regionBadge: 'GLOBAL',
    inputSchema: [{ ...PLAYER_ID, label: 'fields.userId' }, ZONE],
    idLengthKnown: false,
    labels: diamondLabels,
    lists: [
      {
        key: 'mobile-legends-global',
        tab: TAB_DIAMONDS,
        packs: [
          pack('13', 86),
          pack('23', 172),
          pack('25', 257),
          pack('26', 706),
          pack('27', 2195),
          pack('28', 3688),
          pack('29', 5532),
          pack('30', 9288),
        ],
      },
    ],
  },
  {
    slug: 'free-fire',
    nameUz: 'Free Fire',
    nameRu: 'Free Fire',
    descriptionUz: 'Olmoslar Player ID orqali tushadi',
    descriptionRu: 'Алмазы зачисляются по Player ID',
    ...FREE_FIRE_HELP,
    // BuyPin's "(CIS)" in the spelling of docs/03 (GLOBAL, SNG, UZ).
    regionBadge: 'SNG',
    inputSchema: [PLAYER_ID],
    idLengthKnown: false,
    labels: diamondLabels,
    lists: [
      {
        key: 'free-fire-cis-new',
        tab: TAB_DIAMONDS,
        packs: [
          pack('33', 110),
          pack('34', 341),
          pack('35', 572),
          pack('36', 1166),
          pack('37', 2398),
          pack('38', 6160),
        ],
      },
    ],
  },
  simpleGame(
    'standoff-2',
    'Standoff 2',
    'Gold',
    {
      key: 'standoff2-buydon',
      packs: packs('G', [100, 200, 300, 500]),
    },
    NO_HELP,
  ),
  {
    slug: 'magic-chess-go-go',
    nameUz: 'Magic Chess: Go Go',
    nameRu: 'Magic Chess: Go Go',
    descriptionUz: 'Olmoslar Player ID va Zone ID orqali tushadi',
    descriptionRu: 'Алмазы зачисляются по Player ID и Zone ID',
    ...MAGIC_CHESS_HELP,
    regionBadge: null,
    inputSchema: [PLAYER_ID, ZONE],
    idLengthKnown: false,
    labels: diamondLabels,
    lists: [
      {
        key: 'magic-chess',
        tab: TAB_DIAMONDS,
        packs: [
          pack('23825', 86),
          pack('23826', 172),
          pack('23827', 257),
          pack('23828', 344),
          pack('23829', 516),
          pack('23830', 706),
          pack('23831', 1346),
          pack('23832', 1825),
          pack('23833', 2195),
          pack('23834', 3688),
          pack('23835', 5532),
          pack('23836', 9288),
        ],
      },
    ],
  },
  simpleGame(
    'honor-of-kings',
    'Honor of Kings',
    'Tokens',
    {
      key: 'honor-of-kings',
      packs: packs('_tokens', [16, 80, 240, 400, 560, 830, 1245, 2508, 4180, 8360]),
    },
    HONOR_OF_KINGS_HELP,
  ),
  simpleGame(
    'blood-strike',
    'Blood Strike',
    'Gold',
    {
      key: 'blood-strike',
      packs: packs('_bc', [51, 105, 320, 540, 1100, 2260, 5800]),
    },
    BLOOD_STRIKE_HELP,
  ),
  simpleGame(
    'arena-breakout',
    'Arena Breakout',
    'Bonds',
    {
      key: 'arena-breakout',
      packs: packs('_bonds', [66, 335, 675, 1690, 3400, 6820]),
    },
    ARENA_BREAKOUT_HELP,
  ),
  simpleGame(
    'delta-force',
    'Delta Force',
    'Delta Coins',
    {
      key: 'delta-force',
      // 24300 is above GAME_PACK_MAX_USD.
      packs: packs('_delta_coins', [18, 30, 60, 320, 460, 750, 1480, 1980, 3950, 8100, 16200]),
    },
    DELTA_FORCE_HELP,
  ),
];

/** Lists of D-108 that get no packs, and why: the CLI says so instead of leaving a silent gap. */
export const GAMES_LEFT_OUT: readonly { readonly key: string; readonly why: string }[] = [
  {
    key: 'pubg-mobile-r2',
    why: 'only Prime, first-purchase and material packs, no plain UC',
  },
  {
    key: 'oxide',
    why: 'BuyPin does not say which currency "125 + 20 WEB BONUS" is; ask BuyPin before adding it',
  },
];

/** `Sku.supplierSku` (D-108 (1)): `<list>/<product id>`. */
export const packCode = (list: GameList, { id }: GamePack): string => `${list.key}/${id}`;
