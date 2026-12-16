import { isBuypinGame, type BuypinGame } from './buypin-games';

// `Sku.supplierSku` of a BuyPin pack: `<game key>/<product id>` (D-108 (1)), made and read only
// here. The game must be in the allowlist and the product id is one plain segment, so nothing of it
// can become another path, a query or a header.

export interface BuypinSku {
  readonly game: BuypinGame;
  readonly productId: string;
}

/** What BuyPin's ids look like (`60uc`, `16642`, `monthly_premium_battle_pass_activation_pass`). */
const PRODUCT_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function isBuypinProductId(text: string): boolean {
  return PRODUCT_ID.test(text);
}

/** Null for a missing code, another game, or anything that is not exactly `<game>/<product id>`. */
export function parseBuypinSku(code: string | null | undefined): BuypinSku | null {
  if (code === null || code === undefined) return null;
  const at = code.indexOf('/');
  const game = code.slice(0, Math.max(at, 0));
  const productId = code.slice(at + 1);
  return isBuypinGame(game) && isBuypinProductId(productId) ? { game, productId } : null;
}

export function formatBuypinSku({ game, productId }: BuypinSku): string {
  if (!isBuypinProductId(productId)) throw new RangeError('not a BuyPin product id');
  return `${game}/${productId}`;
}
