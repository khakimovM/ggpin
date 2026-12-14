// Store banners (docs/04 «Bannerlar», docs/09 «Marketing»): every role reads; OWNER creates, edits
// and deletes. Writes carry the registry's Idempotency-Key (the CSRF header is added by http.ts);
// every answer is parsed with the shared schema.
import {
  AdminBannerDeleteResponseSchema,
  AdminBannerResponseSchema,
  AdminBannerSchema,
  type AdminBannerBody,
  type AdminBannerDeleteBody,
} from '@repo/shared';
import { z } from 'zod';
import { apiFetch } from './client';

const id = (value: string) => encodeURIComponent(value);

/** The registry target of a new banner (no id exists before the create). */
export const BANNER_CREATE_TARGET = 'banners';

/** `GET /admin/banners`: every banner (at most 20, not paged), in `sortOrder`. */
export const listBanners = (signal?: AbortSignal) =>
  apiFetch({ path: '/admin/banners', group: 'banners', signal }, z.array(AdminBannerSchema));

/** `GET /admin/banners/:id`: one banner as it is now (the on/off switch builds its body from it). */
export const getBanner = (bannerId: string, signal?: AbortSignal) =>
  apiFetch({ path: `/admin/banners/${id(bannerId)}`, group: 'banners', signal }, AdminBannerSchema);

export const createBanner = (body: AdminBannerBody, idempotencyKey: string) =>
  apiFetch(
    { method: 'POST', path: '/admin/banners', body, idempotencyKey, group: 'banners' },
    AdminBannerResponseSchema,
  );

/** Replaces every field of the banner (the same body again is a no-op). */
export const updateBanner = (bannerId: string, body: AdminBannerBody, idempotencyKey: string) =>
  apiFetch(
    {
      method: 'PATCH',
      path: `/admin/banners/${id(bannerId)}`,
      body,
      idempotencyKey,
      group: 'banners',
    },
    AdminBannerResponseSchema,
  );

export const deleteBanner = (
  bannerId: string,
  body: AdminBannerDeleteBody,
  idempotencyKey: string,
) =>
  apiFetch(
    {
      method: 'POST',
      path: `/admin/banners/${id(bannerId)}/delete`,
      body,
      idempotencyKey,
      group: 'banners',
    },
    AdminBannerDeleteResponseSchema,
  );
