// The dev mock of `POST /admin/media` (D-105, docs/04 «Rasmlar»): like the API, OWNER only, the
// type is read from the magic bytes (never SVG), at most MEDIA_MAX_BYTES, and the picture is named
// by a hash of its bytes, so the same file again is the same row (`applied: false`, `auditId:
// null`). Only a PNG's size is read from its header; other types get a plausible fixed size (the
// mock is not a decoder: the API's own checks are tested in apps/api).
import {
  AdminMediaUploadBodySchema,
  AdminMediaUploadResponseSchema,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_SIDE_PX,
  mediaPathOf,
  type MediaMime,
} from '@repo/shared';
import { ok, type MockRoute } from './router';
import { fieldError, writeRoute } from './write-kit';

const MOCK_SIDE_PX = 512;

function bytesOf(base64: string): Uint8Array {
  const text = atob(base64);
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

const startsWith = (bytes: Uint8Array, prefix: readonly number[], at = 0) =>
  prefix.every((byte, index) => bytes[at + index] === byte);

function mimeOf(bytes: Uint8Array): MediaMime | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // "RIFF" <size> "WEBP"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8))
    return 'image/webp';
  return null;
}

function sizeOf(bytes: Uint8Array, mime: MediaMime): { width: number; height: number } {
  if (mime !== 'image/png' || bytes.length < 24) {
    return { width: MOCK_SIDE_PX, height: MOCK_SIDE_PX };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * A stand-in for the SHA-256 (the route's `run` is synchronous): 64 hex digits from eight FNV-1a
 * passes with different seeds. Deterministic, so the same file is the same picture, as in the API.
 */
function fakeSha256Of(bytes: Uint8Array): string {
  let hex = '';
  for (let seed = 0; seed < 8; seed += 1) {
    let hash = (0x811c9dc5 ^ Math.imul(seed + 1, 0x9e3779b1)) >>> 0;
    for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
    hex += hash.toString(16).padStart(8, '0');
  }
  return hex;
}

export const mediaWriteRoutes: readonly MockRoute[] = [
  writeRoute({
    pattern: '/admin/media',
    permission: 'catalog.mediaUpload',
    body: AdminMediaUploadBodySchema,
    response: AdminMediaUploadResponseSchema,
    run: (context) => {
      const bytes = bytesOf(context.body.fileBase64);
      if (bytes.length > MEDIA_MAX_BYTES) return fieldError('fileBase64', 'MEDIA_TOO_LARGE');
      const mime = mimeOf(bytes);
      if (mime === null) return fieldError('fileBase64', 'MEDIA_TYPE');
      const { width, height } = sizeOf(bytes, mime);
      const side = (px: number) => px >= 1 && px <= MEDIA_MAX_SIDE_PX;
      if (!side(width) || !side(height)) return fieldError('fileBase64', 'MEDIA_DIMENSIONS');
      const sha256 = fakeSha256Of(bytes);
      const url = mediaPathOf(sha256, mime);
      const media = { sha256, mime, width, height, sizeBytes: bytes.length, url };
      const known = context.journal.audit.some(
        (row) => row.action === 'MEDIA_UPLOAD' && row.targetId === sha256,
      );
      if (known) return ok({ media, auditId: null, applied: false });
      context.audit({
        action: 'MEDIA_UPLOAD',
        targetType: 'MediaAsset',
        targetId: sha256,
        reason: context.body.reason ?? null,
      });
      return ok({ media, auditId: context.auditId, applied: true });
    },
  }),
];
