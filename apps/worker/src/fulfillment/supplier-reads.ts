import { Logger } from '@nestjs/common';
import { describeErrorForLog } from '@repo/shared';
import { SupplierNotAskedError, type SupplierOrderAdapter } from '../adapters/supplier-orders';
import type { FulfillTiming } from './fulfill-tokens';
import { boundedSupplierCall } from './supplier-call';
import { SUPPLIER_PAUSE_MAX_MS, type SupplierPause, doublingMs } from './supplier-pause';

interface Backoff {
  readonly failures: number;
  readonly until: number;
}

/**
 * The reads of the supplier order runner (D-108): each one bounded, and none while the supplier is
 * left alone (supplier-pause.ts) or while this very order, whose reads fail, has its own back-off.
 */
export class SupplierReads {
  private readonly logger = new Logger(SupplierReads.name);
  /** Order id -> its failed reads in a row, while it is followed here. */
  private readonly backoffs = new Map<string, Backoff>();

  constructor(
    private readonly pause: SupplierPause,
    private readonly timing: Pick<FulfillTiming, 'supplierReadPauseMs'>,
  ) {}

  /** Null: no answer, or nothing was asked now. `last`: the final question, asked whatever the pause. */
  async read<T>(
    { code, supplierOrders }: SupplierOrderAdapter,
    orderId: string,
    last: boolean,
    call: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | null> {
    if (!last && Math.max(this.pause.readRemainingMs(code), this.backoffMs(orderId)) > 0)
      return null;
    try {
      return await boundedSupplierCall(supplierOrders.readTimeoutMs, call);
    } catch (error) {
      // Nobody was asked: no outage, and no reason to ask about this order ever more rarely.
      if (error instanceof SupplierNotAskedError) return null;
      this.pause.readFailed(code, orderId);
      const failures = (this.backoffs.get(orderId)?.failures ?? 0) + 1;
      const ms = doublingMs(this.timing.supplierReadPauseMs, failures, SUPPLIER_PAUSE_MAX_MS);
      this.backoffs.set(orderId, { failures, until: Date.now() + ms });
      this.logger.warn(`order ${orderId}: supplier read failed: ${describeErrorForLog(error)}`);
      return null;
    }
  }

  answered(code: string, orderId: string): void {
    this.pause.answered(code);
    this.backoffs.delete(orderId);
  }

  backoffMs(orderId: string): number {
    return Math.max(0, (this.backoffs.get(orderId)?.until ?? 0) - Date.now());
  }

  /** The order left this runner. */
  forget(orderId: string): void {
    this.backoffs.delete(orderId);
  }
}
