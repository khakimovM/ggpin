import { MediaMimeSchema, mediaPathOf, type AdminMedia } from '@repo/shared';
import type { MediaInfo } from './admin-catalog-write.repository';

/**
 * The panel's view of a stored picture (D-105): its facts and its site path, never its bytes.
 * The upload's answer, its audit `after` and a replayed upload all read it from here.
 */
export function adminMediaOf(row: MediaInfo): AdminMedia {
  const mime = MediaMimeSchema.parse(row.mime);
  return {
    sha256: row.sha256,
    mime,
    width: row.width,
    height: row.height,
    sizeBytes: row.sizeBytes,
    url: mediaPathOf(row.sha256, mime),
  };
}
