import type { GameContentKey, SeoProduct } from './seo-products';

// The games that have a page of their own for search. One page serves both lives of a game:
//  - the owner has not switched it on (the catalog API answers 404): the page is whole, says
//    "Tez orada", lists the packs below without a price, and has no way to buy;
//  - the game is on sale: the very same page shows the API's packs, prices and the buy button.
// Nothing here has to change on the day a game is switched on.
//
// The URL names the currency after the game (docs/08: `/pubg-mobile-uc`): that is what people type
// ("pubg uc", "free fire diamonds"). The rule is `/<catalog slug>-<currency in English>`, the same
// address in both languages, so the link never depends on the visitor's language.

/**
 * A game of the registry. `packs` are the quantities the catalog import creates
 * (apps/api/src/modules/catalog/games/games-catalog.ts; a test compares the two). They are shown
 * only while the game is not on sale: after that the list is the API's own.
 */
export interface SeoGame extends SeoProduct {
  slug: SeoGameSlug;
  packs: readonly number[];
}

export type SeoGameSlug =
  | 'pubg-mobile'
  | 'mobile-legends'
  | 'free-fire'
  | 'standoff-2'
  | 'magic-chess-go-go'
  | 'honor-of-kings'
  | 'blood-strike'
  | 'arena-breakout'
  | 'delta-force';

const game = (
  slug: SeoGameSlug,
  currency: string,
  key: GameContentKey,
  glyph: SeoGame['glyph'],
  packs: readonly number[],
): SeoGame => ({
  slug,
  path: `/${slug}-${currency}`,
  contentKey: key,
  nameKey: key,
  glyph,
  facts: ['currency', 'packs', 'gameId'],
  packages: packs.length,
  faqCount: 4,
  // Not known until the API says so: no promise about the delivery is made before that.
  autoDelivery: false,
  packs,
});

/** In the order the landing, the footer and "other products" show them. */
export const SEO_GAMES: readonly SeoGame[] = [
  game('pubg-mobile', 'uc', 'pubg', 'crosshair', [60, 325, 660, 1800]),
  game('mobile-legends', 'diamonds', 'mlbb', 'gem', [86, 172, 257, 706, 2195, 3688, 5532, 9288]),
  game('free-fire', 'diamonds', 'freeFire', 'flame', [110, 341, 572, 1166, 2398, 6160]),
  game('standoff-2', 'gold', 'standoff2', 'coins', [100, 200, 300, 500]),
  game(
    'magic-chess-go-go',
    'diamonds',
    'magicChess',
    'knight',
    [86, 172, 257, 344, 516, 706, 1346, 1825, 2195, 3688, 5532, 9288],
  ),
  game(
    'honor-of-kings',
    'tokens',
    'honorOfKings',
    'swords',
    [16, 80, 240, 400, 560, 830, 1245, 2508, 4180, 8360],
  ),
  game('blood-strike', 'gold', 'bloodStrike', 'zap', [51, 105, 320, 540, 1100, 2260, 5800]),
  game('arena-breakout', 'bonds', 'arenaBreakout', 'ticket', [66, 335, 675, 1690, 3400, 6820]),
  game(
    'delta-force',
    'coins',
    'deltaForce',
    'shield',
    [18, 30, 60, 320, 460, 750, 1480, 1980, 3950, 8100, 16200],
  ),
];
