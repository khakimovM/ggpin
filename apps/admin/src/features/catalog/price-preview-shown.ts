import type { AdminPricePreviewResponse, SkuPriceSource } from '@repo/shared';

export interface ShownPrice {
  priceTiyin: string;
  source: SkuPriceSource;
  fixedPriceTiyin: string | null;
  /** null: the answer's margin is not the shown price's (a fixed price being removed). */
  marginTiyin: string | null;
  available: boolean;
  belowMinMargin: boolean;
}

/**
 * Which of the server's preview numbers the panel shows: picked, never computed. `clearsFixed`:
 * the edit removes the saved fixed price, but the API previews the saved one when no fixed price
 * is proposed (docs/04: the formula price is always in the answer), so the formula side is shown.
 */
export function shownPrice(preview: AdminPricePreviewResponse, clearsFixed: boolean): ShownPrice {
  if (clearsFixed) {
    // A formula price is never below the floor (money-pricing `resolveSkuPrice`).
    return {
      priceTiyin: preview.formulaPriceTiyin,
      source: 'FORMULA',
      fixedPriceTiyin: null,
      marginTiyin: null,
      available: true,
      belowMinMargin: false,
    };
  }
  return {
    priceTiyin: preview.priceTiyin,
    source: preview.priceSource,
    fixedPriceTiyin: preview.fixedPriceTiyin,
    marginTiyin: preview.marginTiyin,
    available: preview.available,
    belowMinMargin: preview.belowMinMargin,
  };
}
