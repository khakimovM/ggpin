import { describe, expect, it } from 'vitest';
import { AssetPathSchema } from './admin-catalog-schemas';
import {
  AdminMediaUploadBodySchema,
  MEDIA_DAILY_MAX_BYTES,
  MEDIA_DAILY_MAX_FILES,
  MEDIA_MAX_BASE64_LENGTH,
  MEDIA_MAX_BYTES,
  MediaFileNameSchema,
  mediaMimeOfExtension,
  mediaPathOf,
  parseMediaPath,
} from './admin-media-schemas';

const SHA = 'a'.repeat(64);

describe('catalog picture schemas (D-105)', () => {
  it('builds and parses the one site path of a picture', () => {
    expect(mediaPathOf(SHA, 'image/png')).toBe(`/media/${SHA}.png`);
    expect(mediaPathOf(SHA, 'image/jpeg')).toBe(`/media/${SHA}.jpg`);
    expect(mediaPathOf(SHA, 'image/webp')).toBe(`/media/${SHA}.webp`);
    expect(parseMediaPath(`/media/${SHA}.webp`)).toEqual({ sha256: SHA, extension: 'webp' });
    for (const bad of [
      `/media/${SHA}.svg`,
      `/media/${SHA.toUpperCase()}.png`,
      `/media/${SHA}.png?x=1`,
      `/media/../${SHA}.png`,
      `/media/${SHA.slice(1)}.png`,
      `/media/${SHA}.jpeg`,
    ]) {
      expect(parseMediaPath(bad)).toBeNull();
    }
    expect(MediaFileNameSchema.safeParse(`${SHA}.jpg`).success).toBe(true);
    expect(MediaFileNameSchema.safeParse(`${SHA}.svg`).success).toBe(false);
  });

  it('imageUrl takes an /assets/ path or an uploaded /media/ path, nothing else', () => {
    const ok = (value: string) => AssetPathSchema.safeParse(value).success;
    expect(ok('/assets/products/stars.webp')).toBe(true);
    expect(ok(`/media/${SHA}.png`)).toBe(true);
    expect(ok(`/media/${SHA}.svg`)).toBe(false);
    expect(ok(`/media/x.png`)).toBe(false);
    expect(ok('/assets//x.png')).toBe(false);
    expect(ok(`https://evil.example/media/${SHA}.png`)).toBe(false);
  });

  it('the upload body is strict, padded base64 of at most 1 MiB', () => {
    const ok = (body: unknown) => AdminMediaUploadBodySchema.safeParse(body).success;
    expect(MEDIA_MAX_BASE64_LENGTH).toBe(1_398_104);
    expect(ok({ fileBase64: 'iVBORw0KGgo=' })).toBe(true);
    expect(ok({ fileBase64: 'iVBORw0KGgo=', reason: 'Yangi rasm qo‘shildi' })).toBe(true);
    expect(ok({ fileBase64: 'data:image/png;base64,iVBORw0KGgo=' })).toBe(false);
    expect(ok({ fileBase64: 'iVBOR w0KGgo=' })).toBe(false);
    expect(ok({ fileBase64: 'iVBORw0KGgo' })).toBe(false);
    expect(ok({ fileBase64: 'iVBORw0KGgo=', mime: 'image/png' })).toBe(false);
    expect(ok({ fileBase64: 'A'.repeat(MEDIA_MAX_BASE64_LENGTH + 4) })).toBe(false);
    expect(MEDIA_MAX_BYTES).toBe(1_048_576);
  });

  it('the daily cap is 200 new pictures and 200 MiB per UTC day (SA L-3)', () => {
    expect(MEDIA_DAILY_MAX_FILES).toBe(200);
    expect(MEDIA_DAILY_MAX_BYTES).toBe(209_715_200);
  });

  it('an extension maps back to its one type; any other extension is null', () => {
    expect(mediaMimeOfExtension('png')).toBe('image/png');
    expect(mediaMimeOfExtension('jpg')).toBe('image/jpeg');
    expect(mediaMimeOfExtension('webp')).toBe('image/webp');
    for (const other of ['jpeg', 'svg', 'PNG', '', 'gif']) {
      expect(mediaMimeOfExtension(other)).toBeNull();
    }
  });
});
