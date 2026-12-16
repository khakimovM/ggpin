import { Inject, Injectable, Logger } from '@nestjs/common';
import { hasSupplierOrders } from '../adapters/supplier-orders';
import type { FulfillmentAdapter } from '../adapters/fulfillment-adapter';
import { FULFILL_TIMING, type FulfillTiming } from './fulfill-tokens';
import type { WaitStep } from './run-step';

// A supplier that is down is left alone for a while (D-108): no reads, and no NEW order is sent to
// it (a POST into an outage is an order nobody can account for). One pause per adapter, shared by
// the order runner, the fresh attempt and the reconciler's late status; in memory, because a
// restarted worker may simply find out again.
//
// Reads pause it only when SEVERAL orders failed in a row with no answer in between: one order the
// supplier always chokes on says nothing about the others, and has its own back-off instead (in the
// caller). An unclear `send` pauses it at once: its price is money nobody can trace.

/** This many different orders failed to read, one after the other, before the supplier is "down". */
export const SUPPLIER_DOWN_AFTER_ORDERS = 3;
/** A pause that repeats doubles up to this. */
export const SUPPLIER_PAUSE_MAX_MS = 300_000;

/** What a new order for a supplier that is left alone gets instead of an attempt. */
export type PausedOrder =
  | { readonly kind: 'WAIT'; readonly step: WaitStep }
  | { readonly kind: 'HOLD'; readonly reason: 'NO_ADAPTER'; readonly why: string };

/** The wait after the n-th (1, 2, ...) failure in a row. */
export function doublingMs(baseMs: number, failures: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.min(Math.max(0, failures - 1), 20));
}

interface SupplierState {
  readonly failing: Set<string>;
  pauses: number;
  until: number;
}

@Injectable()
export class SupplierPause {
  private readonly logger = new Logger(SupplierPause.name);
  private readonly states = new Map<string, SupplierState>();

  constructor(@Inject(FULFILL_TIMING) private readonly timing: FulfillTiming) {}

  /** How much longer this supplier is left alone; 0: it may be asked. */
  remainingMs(adapter: string): number {
    return Math.max(0, (this.states.get(adapter)?.until ?? 0) - Date.now());
  }

  /**
   * What a NEW order for this adapter must do first, before anything is asked or sent: nothing
   * (null), wait for the end of the pause, or, when the order is already as old as an order may be
   * followed, give up (a hold the reconciler releases). An adapter with an idempotency key, or paid
   * with TON, is never paused: Stars and Premium do not wait for a game supplier.
   */
  beforeNewOrder(adapter: FulfillmentAdapter, orderCreatedAt: Date): PausedOrder | null {
    if (!hasSupplierOrders(adapter)) return null;
    const waitMs = this.remainingMs(adapter.code);
    if (waitMs === 0) return null;
    const tooLong = Date.now() - orderCreatedAt.getTime() >= this.timing.supplierConfirmTimeoutMs;
    return tooLong
      ? { kind: 'HOLD', reason: 'NO_ADAPTER', why: 'the supplier does not answer' }
      : { kind: 'WAIT', step: { waitMs } };
  }

  /** It answered: whatever failed before was not an outage, or it is over. */
  answered(adapter: string): void {
    this.states.delete(adapter);
  }

  /** A read about this order got no answer. */
  readFailed(adapter: string, orderId: string): void {
    const state = this.stateOf(adapter);
    state.failing.add(orderId);
    if (state.failing.size >= SUPPLIER_DOWN_AFTER_ORDERS) this.pause(adapter, state);
  }

  /** A `send` ended without a clear answer. */
  sendUnclear(adapter: string): void {
    this.pause(adapter, this.stateOf(adapter));
  }

  private pause(adapter: string, state: SupplierState): void {
    state.pauses += 1;
    const ms = doublingMs(this.timing.supplierReadPauseMs, state.pauses, SUPPLIER_PAUSE_MAX_MS);
    state.until = Date.now() + ms;
    // Counted anew after the pause, so that orders failing for good cannot renew it alone for ever.
    state.failing.clear();
    this.logger.warn(`supplier ${adapter} does not answer: left alone for ${String(ms)} ms`);
  }

  private stateOf(adapter: string): SupplierState {
    const known = this.states.get(adapter);
    if (known !== undefined) return known;
    const state: SupplierState = { failing: new Set(), pauses: 0, until: 0 };
    this.states.set(adapter, state);
    return state;
  }
}
