import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AdminSupplierSkuSchema, AssetPathSchema, SlugSchema } from '@repo/shared';
import {
  GAME_PACK_MAX_USD,
  GAME_PRODUCTS,
  GAMES_CATEGORY,
  GAMES_LEFT_OUT,
  packCode,
} from '../games-catalog';
import { gameRows } from '../games-import.service';
import { diamondLabels, unitLabels } from '../games-labels';

// The data against BuyPin's own recorded public answers (read as files: apps/api may not import the
// worker), and the rules of D-107 / D-108 on what may be in the catalog at all.

interface PublicPack {
  readonly id: string;
  readonly name: string;
  readonly price: string;
  readonly is_active: boolean;
  readonly fulfillment?: string;
}
type Answers<T> = Readonly<Record<string, { readonly data: T } | undefined>>;

const APPS = join(__dirname, '../../../../../..');
const json = (path: string): unknown => JSON.parse(readFileSync(join(APPS, path), 'utf8'));
const BUYPIN = 'worker/src/adapters/buypin/__fixtures__';
const PRICES = (
  json(`${BUYPIN}/public-products.json`) as { products: Answers<readonly PublicPack[]> }
).products;
const GAMES = (
  json(`${BUYPIN}/public-games.json`) as { games: Answers<{ supports_second_id: boolean }> }
).games;

const OPTIONS = { markupBps: 1_000, simRoute: false };
const ROWS = GAME_PRODUCTS.map((game, index) => gameRows(game, 'cat', index, OPTIONS));
const PACKS = GAME_PRODUCTS.flatMap((game) =>
  game.lists.flatMap((list) =>
    list.packs.map((pack) => ({ game, list, pack, code: packCode(list, pack) })),
  ),
);
const NOT_PLAIN =
  /2x|pass|pack|bundle|member|weekly|monthly|prime|box|chest|bounty|discount|bonus|lite/i;

/** What is left of BuyPin's pack name after the number, against the word we show. */
const BUYPIN_WORDS: Readonly<Record<string, string>> = {
  Diamond: 'olmos',
  Diamonds: 'olmos',
  'Delta coins': 'Delta Coins',
  // BuyPin writes Standoff 2's currency as a letter and a picture of a gold bar.
  'G 🧈': 'Gold',
};
const wordOf = (text: string): string => text.replace(/^[\d\s+]+/, '').trim();

/** "625+81 Diamond" is 706: what the player receives in all. */
const sumOf = (name: string): number =>
  (/^[\d\s+]+/.exec(name)?.[0] ?? '').split('+').reduce((sum, part) => sum + Number(part), 0);

describe('the games of the catalog (D-108)', () => {
  it('one product per game, 68 packs, at the owner’s eleven lists or their reasons', () => {
    expect(
      GAME_PRODUCTS.map(({ slug, lists }) => [slug, lists.flatMap((l) => l.packs).length]),
    ).toEqual([
      ['pubg-mobile', 4],
      ['mobile-legends', 8],
      ['free-fire', 6],
      ['standoff-2', 4],
      ['magic-chess-go-go', 12],
      ['honor-of-kings', 10],
      ['blood-strike', 7],
      ['arena-breakout', 6],
      ['delta-force', 11],
    ]);
    const used = GAME_PRODUCTS.flatMap(({ lists }) => lists.map(({ key }) => key));
    expect([...used, ...GAMES_LEFT_OUT.map(({ key }) => key)].sort()).toEqual(
      Object.keys(GAMES).sort(),
    );
    expect(new Set(used).size).toBe(used.length);
  });

  it('the price lists and the health look fit one READ burst (13 requests)', () => {
    expect(GAME_PRODUCTS.flatMap(({ lists }) => lists).length + 1).toBeLessThanOrEqual(13);
  });

  it.each(PACKS.map((row) => [row.code, row] as const))(
    '%s is a plain, automatic pack BuyPin lists, with its quantity and an allowed price',
    (code, { game, list, pack }) => {
      const listed = PRICES[list.key]?.data.find(({ id }) => id === pack.id);
      if (listed === undefined) throw new Error(`${code} is not in the recorded list`);
      expect(listed.is_active).toBe(true);
      expect(listed.fulfillment ?? 'auto').toBe('auto');
      expect(listed.name).not.toMatch(NOT_PLAIN);
      expect(sumOf(listed.name)).toBe(pack.quantity);
      const word = wordOf(listed.name);
      expect(wordOf(game.labels(pack.quantity).uz)).toBe(BUYPIN_WORDS[word] ?? word);
      expect(Number(listed.price)).toBeGreaterThan(0);
      expect(Number(listed.price)).toBeLessThanOrEqual(GAME_PACK_MAX_USD);
      expect(AdminSupplierSkuSchema.parse(code)).toBe(code);
    },
  );

  it('every other pack of these lists has a reason to be missing', () => {
    const ours = new Set(PACKS.map(({ code }) => code));
    const missing = GAME_PRODUCTS.flatMap(({ lists }) => lists).flatMap(({ key }) =>
      (PRICES[key]?.data ?? []).filter(({ id }) => !ours.has(`${key}/${id}`)),
    );
    const unexplained = missing.filter(
      ({ name, price, fulfillment }) =>
        !NOT_PLAIN.test(name) && fulfillment !== 'manual' && Number(price) <= GAME_PACK_MAX_USD,
    );
    expect(unexplained).toEqual([]);
    expect(missing.map(({ id }) => id)).toEqual(
      expect.arrayContaining(['3850uc', '8100uc', '24300_delta_coins', '22590', '16642']),
    );
  });

  it('no code twice; inside a product no quantity twice in a tab and no tab of two lists', () => {
    expect(new Set(PACKS.map(({ code }) => code)).size).toBe(PACKS.length);
    for (const { product, skus } of ROWS) {
      const keys = skus.map(({ tab, quantity }) => `${String(tab)}/${String(quantity)}`);
      expect([product.slug, new Set(keys).size]).toEqual([product.slug, keys.length]);
    }
    for (const { slug, lists } of GAME_PRODUCTS) {
      expect([slug, new Set(lists.map(({ tab }) => tab)).size]).toEqual([slug, lists.length]);
    }
  });

  it('the form asks for `playerId`, and for `zone` exactly where BuyPin has a second id', () => {
    for (const { slug, lists, inputSchema } of GAME_PRODUCTS) {
      const zone = lists.some(({ key }) => GAMES[key]?.data.supports_second_id === true);
      expect([slug, inputSchema.map(({ key, type }) => [key, type])]).toEqual([
        slug,
        [['playerId', 'digits'], ...(zone ? [['zone', 'digits']] : [])],
      ]);
    }
    const zoned = GAME_PRODUCTS.filter(({ inputSchema }) => inputSchema.length === 2);
    expect(zoned.map(({ slug }) => slug)).toEqual(['mobile-legends', 'magic-chess-go-go']);
  });

  it('a length nobody documented is not guessed: any number of digits, and it is flagged', () => {
    for (const { slug, inputSchema, idLengthKnown } of GAME_PRODUCTS) {
      const open = inputSchema.every((f) => f.type === 'digits' && f.min === 1 && f.max === 32);
      expect([slug, idLengthKnown]).toEqual([slug, !open]);
    }
  });
});

describe('the rows of a new game', () => {
  it('everything is switched off: the product, every package, the BUYPIN route', () => {
    for (const { product, routes, skus } of ROWS) {
      expect(product).toMatchObject({ isActive: false, deliveryType: 'GAME_ID' });
      expect(skus.every(({ isActive }) => isActive === false)).toBe(true);
      expect(routes).toEqual([{ adapter: 'BUYPIN', priority: 1, isEnabled: false }]);
    }
  });

  it('texts are there in both languages, with the right Uzbek apostrophes', () => {
    const uz = json('../packages/i18n/uz.json');
    const ru = json('../packages/i18n/ru.json');
    const lookup = (catalog: unknown, key: string): unknown =>
      key
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], catalog);
    const uzTexts: string[] = [GAMES_CATEGORY.nameUz];
    for (const { product, skus } of ROWS) {
      expect(SlugSchema.parse(product.slug)).toBe(product.slug);
      expect(AssetPathSchema.safeParse(product.imageUrl).success).toBe(true);
      expect(product.helpUz === null).toBe(product.helpRu === null);
      for (const text of [product.nameUz, product.nameRu, product.descriptionUz]) {
        expect(text?.trim()).toBeTruthy();
      }
      expect(product.descriptionRu).toMatch(/[а-я]/);
      uzTexts.push(product.descriptionUz ?? '', product.helpUz ?? '');
      for (const sku of skus) {
        expect(sku.labelUz.trim()).not.toBe('');
        expect(sku.labelRu.trim()).not.toBe('');
        uzTexts.push(sku.labelUz);
        if (typeof sku.tab !== 'string') continue;
        expect([typeof lookup(uz, sku.tab), typeof lookup(ru, sku.tab)]).toEqual([
          'string',
          'string',
        ]);
      }
    }
    for (const { inputSchema } of GAME_PRODUCTS) {
      for (const { label } of inputSchema) {
        expect([typeof lookup(uz, label), typeof lookup(ru, label)]).toEqual(['string', 'string']);
      }
    }
    for (const text of uzTexts) expect(text).not.toMatch(/['`’]/);
  });

  it('labels: grouped thousands, Russian plurals, a named currency as the game writes it', () => {
    expect([1, 86, 172, 9288].map((n) => diamondLabels(n).ru)).toEqual([
      '1 алмаз',
      '86 алмазов',
      '172 алмаза',
      '9 288 алмазов',
    ]);
    expect(diamondLabels(5532).uz).toBe('5 532 olmos');
    expect(unitLabels('UC')(1800)).toEqual({ uz: '1 800 UC', ru: '1 800 UC' });
  });
});
