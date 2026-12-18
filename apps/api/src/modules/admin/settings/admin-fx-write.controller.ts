import { Body, HttpCode, Ip, Post } from '@nestjs/common';
import type { AdminFxJumpLimitResponse, AdminFxSetResponse } from '@repo/shared';
import { RequestReceivedAt } from '../../../common/http/request-received';
import { IdempotencyKey } from '../../payments/idempotency-key.decorator';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import type { AdminPrincipal } from '../common/admin-request';
import { CurrentAdmin } from '../common/current-admin.decorator';
import { AdminWriteRunner } from '../write/admin-write.runner';
import { AdminFxLimitService } from './admin-fx-limit.service';
import { AdminFxJumpLimitBodyDto, AdminFxSetBodyDto } from './admin-fx-write.dto';
import { AdminFxWriteService } from './admin-fx-write.service';

/** The jump limit is one setting: its request hash names the pair it guards. */
const JUMP_LIMIT_TARGET = 'TON_USDT';

// The two writes of «Sozlamalar va kurs» (docs/04), OWNER only (matrix `fx.*`), each on
// AdminWriteRunner: the Idempotency-Key's replay before any check, then one service transaction.
@AdminController('')
export class AdminFxWriteController {
  constructor(
    private readonly runner: AdminWriteRunner,
    private readonly rates: AdminFxWriteService,
    private readonly limits: AdminFxLimitService,
  ) {}

  @AdminAction('fx.set')
  @Post('fx')
  @HttpCode(200)
  setRate(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Body() body: AdminFxSetBodyDto,
  ): Promise<AdminFxSetResponse> {
    const { pair, rate, otp } = body;
    return this.runner.run(
      {
        principal,
        ip,
        receivedAtMs,
        key,
        targetId: pair,
        body,
        otp,
        permission: 'fx.set',
        confirmation: () => ({ action: 'fx.set', pair, rate }),
        replay: (row) => this.rates.replay(row),
      },
      (actor) => this.rates.set(actor, body),
    );
  }

  @AdminAction('fx.jumpLimit')
  @Post('fx/jump-limit')
  @HttpCode(200)
  setJumpLimit(
    @CurrentAdmin() principal: AdminPrincipal,
    @Ip() ip: string,
    @IdempotencyKey() key: string,
    @RequestReceivedAt() receivedAtMs: number,
    @Body() body: AdminFxJumpLimitBodyDto,
  ): Promise<AdminFxJumpLimitResponse> {
    const { maxJumpBps, otp } = body;
    return this.runner.run(
      {
        principal,
        ip,
        receivedAtMs,
        key,
        targetId: JUMP_LIMIT_TARGET,
        body,
        otp,
        permission: 'fx.jumpLimit',
        confirmation: () => ({ action: 'fx.jumpLimit', maxJumpBps }),
        replay: (row) => this.limits.replay(row),
      },
      (actor) => this.limits.set(actor, body),
    );
  }
}
