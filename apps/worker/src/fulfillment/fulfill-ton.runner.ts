import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  TON_NOT_SENT_ERROR_PREFIX,
  describeErrorForLog,
  type OrderStatusReason,
} from '@repo/shared';
import { Cell } from '@ton/core';
import { FRAGMENT_ADAPTER } from '../pricing-sync/cost-sources/cost-source';
import { fragmentReqIdOf } from '../ton/ton-duplicate-payload';
import type { TonNotSentReason, TonPayRequest, TonPayResult } from '../ton/ton-payout';
import { AttemptsRepository, type AttemptRow, type FailHoldResult } from './attempts.repository';
import { RetryLaterError, tonInstructionOf } from './fulfill-steps';
import { FULFILL_ADAPTERS, TON_PAYER, type AdapterRegistry, type TonPayer } from './fulfill-tokens';
import { FulfillReviewer } from './fulfill-review';
import { FulfillmentNotifier } from './fulfillment-notifier';
import { heldAtOrNow, holdNotices, notSentHoldNote } from './held-policy';
import { OrderStateRepository } from './order-state.repository';

/** What the core does after a step: stop, or make the next attempt (the last one was proven not sent). */
export type RunStep = 'DONE' | 'NEXT_ATTEMPT';

// The TON payout of a SENDING attempt (plan 6.4-6.6) through the TON module (S5). The attempt was
// committed SENDING with `externalRef = null`; the TON module signs, stores the transfer and the
// reference in one commit, broadcasts once, watches the chain, and writes DELIVERED / NEEDS_REVIEW /
// HELD itself with its notices. What is left here is what the core decides from the result:
// - a THROW is an unknown outcome: retried (S5: a retry only follows the attempt's transfer, never
//   signs again); on the job's last attempt the order goes to NEEDS_REVIEW, never HELD or FAILED;
// - EXPIRED (proven never sent, D-60 (2)) -> the next attempt (MAX_SEND_ATTEMPTS caps it);
// - NOT_SENT (nothing signed by this call) -> retried; on the last attempt, when the attempt still
//   has no transfer, it is FAILED and the order HELD (ADAPTER_ERROR), the owner hears; a hold
//   the database refuses for a late chain fact on an earlier payout is NEEDS_REVIEW (CR m1);
// - STOPPED: the order or the attempt moved under us; nothing to do, or retried.

@Injectable()
export class FulfillTonRunner {
  private readonly logger = new Logger(FulfillTonRunner.name);

  constructor(
    @Inject(TON_PAYER) private readonly payer: TonPayer,
    private readonly attempts: AttemptsRepository,
    private readonly notifier: FulfillmentNotifier,
    private readonly reviewer: FulfillReviewer,
    @Inject(FULFILL_ADAPTERS) private readonly adapters: AdapterRegistry,
    private readonly orders: OrderStateRepository,
  ) {}

  async run(orderId: string, attempt: AttemptRow, final: boolean): Promise<RunStep> {
    const request = this.requestOf(orderId, attempt);
    if (request === null) {
      this.logger.error(`order ${orderId}: attempt ${attempt.id} holds no usable TON instruction`);
      return this.review(orderId, attempt.id, 'ADAPTER_ERROR');
    }
    let result: TonPayResult;
    try {
      result = await this.payer.pay(request);
    } catch (error) {
      // Unknown outcome (review m2 of S5): a retry of the same attempt is always safe.
      if (!final) throw error;
      this.logger.error(
        `order ${orderId}: TON payout unknown on the last retry: ${describeErrorForLog(error)}`,
      );
      return this.review(orderId, attempt.id, 'ADAPTER_ERROR');
    }
    this.logger.log(`order ${orderId}: TON payout ${result.status}`);
    return this.after(orderId, attempt, result, final);
  }

  private async after(
    orderId: string,
    attempt: AttemptRow,
    result: TonPayResult,
    final: boolean,
  ): Promise<RunStep> {
    switch (result.status) {
      case 'DELIVERED':
        await this.afterPaid(orderId, attempt);
        return 'DONE';
      case 'HELD':
        return 'DONE';
      case 'EXPIRED':
        return 'NEXT_ATTEMPT';
      case 'REVIEW':
        // The TON module could not record NEEDS_REVIEW (or not read the rows): ask again.
        if (result.orderStatus === null || result.orderStatus === 'PROCESSING') {
          return this.retryOr(final, 'the review was not recorded', () =>
            this.review(orderId, attempt.id, 'ADAPTER_ERROR'),
          );
        }
        return 'DONE';
      case 'NOT_SENT':
        if (result.reason === 'LINK_EXPIRED') return this.linkExpired(orderId, attempt, final);
        return this.retryOr(final, `TON ${result.reason}`, () =>
          this.holdNotSent(orderId, attempt, result.reason, 'ADAPTER_ERROR'),
        );
      case 'STOPPED':
        if (result.reason === 'ORDER_NOT_PROCESSING') return 'DONE';
        // Another call of this attempt is signing or signed: it may have gone out.
        return this.retryOr(final, `TON ${result.reason}`, () =>
          this.review(orderId, attempt.id, 'ADAPTER_ERROR'),
        );
    }
  }

  /**
   * Q-3 B (owner 2026-12-02): the provider's own "we paid" call (Fragment confirmReq) after the
   * order is DELIVERED. Best effort: the order is final, nothing here may throw into the job.
   */
  private async afterPaid(orderId: string, attempt: AttemptRow): Promise<void> {
    const adapter = this.adapters.get(attempt.adapter);
    if (adapter?.afterPaid === undefined) return;
    try {
      await adapter.afterPaid(orderId, attempt.request);
    } catch (error) {
      this.logger.error(
        `order ${orderId}: after-payment call failed: ${describeErrorForLog(error)}`,
      );
    }
  }

  private async retryOr(
    final: boolean,
    why: string,
    onFinal: () => Promise<RunStep>,
  ): Promise<RunStep> {
    if (!final) throw new RetryLaterError(why);
    return onFinal();
  }

  /**
   * S8 round 2 (CR #1 / SA H-1): the payee's link would expire before the message could land, so
   * nothing was signed and this attempt can never pay. It is FAILED (`TON_NOT_SENT_LINK_EXPIRED`,
   * not counted by MAX_SEND_ATTEMPTS: nothing was sent) and the job retries, so the next run
   * prepares a new link; on the last try the order is HELD NO_ADAPTER (transient, released by the
   * reconciler). An attempt that owns a transfer after all is NEEDS_REVIEW, never failed.
   */
  private async linkExpired(orderId: string, attempt: AttemptRow, final: boolean) {
    if (final) return this.holdNotSent(orderId, attempt, 'LINK_EXPIRED', 'NO_ADAPTER');
    const error = `${TON_NOT_SENT_ERROR_PREFIX}LINK_EXPIRED`;
    if (await this.attempts.failProven(orderId, attempt.id, error, {})) {
      throw new RetryLaterError('TON LINK_EXPIRED');
    }
    if ((await this.attempts.transferIdOf(attempt.id)) !== null) {
      return this.review(orderId, attempt.id, 'ADAPTER_ERROR');
    }
    return 'DONE';
  }

  private async holdNotSent(
    orderId: string,
    attempt: AttemptRow,
    reason: TonNotSentReason,
    holdReason: Extract<OrderStatusReason, 'ADAPTER_ERROR' | 'NO_ADAPTER'>,
  ): Promise<RunStep> {
    let result: FailHoldResult;
    try {
      result = await this.attempts.failAndHold(
        orderId,
        attempt.id,
        `${TON_NOT_SENT_ERROR_PREFIX}${reason}`,
        holdReason,
        notSentHoldNote(reason),
      );
    } catch (error) {
      // CR m1: a late fact appeared on an earlier payout meanwhile; the HELD was refused
      // (LivePayoutError): NEEDS_REVIEW with this attempt, never a retry or a silent stop.
      if (await this.reviewer.reviewIfPayoutLive(orderId, 'hold', error, attempt.id)) {
        return 'DONE';
      }
      throw error;
    }
    if (result.kind === 'HAS_TRANSFER') return this.review(orderId, attempt.id, 'ADAPTER_ERROR');
    if (result.kind === 'HELD') {
      this.logger.warn(`order ${orderId} held (${holdReason}): nothing signed (${reason})`);
      const heldAtMs = await heldAtOrNow(() => this.orders.heldAtMs(orderId));
      await this.notifier.send(holdNotices(orderId, holdReason, heldAtMs));
    }
    return 'DONE';
  }

  private async review(
    orderId: string,
    attemptId: string,
    reason: OrderStatusReason,
  ): Promise<RunStep> {
    await this.reviewer.review(orderId, attemptId, reason);
    return 'DONE';
  }

  private requestOf(orderId: string, attempt: AttemptRow): TonPayRequest | null {
    const instruction = tonInstructionOf(attempt.request);
    if (instruction === null) return null;
    // A Fragment link expires: without its deadline nothing could refuse a late sign (S8 round 2).
    const link = instruction.linkValidUntilSec;
    if (attempt.adapter === FRAGMENT_ADAPTER && link === undefined) return null;
    // Stage 2 fix (CR #3 / SA L-1): a Fragment payout carries its request id, and its payload comment
    // is checked again under the signing locks (product, count, Ref: assertFragmentPayload); one
    // without a request id is never signed: review (fail-closed).
    if (attempt.adapter === FRAGMENT_ADAPTER && fragmentReqIdOf(attempt.request) === null) {
      return null;
    }
    let payload: Cell;
    try {
      payload = Cell.fromBase64(instruction.payloadBoc);
    } catch {
      return null;
    }
    return {
      orderId,
      attemptId: attempt.id,
      toAddress: instruction.toAddress,
      amountNano: BigInt(instruction.amountNano),
      payload,
      ...(link === undefined ? {} : { linkValidUntilSec: link }),
    };
  }
}
