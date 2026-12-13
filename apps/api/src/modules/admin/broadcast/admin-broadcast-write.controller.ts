import { Body, HttpCode, Ip, Param, Patch, Post } from '@nestjs/common';
import type { AdminBroadcastResponse, AdminOtpAnswer, AdminPermission } from '@repo/shared';
import type { AdminActor } from '../../../common/admin/audit-actor';
import { RequestReceivedAt } from '../../../common/http/request-received';
import { IdempotencyKey } from '../../payments/idempotency-key.decorator';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import type { AdminPrincipal } from '../common/admin-request';
import { CurrentAdmin } from '../common/current-admin.decorator';
import { adminResourceId } from '../read/admin-read-view';
import { AdminWriteRunner } from '../write/admin-write.runner';
import { AdminBroadcastReplays } from './admin-broadcast.replays';
import { AdminBroadcastWriteService } from './admin-broadcast-write.service';
import {
  AdminBroadcastDraftBodyDto,
  AdminBroadcastEmptyBodyDto,
  AdminBroadcastSendBodyDto,
} from './admin-broadcast.dto';

interface Call {
  readonly principal: AdminPrincipal;
  readonly ip: string;
  readonly receivedAtMs: number;
  readonly key: string;
  readonly targetId: string;
  readonly body: object;
  readonly permission: AdminPermission;
  /** Send only: the step-up answer and the body its code is bound to (D-106). */
  readonly otp?: AdminOtpAnswer | undefined;
  readonly confirmation?: () => unknown;
}

/** A create has no id yet: its request hash binds this label (the audit row gets the new id). */
const CREATE_TARGET = 'broadcasts';

// The broadcast writes (docs/04 «Rassilka», D-72 (11)(12), D-106): OWNER only (matrix
// `broadcasts.*`), each on AdminWriteRunner (CSRF, Idempotency-Key replay before any check) and
// one service transaction with its AuditLog row. Send also takes the step-up code, after a test
// to self (D-72 (11), owner decision 2026-12-13, D-106).
@AdminController('broadcasts')
export class AdminBroadcastWriteController {
  constructor(
    private readonly runner: AdminWriteRunner,
    private readonly replays: AdminBroadcastReplays,
    private readonly broadcasts: AdminBroadcastWriteService,
  ) {}

  @AdminAction('broadcasts.create')
  @Post()
  @HttpCode(200)
  create(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Body() body: AdminBroadcastDraftBodyDto,
  ): Promise<AdminBroadcastResponse> {
    return this.run(
      {
        principal,
        ip,
        receivedAtMs,
        key,
        targetId: CREATE_TARGET,
        body,
        permission: 'broadcasts.create',
      },
      (actor) => this.broadcasts.create(actor, body),
    );
  }

  @AdminAction('broadcasts.update')
  @Patch(':id')
  update(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminBroadcastDraftBodyDto,
  ): Promise<AdminBroadcastResponse> {
    const targetId = adminResourceId(id);
    return this.run(
      { principal, ip, receivedAtMs, key, targetId, body, permission: 'broadcasts.update' },
      (actor) => this.broadcasts.update(actor, targetId, body),
    );
  }

  @AdminAction('broadcasts.test')
  @Post(':id/test')
  @HttpCode(200)
  test(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminBroadcastEmptyBodyDto,
  ): Promise<AdminBroadcastResponse> {
    const targetId = adminResourceId(id);
    return this.run(
      { principal, ip, receivedAtMs, key, targetId, body, permission: 'broadcasts.test' },
      (actor) => this.broadcasts.test(actor, targetId),
    );
  }

  @AdminAction('broadcasts.send')
  @Post(':id/send')
  @HttpCode(200)
  send(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminBroadcastSendBodyDto,
  ): Promise<AdminBroadcastResponse> {
    const targetId = adminResourceId(id);
    const permission = 'broadcasts.send';
    return this.run(
      {
        ...{ principal, ip, receivedAtMs, key, targetId, body, permission, otp: body.otp },
        confirmation: () => ({ action: permission, targetId }),
      },
      (actor) => this.broadcasts.send(actor, targetId),
    );
  }

  @AdminAction('broadcasts.cancel')
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Param('id') id: string,
    @Body() body: AdminBroadcastEmptyBodyDto,
  ): Promise<AdminBroadcastResponse> {
    const targetId = adminResourceId(id);
    return this.run(
      { principal, ip, receivedAtMs, key, targetId, body, permission: 'broadcasts.cancel' },
      (actor) => this.broadcasts.cancel(actor, targetId),
    );
  }

  private run(
    call: Call,
    work: (actor: AdminActor) => Promise<AdminBroadcastResponse>,
  ): Promise<AdminBroadcastResponse> {
    return this.runner.run({ ...call, replay: (row) => this.replays.answer(row) }, work);
  }
}
