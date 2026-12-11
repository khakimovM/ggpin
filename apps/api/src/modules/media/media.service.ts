import { Inject, Injectable } from '@nestjs/common';
import { MEDIA_EXTENSIONS, MediaFileNameSchema, MediaMimeSchema } from '@repo/shared';
import { CLOCK, type Clock } from '../../common/clock/clock';
import { AppError } from '../../common/exceptions/app-error';
import { MEDIA_CACHE_LIMITS, MediaCache, type CachedMedia } from './media-cache';
import { MediaRepository } from './media.repository';

export type MediaFile = CachedMedia;

/** What the read needs of the repository (unit tests pass a plain fake). */
export type MediaStore = Pick<MediaRepository, 'mimeOf' | 'bytesOf'>;

/**
 * `GET /media/<sha256>.<ext>` (D-105, docs/04 «Rasmlar»): the picture whose hash AND type the name
 * gives. A bad name, an unknown hash and a known hash under another extension are one 404, so a
 * picture has exactly one URL and the extension can never make the browser read it as another type.
 *
 * Served from memory once read (SA M-1, media-cache.ts): a cached picture or a recent miss never
 * touches the database. Otherwise the type is read first and the bytes only when the extension
 * matches (SA L-1). Concurrent first reads of one name share one database read.
 */
@Injectable()
export class MediaService {
  private readonly cache: MediaCache;
  private readonly loading = new Map<string, Promise<MediaFile | null>>();

  constructor(
    @Inject(MediaRepository) private readonly repo: MediaStore,
    @Inject(CLOCK) clock: Clock,
  ) {
    this.cache = new MediaCache(MEDIA_CACHE_LIMITS, () => clock.now().getTime());
  }

  async file(name: string): Promise<MediaFile> {
    if (!MediaFileNameSchema.safeParse(name).success) throw new AppError('NOT_FOUND');
    const [sha256 = '', extension = ''] = name.split('.');
    const file = await this.lookup(sha256, extension, name);
    if (file === null) throw new AppError('NOT_FOUND');
    return file;
  }

  private async lookup(sha256: string, extension: string, name: string) {
    const cached = this.cache.get(sha256);
    if (cached === 'MISS') return null;
    if (cached !== undefined) return MEDIA_EXTENSIONS[cached.mime] === extension ? cached : null;
    const pending = this.loading.get(name);
    if (pending !== undefined) return pending;
    const load = this.load(sha256, extension).finally(() => this.loading.delete(name));
    this.loading.set(name, load);
    return load;
  }

  private async load(sha256: string, extension: string): Promise<MediaFile | null> {
    const stored = await this.repo.mimeOf(sha256);
    if (stored === null) {
      this.cache.putMiss(sha256);
      return null;
    }
    // The CHECK allows only the three types; anything else is never served.
    const mime = MediaMimeSchema.safeParse(stored);
    if (!mime.success || MEDIA_EXTENSIONS[mime.data] !== extension) return null;
    const bytes = await this.repo.bytesOf(sha256);
    if (bytes === null) return null;
    // A copy: a view could pin a larger pooled buffer the cache's byte count never sees.
    const file = { mime: mime.data, bytes: Buffer.from(bytes) };
    this.cache.put(sha256, file);
    return file;
  }
}
