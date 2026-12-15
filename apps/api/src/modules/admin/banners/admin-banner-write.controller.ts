import { Body, HttpCode, Ip, Param, Patch, Post } from '@nestjs/common';
import type { AdminBannerDeleteResponse, AdminBannerResponse } from '@repo/shared';
import { RequestReceivedAt } from '../../../common/http/request-received';
import { IdempotencyKey } from '../../payments/idempotency-key.decorator';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import type { AdminPrincipal } from '../common/admin-request';
import { CurrentAdmin } from '../common/current-admin.decorator';
import { adminResourceId } from '../read/admin-read-view';
import { AdminWriteRunner } from '../write/admin-write.runner';
import { AdminBannerWriteService } from './admin-banner-write.service';
import { AdminBannerBodyDto, AdminBannerDeleteBodyDto } from './admin-banner.dto';
import { AdminBannerReplays } from './admin-banner.replays';

/** A create has no id yet: its request hash binds this label (the audit row gets the new id). */
const CREATE_TARGET = 'banners';

// The banner writes (docs/04 «Bannerlar»): OWNER only (matrix `banners.*`, marketing D-72 (12)),
// each on AdminWriteRunner (CSRF, Idempotency-Key replay before any check) and one service
// transaction with its AuditLog row. No step-up code: a banner moves no money.
@AdminController('banners')
export class AdminBannerWriteController {
  constructor(
    private readonly runner: AdminWriteRunner,
    private readonly replays: AdminBannerReplays,
    private readonly banners: AdminBannerWriteService,
  ) {}

  @AdminAction('banners.create')
  @Post()
  @HttpCode(200)
  create(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Body() body: AdminBannerBodyDto,
  ): Promise<AdminBannerResponse> {
    return this.runner.run(
      {
        ...{ principal, ip, receivedAtMs, key, body },
        targetId: CREATE_TARGET,
        permission: 'banners.create',
        replay: (row) => this.replays.answer(row),
      },
      (actor) => this.banners.create(actor, body),
    );
  }

  @AdminAction('banners.update')
  @Patch(':id')
  update(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminBannerBodyDto,
  ): Promise<AdminBannerResponse> {
    const targetId = adminResourceId(id);
    return this.runner.run(
      {
        ...{ principal, ip, receivedAtMs, key, targetId, body },
        permission: 'banners.update',
        replay: (row) => this.replays.answer(row),
      },
      (actor) => this.banners.update(actor, targetId, body),
    );
  }

  @AdminAction('banners.delete')
  @Post(':id/delete')
  @HttpCode(200)
  delete(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminBannerDeleteBodyDto,
  ): Promise<AdminBannerDeleteResponse> {
    const targetId = adminResourceId(id);
    return this.runner.run(
      {
        ...{ principal, ip, receivedAtMs, key, targetId, body },
        permission: 'banners.delete',
        replay: (row) => this.replays.deleted(row),
      },
      (actor) => this.banners.delete(actor, targetId, body.reason),
    );
  }
}
