import { Inject, Injectable } from '@nestjs/common';
import type { AdminFxRate, AdminFxSetBody, AdminFxSetResponse } from '@repo/shared';
import { checkedReason, validationError } from '../../../common/admin/admin-input';
import { runActorTransaction } from '../../../common/admin/admin-transaction';
import type { AdminActor } from '../../../common/admin/audit-actor';
import { confirmActorInTx } from '../../../common/admin/audit-actor.check';
import { requireStepUp } from '../../../common/admin/step-up';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import type { FxPlan } from '../../fx-admin/fx-admin.plan';
import { FxAdminRepository, type FxRow } from '../../fx-admin/fx-admin.repository';
import { checkedFx, previewFx, writeFx, type FxWriteDeps } from '../../fx-admin/fx-set.write';
import { ReviewEffects } from '../../payments/review-effects';
import { afterField, type AdminAuditRow } from '../write/admin-write.repository';
import { fxBindingFlags } from './admin-fx-flags';
import { fxRateView } from './admin-fx.view';

type BoundFx = Pick<AdminFxSetBody, 'pair' | 'rate'>;

/**
 * `POST /admin/fx` (docs/04 «Sozlamalar va kurs»), OWNER only: the owner CLI's `fx:set` from the
 * panel, on the same write (fx-set.write.ts): the same bounds, interval, database clock, jump flags
 * and derived TON_UZS. What differs is who confirms: the matrix role re-read in the transaction
 * and, when the plan has flags, the re-typed rate and the acting admin's own code, bound to the
 * pair, the rate and those flags. The owners' adminAction alert follows the commit.
 */
@Injectable()
export class AdminFxWriteService {
  private readonly deps: FxWriteDeps;

  constructor(
    private readonly repo: FxAdminRepository,
    private readonly effects: ReviewEffects,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.deps = { repo, clock };
  }

  /** The plan behind `POST /admin/confirmations`: a rate the write would refuse gets no code. */
  async bindingFlags(body: BoundFx): Promise<string[]> {
    return fxBindingFlags((await previewFx(this.deps, checkedFx(body))).flags);
  }

  async set(actor: AdminActor, body: AdminFxSetBody): Promise<AdminFxSetResponse> {
    const reason = checkedReason(body.reason);
    const fx = checkedFx(body);
    const retyped = body.confirmRate === fx.rate;
    // Typed twice and not the same: refused before a code is used up, whatever the plan says.
    if (!retyped && (body.confirmRate !== undefined || actor.stepUp !== undefined)) {
      throw validationError('confirmRate', 'RATE_MISMATCH');
    }
    let confirmed: string | null = null;
    if (actor.stepUp !== undefined) {
      const flags = await this.bindingFlags(body);
      await actor.stepUp.verify(flags);
      confirmed = flags.join('; ');
    }
    const otpVerified = confirmed !== null;
    const check = (fresh: FxPlan): void => {
      // The history moved after the code was sent: it confirmed other flags.
      if (otpVerified && fxBindingFlags(fresh.flags).join('; ') !== confirmed) {
        throw validationError('otp', 'OTP_MISMATCH');
      }
      const flagged = fresh.flags !== '';
      if (flagged && !retyped) throw validationError('confirmRate', 'RATE_MISMATCH');
      requireStepUp(actor, {
        confirmAmountTiyin: undefined,
        verified: otpVerified,
        thresholdTiyin: 0n, // no amount in this action: the rule alone decides
        ruleRequiresCode: flagged,
      });
    };
    const written = await runActorTransaction(this.repo, actor, async (tx) => {
      const who = await confirmActorInTx(tx, actor, this.clock.now());
      return writeFx(this.deps, tx, fx, check, {
        actor: { id: actor.request.auditId, actorType: 'ADMIN', actorId: actor.adminId },
        reason,
        ip: actor.ip,
        after: { ...who, otpVerified },
      });
    });
    await this.effects.adminAction(written.auditId);
    return answer(written.row, written.derived, written.auditId, true);
  }

  /** The first call's answer, from its audit row and the rows it wrote (both append-only). */
  async replay(row: AdminAuditRow): Promise<AdminFxSetResponse> {
    const fxRate = await this.repo.byId(row.targetId);
    if (fxRate === null) throw new AppError('INTERNAL_ERROR');
    const written = afterField(row, 'derived');
    const derivedId =
      typeof written === 'object' && written !== null && 'id' in written ? written.id : null;
    const derived = typeof derivedId === 'string' ? await this.repo.byId(derivedId) : null;
    return answer(fxRate, derived, row.id, false);
  }
}

function view(row: FxRow): AdminFxRate {
  const shown = fxRateView(row);
  if (shown === null) throw new AppError('INTERNAL_ERROR');
  return shown;
}

function answer(
  row: FxRow,
  derived: FxRow | null,
  auditId: string,
  applied: boolean,
): AdminFxSetResponse {
  return {
    fxRate: view(row),
    derived: derived === null ? null : view(derived),
    auditId,
    applied,
  };
}
