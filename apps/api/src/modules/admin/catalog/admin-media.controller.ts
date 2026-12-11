import { Body, HttpCode, Ip, Post } from '@nestjs/common';
import type { AdminMediaUploadResponse } from '@repo/shared';
import { RequestReceivedAt } from '../../../common/http/request-received';
import { MEDIA_UPLOAD_BODY_LIMIT_BYTES } from '../../../common/http/http-limits';
import { RouteBodyLimit } from '../../../common/http/route-body-limit';
import { IdempotencyKey } from '../../payments/idempotency-key.decorator';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import type { AdminPrincipal } from '../common/admin-request';
import { CurrentAdmin } from '../common/current-admin.decorator';
import { AdminWriteRunner } from '../write/admin-write.runner';
import { AdminCatalogWriteReplays } from './admin-catalog-write.replays';
import { AdminMediaUploadBodyDto } from './admin-media.dto';
import { AdminMediaService } from './admin-media.service';

/**
 * The runner's target of an upload: the picture has no id before the body is read, so the key is
 * bound to this label + the body (whose hash covers the file). The audit row names the sha256.
 */
export const MEDIA_UPLOAD_TARGET = 'media';

// `POST /admin/media` (D-105, docs/04 «Rasmlar»): a catalog picture as base64 in JSON, OWNER only
// (matrix `catalog.mediaUpload`), on AdminWriteRunner (Idempotency-Key replay before any check),
// no step-up code. The only route with a body above 1 MiB (RouteBodyLimit, 1.5 MiB).
@AdminController('media')
export class AdminMediaController {
  constructor(
    private readonly runner: AdminWriteRunner,
    private readonly replays: AdminCatalogWriteReplays,
    private readonly media: AdminMediaService,
  ) {}

  @AdminAction('catalog.mediaUpload')
  @RouteBodyLimit(MEDIA_UPLOAD_BODY_LIMIT_BYTES)
  @Post()
  @HttpCode(200)
  upload(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Body() body: AdminMediaUploadBodyDto,
  ): Promise<AdminMediaUploadResponse> {
    return this.runner.run(
      {
        ...{ principal, ip, receivedAtMs, key, body },
        targetId: MEDIA_UPLOAD_TARGET,
        permission: 'catalog.mediaUpload',
        replay: (row) => this.replays.media(row),
      },
      (actor) => this.media.upload(actor, body),
    );
  }
}
