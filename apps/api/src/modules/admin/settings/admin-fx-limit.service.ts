import { Inject, Injectable } from '@nestjs/common';
import {
  isTonJumpLimitBps,
  safeTonJumpLimitBps,
  type AdminFxJumpLimitBody,
  type AdminFxJumpLimitResponse,
} from '@repo/shared';
import { checkedReason, validationError } from '../../../common/admin/admin-input';
import { runActorTransaction } from '../../../common/admin/admin-transaction';
import type { AdminActor } from '../../../common/admin/audit-actor';
import { confirmActorInTx } from '../../../common/admin/audit-actor.check';
import { requireStepUp } from '../../../common/admin/step-up';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import type { Db } from '../../../infra/prisma/db';
import { ReviewEffects } from '../../payments/review-effects';
import { afterField, type AdminAuditRow } from '../write/admin-write.repository';
import { jumpLimitBindingFlag } from './admin-fx-flags';
import { AdminFxLimitRepository } from './admin-fx-limit.repository';

export interface JumpLimitInForce {
  readonly maxJumpBps: number;
  /** When the owner set it; null while the default is in force. */
  readonly setAt: Date | null;
}

/**
 * `POST /admin/fx/jump-limit` (docs/04 «Sozlamalar va kurs»), OWNER only: how far the live TON rate
 * may move in 24 h before the worker refuses it. RAISING it weakens a guard, so it always takes the
 * code, bound to the new limit and to the limit it was asked under; lowering it takes the reason
 * only. One transaction under an advisory lock: the new FxJumpLimit row and its AuditLog row; the
 * limit already in force writes nothing. The worker reads the newest row on its next sync.
 */
@Injectable()
export class AdminFxLimitService {
  constructor(
    private readonly repo: AdminFxLimitRepository,
    private readonly effects: ReviewEffects,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The limit in force, by the worker's own rule (no row or an unusable one: the default). */
  async inForce(db: Db = this.repo.client): Promise<JumpLimitInForce> {
    const row = await this.repo.latest(db);
    return row !== null && isTonJumpLimitBps(row.maxJumpBps)
      ? { maxJumpBps: row.maxJumpBps, setAt: row.createdAt }
      : { maxJumpBps: safeTonJumpLimitBps(null), setAt: null };
  }

  async set(actor: AdminActor, body: AdminFxJumpLimitBody): Promise<AdminFxJumpLimitResponse> {
    const reason = checkedReason(body.reason);
    const { maxJumpBps } = body;
    let confirmedFrom: number | null = null;
    if (actor.stepUp !== undefined) {
      confirmedFrom = (await this.inForce()).maxJumpBps;
      await actor.stepUp.verify([jumpLimitBindingFlag(confirmedFrom)]);
    }
    const otpVerified = confirmedFrom !== null;
    const { previousBps, applied } = await runActorTransaction(this.repo, actor, async (tx) => {
      const who = await confirmActorInTx(tx, actor, this.clock.now());
      await this.repo.lock(tx);
      const previous = (await this.inForce(tx)).maxJumpBps;
      // Another change came in after the code was sent: it confirmed a raise from another limit.
      if (confirmedFrom !== null && previous !== confirmedFrom) {
        throw validationError('otp', 'OTP_MISMATCH');
      }
      if (previous === maxJumpBps) return { previousBps: previous, applied: false };
      requireStepUp(actor, {
        confirmAmountTiyin: undefined,
        verified: otpVerified,
        thresholdTiyin: 0n, // no amount in this action: the rule alone decides
        ruleRequiresCode: maxJumpBps > previous,
      });
      await this.repo.insert(tx, maxJumpBps, {
        id: actor.request.auditId,
        actorId: actor.adminId,
        before: { maxJumpBps: previous },
        after: { maxJumpBps, previousBps: previous, ...who, otpVerified },
        reason,
        ip: actor.ip,
      });
      return { previousBps: previous, applied: true };
    });
    const auditId = applied ? actor.request.auditId : null;
    if (auditId !== null) await this.effects.adminAction(auditId);
    return { maxJumpBps, previousBps, auditId, applied };
  }

  /** The first call's answer, from its audit row. */
  replay(row: AdminAuditRow): Promise<AdminFxJumpLimitResponse> {
    const maxJumpBps = afterField(row, 'maxJumpBps');
    const previousBps = afterField(row, 'previousBps');
    if (!isTonJumpLimitBps(maxJumpBps) || !isTonJumpLimitBps(previousBps)) {
      return Promise.reject(new AppError('INTERNAL_ERROR'));
    }
    return Promise.resolve({ maxJumpBps, previousBps, auditId: row.id, applied: false });
  }
}
