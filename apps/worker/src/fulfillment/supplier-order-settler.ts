import { Injectable, Logger } from '@nestjs/common';
import {
  DeliveryNotProvenError,
  LivePayoutError,
  PurchaseEntryMismatchError,
  PurchaseEntryMissingError,
  ReviewProofError,
  StaleOrderStateError,
  type RefundOutcome,
} from '@repo/db';
import type { AttemptJson } from '../adapters/fulfillment-adapter';
import type { SupplierNotDelivered } from '../adapters/supplier-orders';
import { rewardCommitFailedLine, rewardCommitFailure } from '../rewards/reward-commit-failure';
import { isGuardRefusal } from '../ton/ton-db-errors';
import { storedObject, toAttemptJson } from './attempt-json';
import type { AttemptRow } from './attempt-rows';
import { AttemptsRepository } from './attempts.repository';
import { RefundEffects } from './fulfill-refund-effects';
import { FulfillReviewer } from './fulfill-review';
import { FulfillmentNotifier } from './fulfillment-notifier';
import {
  deliveredNotice,
  noPurchaseNotice,
  supplierRefundCapNotice,
  supplierRefundedNotice,
} from './held-policy';
import { supplierStatusProofOf } from './supplier-order-rules';
import { SupplierOrdersRepository } from './supplier-orders.repository';
import { SupplierRefundCapError } from './supplier-refund-cap';

// What a FINAL answer of the supplier about the stored order id does to a PROCESSING order (D-108
// (4)): completed -> attempt CONFIRMED + order DELIVERED; failed / refunded -> attempt FAILED + order
// REFUNDED. Each is one transaction; the notices follow the commit. A refund the database or its
// helper refuses (the proof does not match the rows, another payout may be out, the purchase does
// not add up), or one over the daily cap of refunds on the supplier's word (supplier-refund-cap.ts),
// is never forced: NEEDS_REVIEW. The owner hears of every such refund. A database error is thrown:
// the retried run asks the supplier again, whose answer is final.

export interface SupplierOrderRef {
  readonly id: string;
  readonly attempt: AttemptRow;
  readonly supplierOrderId: string;
}

@Injectable()
export class SupplierOrderSettler {
  private readonly logger = new Logger(SupplierOrderSettler.name);

  constructor(
    private readonly attempts: AttemptsRepository,
    private readonly orders: SupplierOrdersRepository,
    private readonly notifier: FulfillmentNotifier,
    private readonly reviewer: FulfillReviewer,
    private readonly effects: RefundEffects,
  ) {}

  async delivered(orderId: string, attemptId: string, response?: AttemptJson): Promise<'DONE'> {
    const answer = response === undefined ? {} : { confirmResponse: toAttemptJson(response) };
    let delivered: boolean;
    try {
      delivered = await this.attempts.deliver(orderId, attemptId, {
        confirm: 'DELIVERED',
        ...answer,
      });
    } catch (error) {
      // Fulfillment review L-2: a reward rule that stopped the delivery gets its own tagged line.
      const reward = rewardCommitFailure(error);
      if (reward !== null) this.logger.error(rewardCommitFailedLine(`order ${orderId}`, reward));
      throw error;
    }
    if (delivered) {
      this.logger.log(`order ${orderId}: DELIVERED`);
      await this.notifier.send([deliveredNotice(orderId)]);
    }
    return 'DONE';
  }

  async notDelivered(
    { id: orderId, attempt, supplierOrderId }: SupplierOrderRef,
    answer: SupplierNotDelivered,
    observedAt: Date,
  ): Promise<'DONE'> {
    const { supplierStatus, response } = answer;
    const proof = supplierStatusProofOf(
      attempt.adapter,
      supplierOrderId,
      supplierStatus,
      observedAt,
    );
    const kept = {
      ...(await this.responseOf(orderId, attempt.id)),
      confirm: 'NOT_DELIVERED',
      ...(response === undefined ? {} : { confirmResponse: toAttemptJson(response) }),
    };
    let outcome: RefundOutcome;
    try {
      outcome = await this.orders.refund(orderId, proof, kept);
    } catch (error) {
      if (error instanceof StaleOrderStateError) return 'DONE'; // Someone else decided first.
      return this.refused(orderId, attempt.id, error);
    }
    if (outcome.outcome === 'REFUNDED') {
      this.logger.warn(
        `order ${orderId}: the supplier did not deliver (${supplierStatus}), refunded`,
      );
      await this.effects.afterRefund(orderId, outcome.userId);
      await this.notifier.send([supplierRefundedNotice(orderId)]);
    }
    return 'DONE';
  }

  /** The attempt's response as it is now (the id was stored with the first answer). */
  private async responseOf(orderId: string, attemptId: string) {
    const row = (await this.attempts.list(orderId)).find((a) => a.id === attemptId);
    return storedObject(row?.response ?? null);
  }

  private async refused(orderId: string, attemptId: string, error: unknown): Promise<'DONE'> {
    const purchase =
      error instanceof PurchaseEntryMissingError || error instanceof PurchaseEntryMismatchError;
    const capped = error instanceof SupplierRefundCapError;
    const refusal =
      purchase ||
      capped ||
      error instanceof ReviewProofError ||
      error instanceof LivePayoutError ||
      error instanceof DeliveryNotProvenError ||
      isGuardRefusal(error);
    if (!refusal) throw error;
    const why = error instanceof ReviewProofError ? error.problem : nameOf(error);
    this.logger.error(
      `order ${orderId}: the refund of a failed supplier order was refused (${why})`,
    );
    await this.reviewer.review(orderId, attemptId, 'ADAPTER_ERROR', {
      supplier: { confirm: 'NOT_DELIVERED', refund: why },
    });
    if (purchase) await this.notifier.send([noPurchaseNotice(orderId)]);
    if (capped && error.scope === 'SUPPLIER')
      await this.notifier.send([supplierRefundCapNotice(orderId)]);
    return 'DONE';
  }
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
