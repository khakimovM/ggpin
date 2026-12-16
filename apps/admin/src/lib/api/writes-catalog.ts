// Catalog writes (docs/04 «Katalog», plan S8b, D-63 (8)): OWNER only; price writes carry the step-up code. Every one
// carries the registry's Idempotency-Key (the CSRF header is added by http.ts); the bodies come
// from the editors' builders and are typed by the shared schemas.
import {
  AdminCategoryUpdateResponseSchema,
  AdminMediaUploadResponseSchema,
  AdminProductMarkupResponseSchema,
  AdminProductReorderResponseSchema,
  AdminProductUpdateResponseSchema,
  AdminRouteUpdateResponseSchema,
  AdminSkuResponseSchema,
  type AdminCategoryUpdateBody,
  type AdminMediaUploadBody,
  type AdminProductMarkupBody,
  type AdminProductReorderBody,
  type AdminProductUpdateBody,
  type AdminRouteUpdateBody,
  type AdminSkuCreateBody,
  type AdminSkuUpdateBody,
} from '@repo/shared';
import { apiFetch } from './client';

const id = (value: string) => encodeURIComponent(value);

/** The audit row's target of a reorder (the API writes `Catalog/products`). */
export const REORDER_TARGET_ID = 'products';

export const updateCategory = (
  categoryId: string,
  body: AdminCategoryUpdateBody,
  idempotencyKey: string,
) =>
  apiFetch(
    {
      method: 'PATCH',
      path: `/admin/categories/${id(categoryId)}`,
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminCategoryUpdateResponseSchema,
  );

export const updateProduct = (
  productId: string,
  body: AdminProductUpdateBody,
  idempotencyKey: string,
) =>
  apiFetch(
    {
      method: 'PATCH',
      path: `/admin/products/${id(productId)}`,
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminProductUpdateResponseSchema,
  );

export const reorderProducts = (body: AdminProductReorderBody, idempotencyKey: string) =>
  apiFetch(
    {
      method: 'POST',
      path: '/admin/products/reorder',
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminProductReorderResponseSchema,
  );

/** One markup for every formula package of the product; always with the step-up code. */
export const updateProductMarkup = (
  productId: string,
  body: AdminProductMarkupBody,
  idempotencyKey: string,
) =>
  apiFetch(
    {
      method: 'POST',
      path: `/admin/products/${id(productId)}/markup`,
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminProductMarkupResponseSchema,
  );

export const createSku = (productId: string, body: AdminSkuCreateBody, idempotencyKey: string) =>
  apiFetch(
    {
      method: 'POST',
      path: `/admin/products/${id(productId)}/skus`,
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminSkuResponseSchema,
  );

export const updateSku = (skuId: string, body: AdminSkuUpdateBody, idempotencyKey: string) =>
  apiFetch(
    {
      method: 'PATCH',
      path: `/admin/skus/${id(skuId)}`,
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminSkuResponseSchema,
  );

export const updateRoute = (routeId: string, body: AdminRouteUpdateBody, idempotencyKey: string) =>
  apiFetch(
    {
      method: 'PATCH',
      path: `/admin/routes/${id(routeId)}`,
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminRouteUpdateResponseSchema,
  );

/** The registry target of a picture upload (the API's write runner names it `media`, D-105). */
export const MEDIA_TARGET_ID = 'media';

/** A catalog picture (D-105): PNG, JPEG or WEBP as padded base64; the API checks the bytes. */
export const uploadMedia = (body: AdminMediaUploadBody, idempotencyKey: string) =>
  apiFetch(
    {
      method: 'POST',
      path: '/admin/media',
      body,
      idempotencyKey,
      group: 'catalog',
    },
    AdminMediaUploadResponseSchema,
  );
