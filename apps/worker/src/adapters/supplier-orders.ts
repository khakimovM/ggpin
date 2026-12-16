import type { SupplierNotDeliveredStatus } from '@repo/shared';
import type { AttemptJson, FulfillmentAdapter, PrepareContext } from './fulfillment-adapter';

// The contract of a supplier WITHOUT an idempotency key and without a place for our own reference
// (D-108, BuyPin). An adapter opts in with `supplierOrders`; every other adapter is called exactly
// as before. What changes for the one that opts in:
// - `send` is called ONCE in the life of an order, whatever it answers and whoever crashes. Nothing
//   after it ever sends again: not a retry, not a resumed run, not a second attempt;
// - the supplier's own order id is the only handle. `send` returns it in `supplierOrderId`; the core
//   stores it once on the attempt and passes it to every `confirm`, whose answer must name the same
//   order again (SupplierConfirmResult);
// - `send` without an answer (timeout, 5xx, a dropped connection, an unknown shape) is UNKNOWN or a
//   throw; the core then asks `lookup` which order in the supplier's list is ours. The core, never
//   the adapter, decides what the candidates mean (fulfill-supplier-order.runner.ts).

export interface SupplierOrdersCapability {
  /**
   * The longest `send` may take (a supplier may answer only when the top-up is done). The signal
   * aborts then; the core waits a little longer and goes on as if there were no answer.
   */
  readonly sendTimeoutMs: number;
  /** The longest one `confirm` or `lookup` call may take. */
  readonly readTimeoutMs: number;
}

/** An adapter whose orders are followed by the supplier's own id. */
export interface SupplierOrderAdapter extends FulfillmentAdapter {
  readonly supplierOrders: SupplierOrdersCapability;
  confirm(
    context: PrepareContext,
    externalRef: string,
    call: SupplierConfirmCall,
  ): Promise<SupplierConfirmResult>;
}

export function hasSupplierOrders(adapter: FulfillmentAdapter): adapter is SupplierOrderAdapter {
  return adapter.supplierOrders !== undefined;
}

/** What one bounded call gets besides the order. */
export interface SupplierCall {
  /** Aborts at the capability's timeout: the adapter hands it to its HTTP request. */
  readonly signal: AbortSignal;
}

/** `confirm` of an order the supplier has named. */
export interface SupplierConfirmCall extends SupplierCall {
  /** `FulfillmentAttempt.supplierOrderId`: the order to ask about, and no other. */
  readonly supplierOrderId: string;
}

/**
 * The most an adapter may widen the lookup window for a clock that differs from ours. The core uses
 * the same span when it looks for another of our own attempts the order could belong to.
 */
export const SUPPLIER_LOOKUP_MAX_SKEW_MS = 600_000;

export interface SupplierLookupQuery extends SupplierCall {
  /** The same context `send` got: product, the priced supplier code, the recipient. */
  readonly context: PrepareContext;
  /** When the attempt was committed, by the database clock: our order cannot be older. */
  readonly sentAfter: Date;
  /** The database clock now: our order cannot be newer. */
  readonly sentBefore: Date;
}

/**
 * EVERY order in the supplier's list that could be ours: the same product, player id and zone,
 * created in the window (widened by at most SUPPLIER_LOOKUP_MAX_SKEW_MS). The adapter
 * never picks one and never drops one it is unsure about. `UNAVAILABLE`: the list could not be read
 * to the end (a timeout, a page missing, an unknown shape): never an empty FOUND. An empty list says
 * "not there now", which is not "it was not sent" (D-108 (3)).
 */
export type SupplierLookupResult =
  | { readonly status: 'FOUND'; readonly supplierOrderIds: readonly string[] }
  | { readonly status: 'UNAVAILABLE' };

/**
 * The supplier's documented FINAL "not delivered, the money is back on our balance" (D-108 (4)): the
 * customer is refunded without a human. Only for a status the supplier documents as final, read
 * about the stored id; anything else is PENDING, UNKNOWN or a throw.
 */
export interface SupplierNotDelivered {
  readonly status: 'NOT_DELIVERED';
  readonly supplierStatus: SupplierNotDeliveredStatus;
  readonly response?: AttemptJson;
}

/**
 * The answer to `confirm` about a supplier order. `supplierOrderId` is the id the supplier's ANSWER
 * carries, never the one the question named: a cache, a proxy or a bug of the supplier that answers
 * about another order must not deliver or refund ours. The core compares the two; a missing or
 * different id is UNKNOWN (checkedConfirm, supplier-order-rules.ts).
 */
export type SupplierConfirmResult =
  | {
      readonly status: 'DELIVERED';
      readonly supplierOrderId: string;
      readonly response?: AttemptJson;
    }
  | { readonly status: 'PENDING'; readonly supplierOrderId: string }
  | (SupplierNotDelivered & { readonly supplierOrderId: string })
  | { readonly status: 'PROVIDER_FAILED'; readonly detail?: string }
  | { readonly status: 'UNKNOWN'; readonly detail?: string };
