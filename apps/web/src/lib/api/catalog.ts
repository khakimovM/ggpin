import {
  CatalogBannerSchema,
  CatalogCategorySchema,
  CatalogProductDetailSchema,
  CatalogProductListItemSchema,
  type CatalogBanner,
  type CatalogCategory,
  type CatalogListMeta,
  type CatalogProductDetail,
  type CatalogProductListItem,
  type Locale,
} from '@repo/shared';
import { z } from 'zod';
import { apiFetch, apiFetchList } from './client';
import { resourceId } from './path';

// The catalog is public (`@PublicCache`): no cookie, no token, and the HTTP cache may serve it
// (`cache: 'default'`; every other request defaults to `no-store`).

export interface ProductListParams {
  category?: string;
  q?: string;
  locale: Locale;
  page?: number;
  limit?: number;
}

export function getCategories(locale: Locale, signal?: AbortSignal): Promise<CatalogCategory[]> {
  return apiFetch(
    {
      path: '/catalog/categories',
      query: { locale },
      session: 'anonymous',
      cache: 'default',
      signal,
    },
    CatalogCategorySchema.array(),
  );
}

/**
 * The store banners the admin panel manages: active only, in the asked language. Each row is
 * checked on its own and a row the shared schema refuses is dropped (audit L-3): one bad row must
 * not fail the whole list, which would bring the built-in default banners back.
 */
export async function getBanners(locale: Locale, signal?: AbortSignal): Promise<CatalogBanner[]> {
  const rows = await apiFetch(
    {
      path: '/catalog/banners',
      query: { locale },
      session: 'anonymous',
      cache: 'default',
      signal,
    },
    z.array(z.unknown()),
  );
  return validBanners(rows);
}

/** The rows the shared schema accepts, in their order. */
export function validBanners(rows: readonly unknown[]): CatalogBanner[] {
  return rows.flatMap((row) => {
    const parsed = CatalogBannerSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

export function getProducts(
  params: ProductListParams,
  signal?: AbortSignal,
): Promise<{ items: CatalogProductListItem[]; meta: CatalogListMeta }> {
  const { category, q, locale, page, limit } = params;
  return apiFetchList(
    {
      path: '/catalog/products',
      query: { category, q, locale, page, limit },
      session: 'anonymous',
      cache: 'default',
      signal,
    },
    CatalogProductListItemSchema,
  );
}

export async function getProduct(
  slug: string,
  locale: Locale,
  signal?: AbortSignal,
): Promise<CatalogProductDetail> {
  return apiFetch(
    {
      path: `/catalog/products/${resourceId(slug)}`,
      query: { locale },
      session: 'anonymous',
      cache: 'default',
      signal,
    },
    CatalogProductDetailSchema,
  );
}
