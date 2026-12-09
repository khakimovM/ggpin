import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import type {
  CancelTopupIntentResponse,
  PayLinkResponse,
  PaymentMethodsResponse,
} from '@repo/shared';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { BetaGateGuard } from '../../common/beta/beta-gate.guard';
import {
  CancelTopupIntentBodyDto,
  CreateTopupIntentBodyDto,
  IntentListQueryDto,
  IntentParamsDto,
  PayLinkBodyDto,
} from './dto/topup.dto';
import type {
  IntentAudience,
  TopupIntentCreatedView,
  TopupIntentView,
} from './entities/intent.mapper';
import { IdempotencyKey } from './idempotency-key.decorator';
import { TopupCreateGuard } from './topup-create.guard';
import { PaymentMethodsService } from './payment-methods.service';
import { TopupIntentsService } from './topup-intents.service';

// Session routes of the P2P top-up (docs/04 "To‘lovlar"). Every answer is per user, so the
// default `no-store` stays. Cookie-session POSTs pass the global CsrfGuard (X-CSRF-Token +
// Origin, D-26); Mini App Bearer requests do not need it. `userId` only from the session.
// The session channel (`tg` Mini App bearer / `web` cookie, from the verified token) decides
// whether the intent answers carry the card: a Mini App session always gets `card: null`.
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly intents: TopupIntentsService,
    private readonly paymentMethods: PaymentMethodsService,
  ) {}

  @Get('methods')
  methods(): Promise<PaymentMethodsResponse> {
    return this.paymentMethods.methods();
  }

  // The beta gate first (D-73 (12)): a refused caller must not spend the request-rate budget.
  @Post('intents')
  @UseGuards(BetaGateGuard, TopupCreateGuard)
  create(
    @CurrentUser('id') userId: string,
    @CurrentUser('channel') audience: IntentAudience,
    @IdempotencyKey() idempotencyKey: string,
    @Body() body: CreateTopupIntentBodyDto,
  ): Promise<TopupIntentCreatedView> {
    return this.intents.create(userId, idempotencyKey, body, audience);
  }

  @Get('intents')
  list(
    @CurrentUser('id') userId: string,
    @CurrentUser('channel') audience: IntentAudience,
    @Query() query: IntentListQueryDto,
  ): Promise<TopupIntentView[]> {
    return this.intents.list(userId, query, audience);
  }

  @Get('intents/:id')
  get(
    @CurrentUser('id') userId: string,
    @CurrentUser('channel') audience: IntentAudience,
    @Param() params: IntentParamsDto,
  ): Promise<TopupIntentView> {
    return this.intents.get(userId, params.id, audience);
  }

  @Post('intents/:id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser('id') userId: string,
    @Param() params: IntentParamsDto,
    @Body() _body: CancelTopupIntentBodyDto,
  ): Promise<CancelTopupIntentResponse> {
    return this.intents.cancel(userId, params.id);
  }

  // A fresh pay link is the way to pay an older request: gated like creation (fail closed).
  // Cancel stays open, so a refused user can still release a reserved amount.
  @Post('intents/:id/pay-link')
  @UseGuards(BetaGateGuard)
  @HttpCode(200)
  payLink(
    @CurrentUser('id') userId: string,
    @Param() params: IntentParamsDto,
    @Body() _body: PayLinkBodyDto,
  ): Promise<PayLinkResponse> {
    return this.intents.rotatePayLink(userId, params.id);
  }
}
