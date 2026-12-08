import { useQuery } from '@tanstack/react-query';
import { getPricePreview, type PricePreviewDraft } from '../../lib/api/reads';
import { qk } from '../../lib/query-keys';

/**
 * The server's price preview of one package (`GET /admin/products/:id/price-preview`), saved or
 * with a proposed edit. One hook for the preview panel and the SKU dialog: the same key, so both
 * read one request (the dialog gates its save on `available`, D-87).
 * `draft === null`: the typed values are not valid yet, so nothing is asked.
 */
export function usePricePreview(
  productId: string,
  skuId: string | null,
  draft: PricePreviewDraft | null | undefined,
) {
  return useQuery({
    queryKey: [
      ...qk.catalog.pricePreview(productId, skuId ?? ''),
      draft?.markupBps ?? null,
      draft?.minMarginTiyin ?? null,
      draft?.fixedPriceTiyin ?? null,
    ],
    queryFn: ({ signal }) => getPricePreview(productId, skuId ?? '', signal, draft ?? {}),
    enabled: skuId !== null && draft !== null,
  });
}
