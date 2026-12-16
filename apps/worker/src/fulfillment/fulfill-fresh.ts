import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RefundOutcome } from '@repo/db';
import {
  ATTEMPT_LIMIT_HOLD_WHY,
  attemptLimitReached,
  coreHoldNote,
  describeErrorForLog,
  type OrderStatusReason,
} from '@repo/shared';
import {
  hasProviderRef,
  type AttemptJson,
  type FulfillmentAdapter,
  type PrepareContext,
  type PreparedFulfillment,
} from '../adapters/fulfillment-adapter';
import { parseProviderRef } from '../adapters/provider-ref';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.module';
import { TON_PAYLOAD_HASH_KEY } from '../ton/ton-duplicate-payload';
import { TON_PAY_ADDRESSES, type TonPayAddresses } from '../ton/ton-tokens';
import { AdapterRouter } from './adapter-router';
import { toAttemptJson } from './attempt-json';
import { AttemptsRepository, type AttemptRow } from './attempts.repository';
import { contextOf } from './fulfill-context';
import { FulfillReviewer } from './fulfill-review';
import { FulfillSupplierRunner } from './fulfill-supplier.runner';
import {
  attemptRequestOf,
  isLiveAttempt,
  isTonPaid,
  judgePrepared,
  payloadHashFor,
  prepareFailureHold,
  purchaseAmountOf,
  refusedHold,
  supplierCodeHold,
  supplierCodeRouteHold,
  TON_PAYLOAD_UNREADABLE,
} from './fulfill-steps';
import { FulfillTonRunner, type RunStep } from './fulfill-ton.runner';
import { recipientRefund, type RecipientRefund } from './fulfill-eligibility';
import { RefundEffects } from './fulfill-refund-effects';
import { FULFILL_HOOKS, type FulfillHooks } from './fulfill-tokens';
import { RECHECKED_REF_KEY, recipientFor } from './fulfill-recipient';
import { FulfillmentNotifier } from './fulfillment-notifier';
import { coreHoldNotices, heldAtOrNow, noPurchaseNotice } from './held-policy';
import { OperatorReleaseRepository, clampRelease } from './operator-release.repository';
import { OrderStateRepository, type RunOrder } from './order-state.repository';
import type { DriveStep } from './run-step';
import { supplierOnceProblem } from './supplier-order-rules';
import { SupplierPause, type PausedOrder } from './supplier-pause';

// A new attempt of a PROCESSING order that has no unresolved attempt (plan 6.6 steps 5-9). Up to
// the SENDING commit nothing has left, so every refusal is a HOLD (with the owner's alert) or, for
// a recipient that is gone or changed, FAILED + REFUND. A throw of the router or of `prepare` is
// retried by the queue; on the job's last attempt it holds the order (D-56 (4); S8 round 2: a
// transient adapter failure NO_ADAPTER, released by the reconciler, anything else ADAPTER_ERROR).
// The route offers the order only to adapters of its cost currency (S7 review M1: a TON order
// with Fragment DOWN is HELD, NO_ADAPTER, before any provider is asked), then prefers the adapter
// that issued the recipient handle; another adapter checks the recipient again first
// (fulfill-recipient.ts, S7 CR #2), and only while the confirmation is fresh (STALE -> HELD).
// A supplier without an idempotency key that is down now (supplier-pause.ts) is not sent to: the
// order waits outside the queue, with no attempt made.
// S9f (owner 2026-11-18): when an EARLIER attempt's payout may be out after all (a late chain
// fact), the database refuses both the hold and the refund (LivePayoutError): NEEDS_REVIEW instead.

type Decision =
  | { readonly kind: 'HOLD'; readonly reason: OrderStatusReason; readonly why: string }
  | RecipientRefund
  | PausedOrder
  | {
      readonly kind: 'READY';
      readonly adapter: FulfillmentAdapter;
      readonly prepared: PreparedFulfillment;
      /** The context with the picked adapter's own recipient handle. */
      readonly context: PrepareContext;
      /** The attempt's `request`, with the re-checked handle when there was a re-check. */
      readonly request: AttemptJson;
      /** The TON payload's hash (TON-paid orders), checked for duplicates at the SENDING commit. */
      readonly tonPayloadHash: string | null;
    };

@Injectable()
export class FreshAttempt {
  private readonly logger = new Logger(FreshAttempt.name);

  constructor(
    private readonly orders: OrderStateRepository,
    private readonly attempts: AttemptsRepository,
    private readonly releases: OperatorReleaseRepository,
    private readonly router: AdapterRouter,
    private readonly ton: FulfillTonRunner,
    private readonly supplier: FulfillSupplierRunner,
    private readonly notifier: FulfillmentNotifier,
    private readonly reviewer: FulfillReviewer,
    private readonly refundEffects: RefundEffects,
    private readonly pause: SupplierPause,
    @Inject(FULFILL_HOOKS) private readonly hooks: FulfillHooks,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    @Inject(TON_PAY_ADDRESSES) private readonly payAddresses: TonPayAddresses,
  ) {}

  async run(order: RunOrder, previous: readonly AttemptRow[], final: boolean): Promise<DriveStep> {
    // The shared cap (S9b): attempts a hold failed before signing do not count, only payouts
    // PROVEN not sent do, and only those after the OWNER's latest release (null: all of them).
    if (attemptLimitReached(previous, await this.releasedAfter(order.id, previous))) {
      return this.hold(order.id, 'ADAPTER_ERROR', ATTEMPT_LIMIT_HOLD_WHY);
    }
    // S2 audit L2 / N2: no handle (null, empty, whitespace) -> never paid unchecked.
    if (!hasProviderRef({ fields: order.fields, providerRef: order.providerRef })) {
      return this.refund(order.id, recipientRefund('RECIPIENT_GONE'));
    }
    const context = contextOf(order, (previous.at(-1)?.attemptNo ?? 0) + 1);
    let decision: Decision;
    try {
      decision = await this.decide(order, previous.at(-1)?.adapter ?? null, context);
    } catch (error) {
      if (!final) throw error;
      this.logger.error(`order ${order.id}: prepare failed: ${describeErrorForLog(error)}`);
      const failed = prepareFailureHold(error);
      return this.hold(order.id, failed.reason, failed.why);
    }
    if (decision.kind === 'WAIT') return decision.step;
    if (decision.kind === 'HOLD') return this.hold(order.id, decision.reason, decision.why);
    if (decision.kind === 'REFUND') return this.refund(order.id, decision);
    const { adapter, prepared } = decision;
    // D-108 (2): a supplier without an idempotency key gets one order in the life of ours.
    const once = supplierOnceProblem(order.id, adapter, previous, prepared);
    if (once !== null) return this.hold(order.id, 'ADAPTER_ERROR', once);
    const tonPaid = isTonPaid(order.costCurrency);
    const created = await this.attempts.createSending({
      orderId: order.id,
      attemptNo: context.attemptNo,
      adapter: adapter.code,
      request: toAttemptJson(decision.request),
      externalRef: tonPaid ? null : prepared.externalRef,
      costMinor: prepared.costMinor,
      purchaseTiyin: purchaseAmountOf(order),
      tonPayloadHash: decision.tonPayloadHash,
      supplierDailyMaxMicroUsdt: tonPaid ? null : this.config.SUPPLIER_MAX_DAILY_MICRO_USDT,
    });
    if (created.kind === 'STALE') return this.afterStale(order.id);
    // SA M-2: another order's live attempt or transfer carries this payload: never paid twice.
    if (created.kind === 'DUPLICATE_PAYLOAD')
      return this.hold(order.id, 'ADAPTER_ERROR', 'DUPLICATE_PAYLOAD');
    if (created.kind === 'SUPPLIER_DAILY_LIMIT')
      return this.hold(order.id, 'LIMIT_DAILY', 'SUPPLIER_MAX_DAILY_MICRO_USDT');
    if (created.kind === 'NO_PURCHASE') {
      this.logger.error(`order ${order.id}: no matching PURCHASE debit, nothing is sent`);
      const step = await this.hold(order.id, 'ADAPTER_ERROR', 'no matching PURCHASE debit');
      // A money anomaly, not only a hold (D-64 (6)): its own critical alert, once per order.
      await this.notifier.send([noPurchaseNotice(order.id)]);
      return step;
    }
    await this.hooks.afterSendingCommitted(created.attempt.id);
    if (tonPaid) return this.ton.run(order.id, created.attempt, final);
    return this.supplier.run(decision.context, created.attempt, adapter, prepared);
  }

  /** The OWNER's latest release, if the order has attempts it could cover (fail-closed: null). */
  private async releasedAfter(
    orderId: string,
    previous: readonly AttemptRow[],
  ): Promise<number | null> {
    if (previous.length === 0) return null;
    return clampRelease(await this.releases.lastOwnerRelease(orderId), previous);
  }

  afterRefund(orderId: string, userId: string): Promise<void> {
    return this.refundEffects.afterRefund(orderId, userId);
  }

  private async decide(
    order: RunOrder,
    previousAdapter: string | null,
    context: PrepareContext,
  ): Promise<Decision> {
    const codeHold = supplierCodeHold(order.supplierCode);
    if (codeHold !== null) return codeHold;
    const stored = order.providerRef ?? '';
    const issuer = parseProviderRef(stored)?.adapter ?? null;
    const currency = order.costCurrency;
    const adapter = await this.router.pick(order.productId, previousAdapter, issuer, currency);
    if (adapter === null) {
      return { kind: 'HOLD', reason: 'NO_ADAPTER', why: `no healthy ${order.costCurrency} route` };
    }
    const routeHold = supplierCodeRouteHold(order.supplierCode, adapter.code);
    if (routeHold !== null) return routeHold;
    const paused = this.pause.beforeNewOrder(adapter, order.createdAt);
    if (paused !== null) return paused;
    const recipient = await recipientFor(adapter, context.product, {
      fields: order.fields,
      providerRef: stored,
      confirmedAt: order.createdAt,
    });
    if (recipient.kind === 'STALE') {
      this.logger.warn(`order ${order.id}: adapter ${adapter.code} re-check refused: too old`);
      return {
        kind: 'HOLD',
        reason: 'ADAPTER_ERROR',
        why: 'the recipient confirmation is too old for a name-only re-check',
      };
    }
    if (recipient.kind === 'CHANGED') {
      this.logger.warn(`order ${order.id}: adapter ${adapter.code} re-check: another recipient`);
      return recipientRefund('RECIPIENT_CHANGED');
    }
    if (recipient.kind === 'REFUSED') {
      this.logger.warn(`order ${order.id}: adapter ${adapter.code} re-check: recipient refused`);
      return recipientRefund('RECIPIENT_REFUSED');
    }
    const own = contextOf(order, context.attemptNo, recipient.providerRef);
    const result = await adapter.prepare(own);
    switch (result.status) {
      case 'RECIPIENT_CHANGED':
      case 'RECIPIENT_GONE':
      case 'RECIPIENT_REFUSED':
        return recipientRefund(result.status);
      case 'REFUSED':
        this.logger.warn(`order ${order.id}: adapter ${adapter.code} refused to prepare`);
        return refusedHold(result);
      case 'READY':
        break;
    }
    if (result.prepared.adapter !== adapter.code) {
      return { kind: 'HOLD', reason: 'ADAPTER_ERROR', why: 'prepared by another adapter' };
    }
    const verdict = judgePrepared(order, result.prepared, {
      supplierMaxPerOrderMicroUsdt: this.config.SUPPLIER_MAX_PER_ORDER_MICRO_USDT,
      payAddresses: this.payAddresses,
    });
    if (verdict.kind === 'HOLD') return verdict;
    const tonPayloadHash = payloadHashFor(order.costCurrency, result.prepared.request);
    if (tonPayloadHash === undefined) return TON_PAYLOAD_UNREADABLE;
    const request = attemptRequestOf(result.prepared.request, {
      [RECHECKED_REF_KEY]: recipient.recheckedRef,
      [TON_PAYLOAD_HASH_KEY]: tonPayloadHash,
    });
    if (request === null) {
      return {
        kind: 'HOLD',
        reason: 'ADAPTER_ERROR',
        why: 'the request cannot carry the re-check',
      };
    }
    const prepared = result.prepared;
    return { kind: 'READY', adapter, prepared, context: own, request, tonPayloadHash };
  }

  /**
   * The SENDING insert was refused by a unique key or a guard. Normally another run moved the order
   * or committed its own attempt first (its run owns it). Anything else (the supplier reference of
   * an earlier attempt, keyed by the order id, CLAUDE.md §5.4) would leave the order PROCESSING
   * with no attempt and nobody told: held instead.
   */
  private async afterStale(orderId: string): Promise<RunStep> {
    const status = await this.orders.statusOf(orderId);
    const live = (await this.attempts.list(orderId)).some((a) => isLiveAttempt(a.status));
    if (status !== 'PROCESSING' || live) {
      this.logger.warn(`order ${orderId}: another run moved the order first`);
      return 'DONE';
    }
    this.logger.error(`order ${orderId}: the SENDING row was refused and no run owns the order`);
    return this.hold(orderId, 'ADAPTER_ERROR', 'the attempt row was refused');
  }

  /** A refusal by LivePayoutError (S9f) goes to review instead (FulfillReviewer). */
  private async hold(orderId: string, reason: OrderStatusReason, why: string): Promise<RunStep> {
    let eventId: string | null;
    try {
      eventId = await this.orders.hold(orderId, reason, coreHoldNote(reason, why));
    } catch (error) {
      if (await this.reviewer.reviewIfPayoutLive(orderId, `hold ${reason}`, error)) return 'DONE';
      throw error;
    }
    if (eventId !== null) {
      this.logger.warn(`order ${orderId} held: ${reason} (${why})`);
      const heldAtMs = await heldAtOrNow(() => this.orders.heldAtMs(orderId));
      await this.notifier.send(coreHoldNotices(orderId, reason, heldAtMs));
    }
    return 'DONE';
  }

  private async refund(orderId: string, { reason, note }: RecipientRefund): Promise<RunStep> {
    let outcome: RefundOutcome | null;
    try {
      outcome = await this.orders.failAndRefund(orderId, reason, note);
    } catch (error) {
      if (await this.reviewer.reviewIfPayoutLive(orderId, `refund ${reason}`, error)) return 'DONE';
      throw error;
    }
    if (outcome?.outcome === 'REFUNDED') {
      // A fixed marker when the refund carries a note (SA L2): never the note or recipient data.
      const marker = note === null ? '' : ' (recipient refused)';
      this.logger.warn(`order ${orderId} failed and refunded: ${reason}${marker}`);
      await this.afterRefund(orderId, outcome.userId);
    }
    return 'DONE';
  }
}
