// Catalog pictures (D-105, docs/04 «Rasmlar»): the admin uploads a PNG, JPEG or WEBP as base64 in
// a JSON body (`POST /admin/media`, OWNER, Idempotency-Key, audited); the api keeps the bytes in
// Postgres (MediaAsset), content-addressed by SHA-256, and serves them publicly at
// `/media/<sha256>.<ext>` (immutable). `Product.imageUrl` then holds that site path. Never SVG: an
// SVG can carry script. The api recognises the type by magic bytes, never by a declared type.
import { z } from 'zod';
import { AdminReasonSchema, adminStateResultShape } from './admin-common-schemas';

/** Largest picture: 1 MiB of bytes (the base64 body is about 4/3 of it). */
export const MEDIA_MAX_BYTES = 1_048_576;
/** Longest side in pixels; larger pictures are refused (a decompression bomb, a huge thumbnail). */
export const MEDIA_MAX_SIDE_PX = 4096;
/**
 * New pictures per UTC day across all admins (SA L-3): at most this many files and this many bytes
 * (200 MiB). A stolen OWNER session cannot fill the database; a twin of a stored file is free.
 * Above it the upload is `MEDIA_DAILY_LIMIT`.
 */
export const MEDIA_DAILY_MAX_FILES = 200;
export const MEDIA_DAILY_MAX_BYTES = 200 * MEDIA_MAX_BYTES;
/** Base64 length of MEDIA_MAX_BYTES (4 characters per 3 bytes, padded). */
export const MEDIA_MAX_BASE64_LENGTH = 4 * Math.ceil(MEDIA_MAX_BYTES / 3);

export const MEDIA_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const MediaMimeSchema = z.enum(MEDIA_MIME_TYPES);
export type MediaMime = z.infer<typeof MediaMimeSchema>;

/** The file extension each type is served under (one per type, so one URL per picture). */
export const MEDIA_EXTENSIONS: Readonly<Record<MediaMime, string>> = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
});

/** The type an extension of a `/media/` path stands for; null for any other extension. */
export function mediaMimeOfExtension(extension: string): MediaMime | null {
  return MEDIA_MIME_TYPES.find((mime) => MEDIA_EXTENSIONS[mime] === extension) ?? null;
}

export const MediaSha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

/** `<sha256>.<ext>`: the one path segment of `GET /media/:file`. */
export const MediaFileNameSchema = z.string().regex(/^[0-9a-f]{64}\.(png|jpg|webp)$/);

/** The site path of an uploaded picture, as `Product.imageUrl` stores it. */
export const MEDIA_PATH_PATTERN = /^\/media\/[0-9a-f]{64}\.(png|jpg|webp)$/;
export const MediaPathSchema = z.string().regex(MEDIA_PATH_PATTERN);

export function mediaPathOf(sha256: string, mime: MediaMime): string {
  return `/media/${sha256}.${MEDIA_EXTENSIONS[mime]}`;
}

/** The sha256 and extension of a `/media/...` path; null for any other path. */
export function parseMediaPath(path: string): { sha256: string; extension: string } | null {
  if (!MEDIA_PATH_PATTERN.test(path)) return null;
  const [sha256 = '', extension = ''] = path.slice('/media/'.length).split('.');
  return { sha256, extension };
}

/** Standard base64 (RFC 4648 §4), padded, no whitespace or data: prefix. */
const Base64Schema = z
  .string()
  .min(4)
  .max(MEDIA_MAX_BASE64_LENGTH)
  .refine((value) => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value), {
    message: 'not base64',
  });

export const AdminMediaUploadBodySchema = z.strictObject({
  fileBase64: Base64Schema,
  reason: AdminReasonSchema.optional(),
});
export type AdminMediaUploadBody = z.infer<typeof AdminMediaUploadBodySchema>;

export const AdminMediaSchema = z.strictObject({
  sha256: MediaSha256Schema,
  mime: MediaMimeSchema,
  width: z.number().int().min(1).max(MEDIA_MAX_SIDE_PX),
  height: z.number().int().min(1).max(MEDIA_MAX_SIDE_PX),
  sizeBytes: z.number().int().min(1).max(MEDIA_MAX_BYTES),
  /** The site path to put in `imageUrl`: `/media/<sha256>.<ext>`. */
  url: MediaPathSchema,
});
export type AdminMedia = z.infer<typeof AdminMediaSchema>;

/**
 * The upload's answer. The same file uploaded again (by anyone) is the same row: `applied: false`,
 * `auditId: null`, nothing written (the catalog no-op rule). A replay of the same Idempotency-Key
 * answers the first call's auditId with `applied: false`.
 */
export const AdminMediaUploadResponseSchema = z.strictObject({
  media: AdminMediaSchema,
  ...adminStateResultShape,
});
export type AdminMediaUploadResponse = z.infer<typeof AdminMediaUploadResponseSchema>;
