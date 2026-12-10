import type { AdminPricePreviewResponse, SkuPriceSource } from '@repo/shared';

export interface ShownPrice {
  /** null: whether the shown price sells is not known from this answer (`tonLimitUnknown`). */
  priceTiyin: string | null;
  source: SkuPriceSource;
  fixedPriceTiyin: string | null;
  /** null: the answer's margin is not the shown price's (a fixed price being removed). */
  marginTiyin: string | null;
  /** The shown price sells: none of the reasons below holds. */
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
  /**
   * A saved fixed price below its floor is being removed: the answer's `available: false` is the
   * floor's, so it cannot say whether the cost is also over the TON limit. The formula side is
   * then neither sellable nor unsellable as far as the panel knows, so no price is claimed.
   */
  tonLimitUnknown: boolean;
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
    // A formula price is never below the floor (money-pricing `resolveSkuPrice`), but a saved
    // fixed price below it hides the limit: `available: false` already, whatever the cost.
    const tonLimitUnknown = belowFloor && !preview.available;
    return {
      priceTiyin: tonLimitUnknown ? null : preview.formulaPriceTiyin,
      source: 'FORMULA',
      fixedPriceTiyin: null,
      marginTiyin: null,
      available: !overTonLimit && !tonLimitUnknown,
      belowFloor: false,
      overTonLimit,
      tonLimitUnknown,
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
    tonLimitUnknown: false,
    belowMinMargin: preview.belowMinMargin,
  };
}
