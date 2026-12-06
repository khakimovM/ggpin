import { Inject, Injectable } from '@nestjs/common';
import {
  parseRestoreEvidence,
  restoreEvidenceKey,
  totalAfterDiscount,
  type OrderStatus,
  type RestoreEvidence,
} from '@repo/shared';
import { checkedId, checkedReason, validationError } from '../../../common/admin/admin-input';
import type { OtpAnswer } from '../../../common/admin/owner-otp/owner-otp';
import { OwnerOtpVerifier } from '../../../common/admin/owner-otp/owner-otp.verifier';
import { AppError } from '../../../common/exceptions/app-error';
import { asRefusal, retryOnDeadlock } from './order-admin-errors';
import { OrderQuarantineRepository } from './order-quarantine.repository';
import { OrderRewardEffects } from './order-reward-effects';
import {
  OPERATOR_CHANNEL,
  assertOwnerChannel,
  checkedActor,
  cliQuarantineOperator,
  type OperatorChannel,
} from './operator-channel';

export interface RestoreDeliverRequest {
  readonly orderId: string;
  /** `--ton-tx`: the TON transaction that paid Fragment (hex in any case, or base64 / base64url). */
  readonly tonTx?: string | undefined;
  /** `--fragment-ref`: Fragment's own reference of the request. */
  readonly fragmentRef?: string | undefined;
}

export interface RestoreDeliverCommand extends RestoreDeliverRequest {
  readonly reason: string;
  readonly operator: string;
  readonly ip?: string | null;
  readonly osUser?: string | null;
  readonly confirmAmountTiyin?: bigint;
  readonly otp?: OtpAnswer;
}

export interface RestoreDeliverPreview {
  readonly orderId: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly statusReason: string | null;
  readonly totalTiyin: bigint;
  readonly evidence: RestoreEvidence;
  readonly evidenceKey: string;
  /** This evidence already delivered this order: a re-run, nothing to ask or write. */
  readonly replay: boolean;
  readonly otpTarget: string;
}

export interface RestoreDeliverOutcome {
  readonly applied: boolean;
  readonly orderId: string;
  readonly attemptId: string | null;
  readonly auditId: string | null;
}

/**
 * `order:deliver-after-restore` (owner decision 2026-12-04): an order the restore quarantine parked
 * that was in fact delivered after the restore point is closed as DELIVERED with the owner's
 * evidence (a TON transaction hash or a Fragment reference), in ONE transaction inside
 * `deliverQuarantinedOrder` (@repo/db): the re-created CONFIRMED attempt, the AuditLog
 * ORDER_RESTORE_DELIVER and NEEDS_REVIEW -> DELIVERED, which grants the delivery rewards like any
 * other delivery (phase 10, D-79: the transition core's hook; the restore removed the earlier grant
 * together with the delivery). No ORDER_DELIVERED notice is sent: the customer got the goods before
 * the restore, a second "delivered" message would be noise. After the commit the rewards' own
 * effects run (OrderRewardEffects: the inviter's wallet cache, the buyer's coin cache, the
 * REFERRAL_BONUS notice under its stable id `referral-<orderId>`).
 *
 * The owner only (I-4: the CLI channel), always with the owner's code, bound to the order total, the
 * order and the evidence key. A re-run with the same evidence writes nothing and asks nothing, but
 * runs the reward effects again (CR #5): a crash between the commit and the effects is cured by a
 * re-run, and their stable ids (cache drops, `referral-<orderId>`) make a repeat duplicate nothing.
 */
@Injectable()
export class OrderRestoreDeliverService {
  constructor(
    private readonly repo: OrderQuarantineRepository,
    private readonly otp: OwnerOtpVerifier,
    @Inject(OPERATOR_CHANNEL) private readonly channel: OperatorChannel,
    private readonly rewards: OrderRewardEffects,
  ) {}

  async preview(request: RestoreDeliverRequest): Promise<RestoreDeliverPreview> {
    assertOwnerChannel(this.channel);
    const orderId = checkedId('orderId', request.orderId);
    const evidence = parseRestoreEvidence(request);
    if (evidence === null) throw validationError('evidence', 'INVALID_EVIDENCE');
    const evidenceKey = restoreEvidenceKey(evidence);
    const order = await this.repo.restoreOrder(orderId, evidenceKey);
    if (order === null) throw new AppError('NOT_FOUND');
    return {
      orderId,
      number: order.number,
      status: order.status,
      statusReason: order.statusReason,
      totalTiyin: totalAfterDiscount(order.priceTiyin, order.discountTiyin),
      evidence,
      evidenceKey,
      replay: order.deliveredByEvidence && order.status === 'DELIVERED',
      otpTarget: `order ${orderId} restore-deliver`,
    };
  }

  async deliver(input: RestoreDeliverCommand): Promise<RestoreDeliverOutcome> {
    const actor = checkedActor(input);
    const reason = checkedReason(input.reason);
    const p = await this.preview(input);
    if (p.replay) {
      await this.rewards.afterDelivered(p.orderId);
      return { applied: false, orderId: p.orderId, attemptId: null, auditId: null };
    }
    if (p.status !== 'NEEDS_REVIEW' || p.statusReason !== 'RESTORE_QUARANTINE') {
      throw validationError('order', 'NOT_QUARANTINED');
    }
    if (input.otp === undefined) throw validationError('otp', 'OTP_REQUIRED');
    if (input.confirmAmountTiyin !== p.totalTiyin) throw validationError('confirmAmountTiyin');
    await this.otp.verify(input.otp, {
      action: 'order:deliver-restored',
      amountTiyin: input.confirmAmountTiyin,
      target: p.otpTarget,
      flags: p.evidenceKey,
    });
    const operator = cliQuarantineOperator(this.channel, actor);
    let done: Awaited<ReturnType<OrderQuarantineRepository['deliver']>>;
    try {
      done = await retryOnDeadlock(() =>
        this.repo.transaction((tx) =>
          this.repo.deliver(tx, { orderId: p.orderId, evidence: p.evidence, operator, reason }),
        ),
      );
    } catch (error) {
      throw asRefusal(error);
    }
    // After the commit and never throwing (the delivery stands). Also when a race made this run
    // write nothing (applied: false): the order is DELIVERED by this evidence either way and the
    // effects' ids are stable, so running them again duplicates nothing.
    await this.rewards.afterDelivered(done.orderId);
    return {
      applied: done.applied,
      orderId: done.orderId,
      attemptId: done.attemptId,
      auditId: done.auditId,
    };
  }
}
