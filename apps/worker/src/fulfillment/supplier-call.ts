import {
  AdapterTransientError,
  type FulfillmentAdapter,
  type PrepareContext,
  type PrepareResult,
} from '../adapters/fulfillment-adapter';
import { hasSupplierOrders } from '../adapters/supplier-orders';

// One call to a supplier, bounded twice (D-108): the adapter's own timeout aborts the signal, and a
// little later the core stops waiting even for an adapter that ignores it. Game orders run one at a time
// (fulfill-lanes.ts), so a call that never ends would stop every other one.

/** The longest a supplier call may be allowed to take, whatever the adapter asks for. */
export const SUPPLIER_CALL_MAX_MS = 60_000;
/** How long after the abort an adapter may still hand over its result. */
export const SUPPLIER_CALL_GRACE_MS = 2_000;

export class SupplierCallTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`the supplier call did not end within ${String(timeoutMs)} ms`);
    this.name = 'SupplierCallTimeoutError';
  }
}

/**
 * `prepare` of a new attempt. Bounded for a supplier of orders (audit Y-7): nothing has left yet, so
 * one that never answers is an outage the job tries again after, and never a lane that stands still.
 * Every other adapter is called as it always was.
 */
export async function prepareBounded(
  adapter: FulfillmentAdapter,
  context: PrepareContext,
): Promise<PrepareResult> {
  if (!hasSupplierOrders(adapter)) return adapter.prepare(context);
  try {
    return await boundedSupplierCall(adapter.supplierOrders.prepareTimeoutMs, (signal) =>
      adapter.prepare(context, { signal }),
    );
  } catch (error) {
    if (!(error instanceof SupplierCallTimeoutError)) throw error;
    throw new AdapterTransientError('the supplier did not answer before the payment');
  }
}

/** Rejects with the call's own error or SupplierCallTimeoutError; a late result is dropped. */
export async function boundedSupplierCall<T>(
  timeoutMs: number,
  call: (signal: AbortSignal) => Promise<T>,
  graceMs: number = SUPPLIER_CALL_GRACE_MS,
): Promise<T> {
  const limit = Math.max(1, Math.min(timeoutMs, SUPPLIER_CALL_MAX_MS));
  const controller = new AbortController();
  const abort = setTimeout(() => controller.abort(), limit);
  let giveUp: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    giveUp = setTimeout(() => reject(new SupplierCallTimeoutError(limit)), limit + graceMs);
  });
  try {
    return await Promise.race([call(controller.signal), tooLate]);
  } finally {
    clearTimeout(abort);
    clearTimeout(giveUp);
  }
}
