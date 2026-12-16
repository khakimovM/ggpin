import { Inject, Injectable, Logger } from '@nestjs/common';
import { hasSupplierOrders } from '../adapters/supplier-orders';
import type { FulfillmentAdapter } from '../adapters/fulfillment-adapter';
import { FULFILL_TIMING, type FulfillTiming } from './fulfill-tokens';
import type { WaitStep } from './run-step';

// A supplier that is down is left alone for a while (D-108): an adapter has two pauses, shared by
// the order runner, the fresh attempt and the reconciler; in memory, because a restarted worker may
// simply find out again.
//
// - The READ pause: no reads and no new order. It starts only when SEVERAL orders failed in a row
//   with no answer in between: one order the supplier always chokes on says nothing about the
//   others, and has its own back-off instead (in the caller). Any understood answer ends it.
// - The SEND pause: no new order. An unclear `send` starts it at once: its price is money nobody can
//   trace. Only a clear answer to a `send` ends it (audit Y-3): a supplier may well answer status
//   questions while its purchases keep failing, and every read would let the next order into the
//   same hole. Reads go on during it: they are how the unclear order is found.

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

interface Pause {
  /** How many in a row. */
  readonly count: number;
  readonly until: number;
}

@Injectable()
export class SupplierPause {
  private readonly logger = new Logger(SupplierPause.name);
  private readonly reads = new Map<string, Pause>();
  private readonly sends = new Map<string, Pause>();
  /** The orders whose reads failed since the last answer or pause. */
  private readonly failing = new Map<string, Set<string>>();

  constructor(@Inject(FULFILL_TIMING) private readonly timing: FulfillTiming) {}

  /** How much longer this supplier is asked nothing; 0: it may be asked. */
  readRemainingMs(adapter: string): number {
    return remaining(this.reads.get(adapter));
  }

  /** How much longer this supplier gets no NEW order; 0: it may be sent one. */
  remainingMs(adapter: string): number {
    return Math.max(remaining(this.sends.get(adapter)), this.readRemainingMs(adapter));
  }

  /**
   * What a NEW order for this adapter must do first, before anything is asked or sent: nothing
   * (null), wait for the end of the pause, or, when it has already waited as long as an order may be
   * followed, give up (a hold the reconciler releases once the pause is over). `queuedAt`: when the
   * order was LAST queued, so a released order starts its wait again; asked only during a pause.
   * An adapter with an idempotency key, or paid with TON, is never paused: Stars and Premium do not
   * wait for a game supplier.
   */
  async beforeNewOrder(
    adapter: FulfillmentAdapter,
    queuedAt: () => Promise<Date>,
  ): Promise<PausedOrder | null> {
    if (!hasSupplierOrders(adapter)) return null;
    const waitMs = this.remainingMs(adapter.code);
    if (waitMs === 0) return null;
    const waitedMs = Date.now() - (await queuedAt()).getTime();
    return waitedMs >= this.timing.supplierConfirmTimeoutMs
      ? { kind: 'HOLD', reason: 'NO_ADAPTER', why: 'the supplier does not answer' }
      : { kind: 'WAIT', step: { waitMs } };
  }

  /** It answered a read: whatever reads failed before was not an outage, or it is over. */
  answered(adapter: string): void {
    this.reads.delete(adapter);
    this.failing.delete(adapter);
  }

  /** It answered a `send` clearly, with an order or a refusal: it is back in every way. */
  sendAnswered(adapter: string): void {
    this.sends.delete(adapter);
    this.answered(adapter);
  }

  /** A read about this order got no answer. */
  readFailed(adapter: string, orderId: string): void {
    const failing = this.failing.get(adapter) ?? new Set<string>();
    failing.add(orderId);
    this.failing.set(adapter, failing);
    if (failing.size < SUPPLIER_DOWN_AFTER_ORDERS) return;
    // Counted anew after the pause, so that orders failing for good cannot renew it alone for ever.
    this.failing.delete(adapter);
    this.pause(this.reads, adapter, 'does not answer');
  }

  /** A `send` ended without a clear answer. */
  sendUnclear(adapter: string): void {
    this.pause(this.sends, adapter, 'left a purchase unclear');
  }

  private pause(pauses: Map<string, Pause>, adapter: string, why: string): void {
    const count = (pauses.get(adapter)?.count ?? 0) + 1;
    const ms = doublingMs(this.timing.supplierReadPauseMs, count, SUPPLIER_PAUSE_MAX_MS);
    pauses.set(adapter, { count, until: Date.now() + ms });
    this.logger.warn(`supplier ${adapter} ${why}: left alone for ${String(ms)} ms`);
  }
}

function remaining(pause: Pause | undefined): number {
  return Math.max(0, (pause?.until ?? 0) - Date.now());
}
