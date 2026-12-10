import type { AdminPricePreviewResponse, SkuPriceSource } from '@repo/shared';

export interface ShownPrice {
  priceTiyin: string;
  source: SkuPriceSource;
  fixedPriceTiyin: string | null;
  /** null: the answer's margin is not the shown price's (a fixed price being removed). */
  marginTiyin: string | null;
  /** The shown price sells: neither reason below holds. */
  available: boolean;
  /** A FIXED price below `floorTiyin` (D-87): only this one asks the owner to confirm on save. */
  belowFloor: boolean;
  /**
   * K7: the TON cost is above the checkout limit (CHECKOUT_MAX_TON_NANO), whatever the price.
   * The API sends one `available` for both reasons (docs/04); a FIXED price below its floor is
   * the floor's, any other `available: false` is this one. When both hold, the floor is shown
   * first; the limit shows once the fixed price is fixed.
   */
  overTonLimit: boolean;
  belowMinMargin: boolean;
}

/** The server's own floor test (money-pricing `resolveSkuPrice`), on the server's numbers. */
function fixedBelowFloor(preview: AdminPricePreviewResponse): boolean {
  return preview.priceSource === 'FIXED' && BigInt(preview.priceTiyin) < BigInt(preview.floorTiyin);
}

/**
 * Which of the server's preview numbers the panel shows: picked, never computed. `clearsFixed`:
 * the edit removes the saved fixed price, but the API previews the saved one when no fixed price
 * is proposed (docs/04: the formula price is always in the answer), so the formula side is shown.
 */
export function shownPrice(preview: AdminPricePreviewResponse, clearsFixed: boolean): ShownPrice {
  const belowFloor = fixedBelowFloor(preview);
  // The limit is the cost's, not the price's: it holds for the formula side as well.
  const overTonLimit = !preview.available && !belowFloor;
  if (clearsFixed) {
    // A formula price is never below the floor (money-pricing `resolveSkuPrice`).
    return {
      priceTiyin: preview.formulaPriceTiyin,
      source: 'FORMULA',
      fixedPriceTiyin: null,
      marginTiyin: null,
      available: !overTonLimit,
      belowFloor: false,
      overTonLimit,
      belowMinMargin: false,
    };
  }
  return {
    priceTiyin: preview.priceTiyin,
    source: preview.priceSource,
    fixedPriceTiyin: preview.fixedPriceTiyin,
    marginTiyin: preview.marginTiyin,
    available: preview.available,
    belowFloor,
    overTonLimit,
    belowMinMargin: preview.belowMinMargin,
  };
}
