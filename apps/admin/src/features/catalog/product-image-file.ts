import { MEDIA_MAX_BYTES, MEDIA_MIME_TYPES, parseMediaPath } from '@repo/shared';
import { env } from '../../env';

// The picker's side of a catalog picture upload (D-105). Every check here is UX only: the API reads
// the type from the magic bytes and decides the size and the dimensions.

/** What `accept` offers in the file dialog. */
export const MEDIA_ACCEPT = MEDIA_MIME_TYPES.join(',');

/** Shown sizes are whole kilobytes, rounded up (a 1 KB + 1 byte file is never "1 KB"). */
export const kilobytes = (bytes: number) => Math.ceil(bytes / 1024);

export const MEDIA_MAX_KB = kilobytes(MEDIA_MAX_BYTES);

export interface ChosenImage {
  name: string;
  sizeBytes: number;
  /** `data:<type>;base64,...`: the preview (the admin CSP allows `data:` images, never `blob:`). */
  dataUrl: string;
  /** The body's `fileBase64`: the same bytes without the `data:` prefix. */
  base64: string;
}

export type FileIssue = 'wrongType' | 'tooLarge';

/** Why the picker refuses `file` before reading it, or null. */
export function fileIssue(file: Pick<File, 'type' | 'size'>): FileIssue | null {
  if (!MEDIA_MIME_TYPES.some((mime) => mime === file.type)) return 'wrongType';
  if (file.size > MEDIA_MAX_BYTES) return 'tooLarge';
  return null;
}

/** Reads `file` as a data URL; rejects when the browser cannot read it. */
export function readChosenImage(file: File): Promise<ChosenImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read failed'));
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const comma = dataUrl.indexOf(',');
      if (!dataUrl.startsWith('data:') || comma < 0) {
        reject(new Error('read failed'));
        return;
      }
      resolve({ name: file.name, sizeBytes: file.size, dataUrl, base64: dataUrl.slice(comma + 1) });
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Where the panel loads an uploaded picture from: the API's public `/media/` route under the API
 * base (`…/api/v1`), which the admin host proxies too. Null for any path that is not an upload.
 */
export function adminMediaSrc(path: string, apiBase: string = env.VITE_API_URL): string | null {
  if (parseMediaPath(path) === null) return null;
  return `${apiBase.replace(/\/+$/, '')}${path}`;
}
