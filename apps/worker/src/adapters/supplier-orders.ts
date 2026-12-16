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
  /** The longest `prepare` may take: nothing has left, the job simply tries again. */
  readonly prepareTimeoutMs: number;
  /**
   * The longest `send` may take (a supplier may answer only when the top-up is done). The signal
   * aborts then; the core waits a little longer and goes on as if there were no answer.
   */
  readonly sendTimeoutMs: number;
  /** The longest one `confirm` or `lookup` call may take. */
  readonly readTimeoutMs: number;
  /** How often the run that sent the order asks for its status; the core's own period when absent. */
  readonly pollMs?: number;
}

/** An adapter whose orders are followed by the supplier's own id. */
export interface SupplierOrderAdapter extends FulfillmentAdapter {
  readonly supplierOrders: SupplierOrdersCapability;
  confirm(
    context: PrepareContext,
    externalRef: string,
    call: SupplierConfirmCall,
  ): Promise<SupplierConfirmResult>;
  /**
   * False: our prepaid balance there does not cover a purchase of this cost, as far as is known now
   * (no request). An order held for that stays held until it does (held-evidence.ts). Absent: unknown.
   */
  affords?(costMinor: bigint): boolean;
}

/**
 * A read that was not made, because our own request budget for this supplier was empty: no sign that
 * the supplier is down (supplier-pause.ts does not count it), the order simply asks again later.
 */
export class SupplierNotAskedError extends Error {
  constructor() {
    super('the supplier was not asked: no request left in our own budget');
    this.name = 'SupplierNotAskedError';
  }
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

/**
 * One form value as a supplier may compare it: `007` is `7`; case and outer spaces do not matter. The
 * adapters' lookups and the core's rival check must agree on it.
 */
export function comparableFormValue(value: string): string {
  const text = value.trim().toLowerCase();
  return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, '') : text;
}

/** Another order of ours whose id at this supplier we know: what its row in the list must say. */
export interface KnownSupplierOrder {
  readonly supplierOrderId: string;
  readonly supplierSku: string | null;
  /** The confirmed form values (player id, zone). */
  readonly fields: Readonly<Record<string, string | undefined>>;
  /** When its attempt was committed, by the database clock. */
  readonly sentAt: Date;
}

export interface SupplierLookupQuery extends SupplierCall {
  /** The same context `send` got: product, the priced supplier code, the recipient. */
  readonly context: PrepareContext;
  /** When the attempt was committed, by the database clock: our order cannot be older. */
  readonly sentAfter: Date;
  /** The database clock now: our order cannot be newer. */
  readonly sentBefore: Date;
  /**
   * Our newest orders with a known id. When the list shows one of them as another pack, another
   * player or another time, we misread the list: UNAVAILABLE, never "ours is not there".
   */
  readonly known: readonly KnownSupplierOrder[];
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
