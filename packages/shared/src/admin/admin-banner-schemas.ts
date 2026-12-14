// Store banners of the admin panel (docs/04 «Bannerlar», docs/09 «Marketing»): OWNER adds, edits
// and deletes the announcements above the web store's catalog; OPERATOR and SUPPORT read them.
// Texts in Uzbek and Russian, an optional picture (a MediaAsset by sha256, D-105), an optional
// button (texts + an internal path or a public https link), a colour and a glyph from fixed lists.
import { z } from 'zod';
import { ResourceIdSchema } from '../common-schemas';
import {
  BANNER_BUTTON_TEXT_MAX_LENGTH,
  BANNER_HREF_MAX_LENGTH,
  BANNER_SORT_MAX,
  BANNER_TEXT_MAX_LENGTH,
  BANNER_TITLE_MAX_LENGTH,
  BannerHrefSchema,
  BannerIconSchema,
  BannerThemeSchema,
} from '../catalog/banner-schemas';
import {
  AdminReasonSchema,
  IsoDateTimeSchema,
  adminSingleLine,
  adminStateResultShape,
} from './admin-common-schemas';
import { MediaMimeSchema, MediaPathSchema, MediaSha256Schema } from './admin-media-schemas';

/** Field codes a banner write may put in `details.fields[].code` (docs/04 «Xatolar (admin)»). */
export const ADMIN_BANNER_FIELD_ERROR_CODES = Object.freeze([
  /** path `banner`: a create when BANNER_MAX_COUNT banners exist already. */
  'BANNER_LIMIT',
  /** path `imageSha256`: no uploaded picture has this sha256 (the D-105 code). */
  'MEDIA_NOT_FOUND',
] as const);
export type AdminBannerFieldErrorCode = (typeof ADMIN_BANNER_FIELD_ERROR_CODES)[number];

export const AdminBannerButtonSchema = z.strictObject({
  textUz: adminSingleLine(BANNER_BUTTON_TEXT_MAX_LENGTH),
  textRu: adminSingleLine(BANNER_BUTTON_TEXT_MAX_LENGTH),
  href: BannerHrefSchema,
});
export type AdminBannerButton = z.infer<typeof AdminBannerButtonSchema>;

/**
 * The button as stored, in the panel's reads (PR #73 review): the link is a bounded string, not the
 * write rule, so one row saved under an older, looser rule never fails the whole list. The panel
 * flags such a row (`isBannerHref`) and its editor refuses to save it until the link is fixed.
 */
export const AdminBannerStoredButtonSchema = z.strictObject({
  textUz: z.string(),
  textRu: z.string(),
  href: z.string().min(1).max(BANNER_HREF_MAX_LENGTH),
});

const title = adminSingleLine(BANNER_TITLE_MAX_LENGTH);
const text = adminSingleLine(BANNER_TEXT_MAX_LENGTH);

/**
 * Create and edit send the whole banner (an edit replaces every field; the same body again is a
 * no-op). The text under the title is in both languages or in neither.
 */
export const AdminBannerBodySchema = z
  .strictObject({
    titleUz: title,
    titleRu: title,
    textUz: text.nullable(),
    textRu: text.nullable(),
    button: AdminBannerButtonSchema.nullable(),
    /** An uploaded picture (`POST /admin/media`), or null: the glyph (`icon`) is drawn instead. */
    imageSha256: MediaSha256Schema.nullable(),
    icon: BannerIconSchema.nullable(),
    theme: BannerThemeSchema,
    /** Ascending; ties by id. */
    sortOrder: z.number().int().min(0).max(BANNER_SORT_MAX),
    isActive: z.boolean(),
    reason: AdminReasonSchema.optional(),
  })
  .refine((body) => (body.textUz === null) === (body.textRu === null), {
    message: 'textUz and textRu go together',
    path: ['textRu'],
  });
export type AdminBannerBody = z.infer<typeof AdminBannerBodySchema>;

/** `POST /admin/banners/:id/delete`. */
export const AdminBannerDeleteBodySchema = z.strictObject({
  reason: AdminReasonSchema.optional(),
});
export type AdminBannerDeleteBody = z.infer<typeof AdminBannerDeleteBodySchema>;

export const AdminBannerImageSchema = z.strictObject({
  sha256: MediaSha256Schema,
  mime: MediaMimeSchema,
  /** `/media/<sha256>.<ext>`, for the panel's preview. */
  url: MediaPathSchema,
});

export const AdminBannerSchema = z.strictObject({
  id: ResourceIdSchema,
  titleUz: z.string(),
  titleRu: z.string(),
  textUz: z.string().nullable(),
  textRu: z.string().nullable(),
  button: AdminBannerStoredButtonSchema.nullable(),
  image: AdminBannerImageSchema.nullable(),
  icon: BannerIconSchema.nullable(),
  theme: BannerThemeSchema,
  sortOrder: z.number().int().min(0).max(BANNER_SORT_MAX),
  isActive: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type AdminBanner = z.infer<typeof AdminBannerSchema>;

/** Create and edit answer with the banner as it is after the write. */
export const AdminBannerResponseSchema = z.strictObject({
  banner: AdminBannerSchema,
  ...adminStateResultShape,
});
export type AdminBannerResponse = z.infer<typeof AdminBannerResponseSchema>;

/** A delete answers with the id it removed (a replay too, when the row is long gone). */
export const AdminBannerDeleteResponseSchema = z.strictObject({
  id: ResourceIdSchema,
  ...adminStateResultShape,
});
export type AdminBannerDeleteResponse = z.infer<typeof AdminBannerDeleteResponseSchema>;
