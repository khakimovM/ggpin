import { Inject, Injectable } from '@nestjs/common';
import {
  ADMIN_OTP_NOT_REQUIRED_ERROR,
  adminCodeIssueDecision,
  roleHas,
  type AdminConfirmationBody,
  type AdminConfirmationResponse,
  type OtpCheckInput,
} from '@repo/shared';
import { stepUpFlagList } from '../../../common/admin/step-up';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import { lowersCardLimit } from '../../payments/card-admin.step-up';
import { CardPauseService } from '../../payments/card-pause.service';
import { creditOtpFlags } from '../../payments/review-credit.checks';
import { ReviewCreditService } from '../../payments/review-credit.service';
import { adjustBindingFlags, refuseUnconfirmedSets } from '../../wallet/wallet-admin.input';
import { WalletAdminService } from '../../wallet/wallet-admin.service';
import { broadcastStatusOf } from '../broadcast/admin-broadcast.mapper';
import { AdminBroadcastRepository } from '../broadcast/admin-broadcast.repository';
import { broadcastError } from '../broadcast/admin-broadcast.rules';
import type { AdminPrincipal } from '../common/admin-request';
import { markupConfirmSubject } from '../catalog/admin-catalog-markup.step-up';
import { AdminSkuStepUpView } from '../catalog/admin-catalog-sku-step-up';
import { AdminCatalogWriteRepository } from '../catalog/admin-catalog-write.repository';
import { AdminPaymentsReadService } from '../payments/admin-payments-read.service';
import { jumpLimitBindingFlag } from '../settings/admin-fx-flags';
import { AdminFxLimitService } from '../settings/admin-fx-limit.service';
import { AdminFxWriteService } from '../settings/admin-fx-write.service';
import { AdminUserActionsRepository } from '../users/admin-user-actions.repository';
import { adminWriteError } from '../write/admin-write-error';
import { AdminConfirmAdminsView, isAdminsConfirmation } from './admin-confirm-admins.view';
import { AdminOtpIssuer, type AdminOtpSubjectRef } from './admin-otp.issuer';

const cardRef = (card: { readonly bank: string; readonly last4: string }) => ({
  bank: card.bank,
  last4: card.last4,
});

/** What the server read for one confirmation: the code rule's input, the binding's flags, and
 * what the code message shows. */
interface ServerView {
  readonly otp: OtpCheckInput;
  readonly flags: readonly string[];
  readonly subject: AdminOtpSubjectRef;
}

/**
 * `POST /admin/confirmations` (docs/04 «Tasdiq kodi — POST /admin/confirmations», SA-M1): a code
 * only for an action this admin may perform now and that needs one now, decided from the
 * server's own reads (never the client's amounts). The flags are computed with the very functions
 * the action uses, so the two bindings agree. Actions whose routes are not served yet (orders) are
 * `404` like their routes. The admin-management actions (S9a) are read by
 * AdminConfirmAdminsView. Writes no AuditLog row (N8).
 */
@Injectable()
export class AdminConfirmService {
  private readonly skus: AdminSkuStepUpView;

  constructor(
    private readonly issuer: AdminOtpIssuer,
    private readonly wallet: WalletAdminService,
    private readonly credits: ReviewCreditService,
    private readonly pauses: CardPauseService,
    private readonly cards: AdminPaymentsReadService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'ADMIN_CONFIRM_THRESHOLD_TIYIN'>,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly admins: AdminConfirmAdminsView,
    private readonly userActions: AdminUserActionsRepository,
    private readonly catalog: AdminCatalogWriteRepository,
    private readonly broadcasts: AdminBroadcastRepository,
    private readonly fxRates: AdminFxWriteService,
    private readonly fxLimits: AdminFxLimitService,
  ) {
    this.skus = new AdminSkuStepUpView(catalog);
  }

  async create(
    principal: AdminPrincipal,
    body: AdminConfirmationBody,
  ): Promise<AdminConfirmationResponse> {
    const role = principal.admin.role;
    // The role first (C-1 / SA-S6-4): a role that may not perform the action learns nothing about
    // the target's state. The order-context part of adminMayPerform (OPERATOR's amount limit)
    // needs the order read and runs in adminCodeIssueDecision below.
    if (!roleHas(role, 'confirmations.create') || !roleHas(role, body.action)) {
      throw new AppError('NOT_FOUND');
    }
    try {
      const view = await this.serverView(principal, body);
      const decision = adminCodeIssueDecision(role, body.action, { otp: view.otp });
      if (decision === 'NOT_FOUND') throw new AppError('NOT_FOUND');
      if (decision === 'NOT_REQUIRED') {
        throw new AppError('VALIDATION_ERROR', { fields: [ADMIN_OTP_NOT_REQUIRED_ERROR.field] });
      }
      return await this.issuer.issue({
        admin: principal.admin,
        sessionId: principal.sessionId,
        body,
        serverFlags: view.flags,
        subject: view.subject,
        now: this.clock.now(),
      });
    } catch (error) {
      // The services' refusals in the admin vocabulary (SA-S6-5): fields[{ path, code }].
      throw adminWriteError(error);
    }
  }

  private async serverView(
    principal: AdminPrincipal,
    body: AdminConfirmationBody,
  ): Promise<ServerView> {
    if (isAdminsConfirmation(body)) return this.admins.view(body);
    const thresholdTiyin = this.config.ADMIN_CONFIRM_THRESHOLD_TIYIN;
    const adminId = principal.admin.id;
    const now = this.clock.now();
    switch (body.action) {
      case 'users.adjustWallet': {
        // An unknown user gets no code (C-10 a), nor the admin's own account (SA-S6-9).
        await this.wallet.confirmTarget(adminId, body.targetId);
        // The amount IS the request's (signed); the rule needs its sign and size only.
        const amountTiyin = BigInt(body.amountTiyin);
        const recent = await this.wallet.recentFor(body.targetId, amountTiyin);
        const override = body.confirmOverrideSet !== undefined;
        // The open orders as read now (I-5): the action reads them again and compares.
        const open = await this.wallet.openFor(body.targetId, amountTiyin);
        // A set not confirmed or already stale gets no code (owner decision 2026-11-22): the
        // action's own check, so the error is the one the action would give, and the daily code
        // limit is not spent on it. The action checks again under the wallet lock.
        refuseUnconfirmedSets(amountTiyin, {
          recent,
          overrideSet: body.confirmOverrideSet,
          open,
          openSet: body.confirmOpenOrdersSet,
        });
        const budget =
          amountTiyin < 0n ? await this.wallet.codelessFlags(adminId, amountTiyin, now) : [];
        return {
          otp: { amountTiyin, thresholdTiyin, codelessBudgetExceeded: budget.length > 0 },
          flags: [...stepUpFlagList(adjustBindingFlags(recent, override, open)), ...budget],
          subject: { amount: { tiyin: amountTiyin, signed: true }, userId: body.targetId },
        };
      }
      case 'payments.reverse': {
        // The amount the ledger's TOPUP credited: what the reversal takes back (C-10 b).
        const payment = await this.wallet.payment(body.targetId);
        const amountTiyin = payment.amountTiyin;
        const budget = await this.wallet.codelessFlags(adminId, amountTiyin, now);
        return {
          otp: { amountTiyin, thresholdTiyin, codelessBudgetExceeded: budget.length > 0 },
          flags: budget,
          subject: { amount: { tiyin: -amountTiyin, signed: true }, userId: payment.userId },
        };
      }
      case 'payments.reviewCredit': {
        const target =
          body.intentId !== undefined ? { intentId: body.intentId } : { userId: body.userId ?? '' };
        const preview = await this.credits.preview(body.targetId, target);
        await this.wallet.confirmTarget(adminId, preview.userId);
        const given = { override: body.confirmOverride, bankVerified: body.bankVerified };
        return {
          otp: { amountTiyin: preview.amountTiyin, thresholdTiyin },
          flags: stepUpFlagList(creditOtpFlags(preview.user, given)),
          subject: { amount: { tiyin: preview.amountTiyin, signed: true }, userId: preview.userId },
        };
      }
      case 'cards.resume': {
        const card = await this.cards.card(body.targetId);
        const ruleRequiresCode = await this.pauses.liftsSecurityPause(body.targetId);
        return {
          otp: { thresholdTiyin, ruleRequiresCode },
          flags: [],
          subject: { card: cardRef(card) },
        };
      }
      case 'cards.retire': {
        const card = await this.cards.card(body.targetId);
        return { otp: { thresholdTiyin }, flags: [], subject: { card: cardRef(card) } };
      }
      case 'cards.limit': {
        const card = await this.cards.card(body.targetId);
        const monthly = body.monthlyLimitTiyin;
        const ruleRequiresCode = lowersCardLimit(
          {
            receiveLimitTiyin: BigInt(card.receiveLimitTiyin),
            monthlyLimitTiyin:
              card.monthlyLimitTiyin === null ? null : BigInt(card.monthlyLimitTiyin),
          },
          {
            limitTiyin: BigInt(body.receiveLimitTiyin),
            ...(monthly === undefined
              ? {}
              : { monthlyLimitTiyin: monthly === null ? null : BigInt(monthly) }),
          },
        );
        const amount = { tiyin: BigInt(body.receiveLimitTiyin), signed: false };
        return {
          otp: { thresholdTiyin, ruleRequiresCode },
          flags: [],
          subject: { amount, card: cardRef(card) },
        };
      }
      case 'users.unblock':
      case 'users.unfreeze': {
        // K15 A-3: always the code; an unknown user gets none (the action's own 404).
        const flags = await this.userActions.flags(this.userActions.client(), body.targetId);
        if (flags === null) throw new AppError('NOT_FOUND');
        return { otp: { thresholdTiyin }, flags: [], subject: { userId: body.targetId } };
      }
      case 'catalog.skuUpdate': {
        // K15 A-3, D-109: only when a price changes, or the size or supplier SKU of a package that
        // has a fixed price or a supplier SKU (NOT_REQUIRED otherwise, nothing sent).
        const { needsCode, sku } = await this.skus.update(body.targetId, body);
        return {
          otp: { thresholdTiyin, ruleRequiresCode: needsCode },
          flags: [],
          subject: { sku },
        };
      }
      case 'catalog.skuCreate': {
        // K15 A-3 + SA M-2: every new package; the product must exist.
        const sku = await this.skus.create(body.targetId, body);
        return { otp: { thresholdTiyin }, flags: [], subject: { sku } };
      }
      case 'catalog.productMarkup': {
        // Always the code; the packages must still be the ones the admin saw (409 otherwise).
        const product = await markupConfirmSubject(this.catalog, body.targetId, body.packages);
        return { otp: { thresholdTiyin }, flags: [], subject: { product } };
      }
      case 'broadcasts.send': {
        // D-106: always the code. None for a broadcast that cannot be sent as it stands (unknown,
        // no longer a draft, no test after the last edit): the send's own first refusals, so the
        // daily code limit is not spent on it. The send checks again under its locks.
        await this.sendable(body.targetId);
        return { otp: { thresholdTiyin }, flags: [], subject: {} };
      }
      case 'fx.set': {
        // Only when the jump rule flags the rate; a rate the write refuses outright (bounds, too
        // soon) is refused here too, so no code is sent for it.
        const flags = await this.fxRates.bindingFlags(body);
        return {
          otp: { thresholdTiyin, ruleRequiresCode: flags.length > 0 },
          flags,
          subject: { fx: { pair: body.pair, rate: body.rate } },
        };
      }
      case 'fx.jumpLimit': {
        // Only to raise the limit; the code is bound to the limit it raises from.
        const { maxJumpBps } = await this.fxLimits.inForce();
        return {
          otp: { thresholdTiyin, ruleRequiresCode: body.maxJumpBps > maxJumpBps },
          flags: [jumpLimitBindingFlag(maxJumpBps)],
          subject: { fx: { pair: 'TON_USDT', rate: null } },
        };
      }
      default:
        // Not served in this slice: the same 404 as the action's own (absent) route.
        throw new AppError('NOT_FOUND');
    }
  }

  private async sendable(id: string): Promise<void> {
    const row = await this.broadcasts.find(this.broadcasts.client(), id);
    if (row === null) throw new AppError('NOT_FOUND');
    if (broadcastStatusOf(row) !== 'DRAFT')
      throw broadcastError('broadcast', 'BROADCAST_NOT_DRAFT');
    if (row.testSentAt === null) throw broadcastError('broadcast', 'BROADCAST_TEST_REQUIRED');
  }
}
