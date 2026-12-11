import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  MEDIA_MAX_BYTES,
  MEDIA_MAX_SIDE_PX,
  MediaMimeSchema,
  mediaPathOf,
  type AdminMedia,
  type AdminMediaUploadBody,
  type AdminMediaUploadResponse,
} from '@repo/shared';
import { checkedReason } from '../../../common/admin/admin-input';
import { runActorTransaction } from '../../../common/admin/admin-transaction';
import { checkedAuditActor, type AdminActor } from '../../../common/admin/audit-actor';
import { confirmActorInTx } from '../../../common/admin/audit-actor.check';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import { sniffImage, type SniffedImage } from '../../media/media-sniff';
import {
  AdminCatalogWriteRepository,
  type MediaInfo,
  type MediaWriteStore,
} from './admin-catalog-write.repository';
import { catalogRuleError } from './admin-catalog-write.rules';

/** The audit row's target of an upload is the picture's hash (`MediaAsset/<sha256>`). */
export const MEDIA_TARGET_TYPE = 'MediaAsset';

/**
 * A picture's bytes, checked: a PNG, JPEG or WEBP by its magic bytes (never what the client says;
 * SVG, HTML or a renamed text file is `MEDIA_TYPE`), at most 1 MiB, each side 1..4096 px. Runs
 * before any transaction: a refused file reads and writes nothing.
 */
export function checkedPicture(fileBase64: string): { bytes: Buffer; image: SniffedImage } {
  const bytes = Buffer.from(fileBase64, 'base64');
  if (bytes.length > MEDIA_MAX_BYTES) throw catalogRuleError('fileBase64', 'MEDIA_TOO_LARGE');
  const image = sniffImage(bytes);
  if (image === null) throw catalogRuleError('fileBase64', 'MEDIA_TYPE');
  const side = (px: number) => Number.isInteger(px) && px >= 1 && px <= MEDIA_MAX_SIDE_PX;
  if (!side(image.width) || !side(image.height)) {
    throw catalogRuleError('fileBase64', 'MEDIA_DIMENSIONS');
  }
  return { bytes, image };
}

/** The panel's view of a stored picture (its bytes never leave through the admin API). */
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

/**
 * `POST /admin/media` (D-105, docs/04 «Rasmlar»), OWNER like every catalog write. Content-addressed:
 * the SHA-256 of the bytes is the key, so the same file uploaded again is the same row and writes
 * nothing (`applied: false`, `auditId: null`, the catalog no-op rule). A new picture is ONE
 * transaction: the acting admin re-read (confirmActorInTx), the insert and its MEDIA_UPLOAD audit
 * row whose id is the Idempotency-Key's. The picture shows nowhere until a product update points
 * `imageUrl` at it, so nothing here alerts anyone.
 */
@Injectable()
export class AdminMediaService {
  constructor(
    @Inject(AdminCatalogWriteRepository) private readonly repo: MediaWriteStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async upload(actor: AdminActor, body: AdminMediaUploadBody): Promise<AdminMediaUploadResponse> {
    const { bytes, image } = checkedPicture(body.fileBase64);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const checked = checkedAuditActor(actor);
    const why = body.reason === undefined ? undefined : checkedReason(body.reason);
    const now = this.clock.now();
    return runActorTransaction(this.repo, checked, async (tx) => {
      const who = await confirmActorInTx(tx, checked, now);
      const info: MediaInfo = {
        sha256,
        mime: image.mime,
        width: image.width,
        height: image.height,
        sizeBytes: bytes.length,
      };
      const created = await this.repo.insertMedia(tx, {
        ...info,
        bytes: new Uint8Array(bytes),
        createdById: actor.adminId,
      });
      if (created) {
        await this.repo.createAudit(tx, {
          id: actor.request.auditId,
          actorId: actor.adminId,
          ip: actor.ip,
          action: 'MEDIA_UPLOAD',
          targetType: MEDIA_TARGET_TYPE,
          targetId: sha256,
          before: {},
          after: { ...adminMediaOf(info), ...who },
          reason: why,
        });
      }
      // The stored row: the same bytes always give the same type and size, so a twin's row and
      // this file's answer are one picture.
      const stored = await this.repo.mediaInfo(tx, sha256);
      if (stored === null) throw new AppError('INTERNAL_ERROR');
      return created
        ? { media: adminMediaOf(stored), auditId: actor.request.auditId, applied: true }
        : { media: adminMediaOf(stored), auditId: null, applied: false };
    });
  }
}
