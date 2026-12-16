import { Injectable, Logger } from '@nestjs/common';
import { describeErrorForLog, type SupplierStatusProof } from '@repo/shared';
import { hasSupplierOrders, type SupplierConfirmResult } from '../adapters/supplier-orders';
import { AdapterRouter } from './adapter-router';
import { AttemptsRepository } from './attempts.repository';
import { contextOf } from './fulfill-context';
import { isLiveAttempt } from './fulfill-steps';
import { OrderStateRepository } from './order-state.repository';
import { boundedSupplierCall } from './supplier-call';
import { checkedConfirm, supplierStatusProofOf } from './supplier-order-rules';
import { SupplierOrdersRepository } from './supplier-orders.repository';
import { SupplierPause, doublingMs } from './supplier-pause';

// What a supplier says LATER about an order that already went to NEEDS_REVIEW (D-108 (4)): a top-up
// finished after SUPPLIER_CONFIRM_TIMEOUT_MS, or was refused after it. Read only: it asks `confirm`
// about the one stored supplier order id and hands back a proof; the order reconciler resolves with
// it through `resolveNeedsReview`, whose binding and the database guards check it again. An attempt
// without an id has nothing to ask about and stays the operator's.
//
// Bounded, because the reconciler also looks after the TON payouts: one order is asked at most every
// ASK_EVERY_MS and only for ASK_FOR_MS after its attempt, and one tick spends at most TICK_BUDGET_MS
// here. The sweep always starts with the same (oldest) orders, so one whose question fails must not
// cost the others their turn: it alone is asked again later and later (RETRY_MS doubling up to
// RETRY_MAX_MS); the whole supplier is left alone only when it answers nobody (supplier-pause.ts).

export const LATE_STATUS_ASK_EVERY_MS = 5 * 60_000;
export const LATE_STATUS_ASK_FOR_MS = 7 * 24 * 60 * 60_000;
export const LATE_STATUS_RETRY_MS = 15 * 60_000;
export const LATE_STATUS_RETRY_MAX_MS = 6 * 60 * 60_000;
export const LATE_STATUS_TICK_BUDGET_MS = 30_000;

interface Asked {
  readonly nextAt: number;
  /** Questions without an answer in a row. */
  readonly failures: number;
}

@Injectable()
export class SupplierLateStatus {
  private readonly logger = new Logger(SupplierLateStatus.name);
  private readonly asked = new Map<string, Asked>();
  private tickEndsAt = 0;

  constructor(
    private readonly orders: OrderStateRepository,
    private readonly attempts: AttemptsRepository,
    private readonly supplierOrders: SupplierOrdersRepository,
    private readonly router: AdapterRouter,
    private readonly pause: SupplierPause,
  ) {}

  /** Called once at the start of the reconciler's review step. */
  beginTick(): void {
    const now = Date.now();
    this.tickEndsAt = now + LATE_STATUS_TICK_BUDGET_MS;
    for (const [orderId, { nextAt }] of this.asked) {
      // Kept a while after it is due: the count of its failures must outlive one question.
      if (now - nextAt >= LATE_STATUS_RETRY_MAX_MS) this.asked.delete(orderId);
    }
  }

  /** The proof of a FINAL status of this NEEDS_REVIEW order, or null: nothing to act on now. */
  async proofOf(orderId: string): Promise<SupplierStatusProof | null> {
    const now = Date.now();
    const before = this.asked.get(orderId);
    if (now >= this.tickEndsAt || (before !== undefined && now < before.nextAt)) return null;
    const live = (await this.attempts.list(orderId)).filter((a) => isLiveAttempt(a.status));
    const [attempt] = live;
    // Two open attempts: the answer about one says nothing about the other.
    if (attempt === undefined || live.length > 1) return null;
    const { supplierOrderId, externalRef } = attempt;
    if (supplierOrderId === null || externalRef === null) return null;
    const adapter = this.router.adapterOf(attempt.adapter);
    if (adapter === null || !hasSupplierOrders(adapter)) return null;
    if (this.pause.remainingMs(adapter.code) > 0) return null;
    if ((await this.attempts.ageMs(attempt.id)) >= LATE_STATUS_ASK_FOR_MS) return null;
    const order = await this.orders.load(orderId);
    if (order?.status !== 'NEEDS_REVIEW') return null;

    this.asked.set(orderId, { nextAt: now + LATE_STATUS_ASK_EVERY_MS, failures: 0 });
    const observedAt = await this.supplierOrders.databaseNow();
    let answer: SupplierConfirmResult;
    try {
      const said = await boundedSupplierCall(adapter.supplierOrders.readTimeoutMs, (signal) =>
        adapter.confirm(contextOf(order, attempt.attemptNo), externalRef, {
          supplierOrderId,
          signal,
        }),
      );
      answer = checkedConfirm(said, supplierOrderId);
    } catch (error) {
      const failures = (before?.failures ?? 0) + 1;
      const ms = doublingMs(LATE_STATUS_RETRY_MS, failures, LATE_STATUS_RETRY_MAX_MS);
      this.asked.set(orderId, { nextAt: Date.now() + ms, failures });
      this.pause.readFailed(adapter.code, orderId);
      this.logger.warn(`order ${orderId}: late status not read: ${describeErrorForLog(error)}`);
      return null;
    }
    if (answer.status === 'UNKNOWN') {
      this.logger.warn(`order ${orderId}: late status not understood (${answer.detail ?? '-'})`);
      return null;
    }
    this.pause.answered(adapter.code);
    const status =
      answer.status === 'DELIVERED'
        ? 'COMPLETED'
        : answer.status === 'NOT_DELIVERED'
          ? answer.supplierStatus
          : null;
    if (status === null) return null;
    return supplierStatusProofOf(attempt.adapter, supplierOrderId, status, observedAt);
  }
}
