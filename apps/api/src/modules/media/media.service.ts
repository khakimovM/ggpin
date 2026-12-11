import { Injectable } from '@nestjs/common';
import {
  MEDIA_EXTENSIONS,
  MediaFileNameSchema,
  MediaMimeSchema,
  type MediaMime,
} from '@repo/shared';
import { AppError } from '../../common/exceptions/app-error';
import { MediaRepository } from './media.repository';

export interface MediaFile {
  readonly mime: MediaMime;
  readonly bytes: Buffer;
}

/**
 * `GET /media/<sha256>.<ext>` (D-105, docs/04 «Rasmlar»): the picture whose hash AND type the name
 * gives. A bad name, an unknown hash and a known hash under another extension are one 404, so a
 * picture has exactly one URL and the extension can never make the browser read it as another type.
 */
@Injectable()
export class MediaService {
  constructor(private readonly repo: MediaRepository) {}

  async file(name: string): Promise<MediaFile> {
    if (!MediaFileNameSchema.safeParse(name).success) throw new AppError('NOT_FOUND');
    const [sha256 = '', extension = ''] = name.split('.');
    const row = await this.repo.findBySha256(sha256);
    const mime = MediaMimeSchema.safeParse(row?.mime);
    if (row === null || !mime.success || MEDIA_EXTENSIONS[mime.data] !== extension) {
      throw new AppError('NOT_FOUND');
    }
    return {
      mime: mime.data,
      bytes: Buffer.from(row.bytes.buffer, row.bytes.byteOffset, row.bytes.byteLength),
    };
  }
}
