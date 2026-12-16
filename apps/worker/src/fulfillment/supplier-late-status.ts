import { Injectable, Logger } from '@nestjs/common';
import { describeErrorForLog, type SupplierStatusProof } from '@repo/shared';
import {
  SupplierNotAskedError,
  hasSupplierOrders,
  type SupplierConfirmResult,
} from '../adapters/supplier-orders';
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
// here. The sweep asks in `fairOrder`, least recently asked first (audit Y-6): with more orders than
// one tick can ask, the oldest ones would otherwise be asked every time and the rest never. An order
// whose question fails is asked again later and later (RETRY_MS doubling up to RETRY_MAX_MS); the
// whole supplier is left alone only when it answers nobody (supplier-pause.ts).

export const LATE_STATUS_ASK_EVERY_MS = 5 * 60_000;
export const LATE_STATUS_ASK_FOR_MS = 7 * 24 * 60 * 60_000;
export const LATE_STATUS_RETRY_MS = 15 * 60_000;
export const LATE_STATUS_RETRY_MAX_MS = 6 * 60 * 60_000;
export const LATE_STATUS_TICK_BUDGET_MS = 30_000;

interface Asked {
  readonly at: number;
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

  /** These orders, the one asked longest ago (or never) first; the given order among equals. */
  fairOrder<T extends { readonly id: string }>(page: readonly T[]): readonly T[] {
    const askedAt = ({ id }: T): number => this.asked.get(id)?.at ?? 0;
    return [...page].sort((a, b) => askedAt(a) - askedAt(b));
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
    if (this.pause.readRemainingMs(adapter.code) > 0) return null;
    if ((await this.attempts.ageMs(attempt.id)) >= LATE_STATUS_ASK_FOR_MS) return null;
    const order = await this.orders.load(orderId);
    if (order?.status !== 'NEEDS_REVIEW') return null;

    this.asked.set(orderId, { at: now, nextAt: now + LATE_STATUS_ASK_EVERY_MS, failures: 0 });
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
      // Our own budget was empty: the order is due again at its usual time, the supplier did nothing.
      if (error instanceof SupplierNotAskedError) return null;
      const failures = (before?.failures ?? 0) + 1;
      const ms = doublingMs(LATE_STATUS_RETRY_MS, failures, LATE_STATUS_RETRY_MAX_MS);
      this.asked.set(orderId, { at: now, nextAt: Date.now() + ms, failures });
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
