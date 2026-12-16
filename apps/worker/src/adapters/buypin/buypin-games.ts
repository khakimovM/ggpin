// The BuyPin games we may ask about (D-108, docs/suppliers/buypin.md): an allowlist in code, only
// games delivered by a player id. Telegram, Steam, vouchers and manual-delivery games are not here,
// so no setting or admin input can reach them. `needsZone` is the public `supports_second_id` of
// GET /games/{key}, read on 2026-12-15.
const GAMES = {
  'pubg-mobile-buykos-v2': { needsZone: false },
  'pubg-mobile-r2': { needsZone: false },
  'mobile-legends-global': { needsZone: true },
  'free-fire-cis-new': { needsZone: false },
  'standoff2-buydon': { needsZone: false },
  'magic-chess': { needsZone: true },
  'honor-of-kings': { needsZone: false },
  'blood-strike': { needsZone: false },
  'arena-breakout': { needsZone: false },
  'delta-force': { needsZone: false },
  oxide: { needsZone: false },
} as const satisfies Record<string, { readonly needsZone: boolean }>;

export type BuypinGame = keyof typeof GAMES;

export const BUYPIN_GAMES: readonly BuypinGame[] = Object.freeze(
  Object.keys(GAMES).filter(isBuypinGame),
);

export function isBuypinGame(text: string): text is BuypinGame {
  return Object.hasOwn(GAMES, text);
}

/** Whether a player of this game is an id AND a zone / server id. */
export function buypinGameNeedsZone(game: BuypinGame): boolean {
  return GAMES[game].needsZone;
}
