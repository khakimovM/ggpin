// The contract every fulfillment adapter (Fragment, a reseller, a game supplier, the simulator)
// implements (docs/06 "Adapter interfeysi"). Phase 5 S1: the interface only, no processor and no
// registration yet.
//
// `fulfill` of docs/06 is split in three so that the SENDING row is committed BEFORE any value
// leaves (rules/45-fulfillment.md, step 5):
//
//   prepare  no value moves. Re-checks the recipient, asks the provider what it will cost and
//            how to pay. Safe to repeat: a throw here is retried by the queue.
//   (the processor now checks the ceiling and the limits, and commits FulfillmentAttempt SENDING
//    with `PreparedFulfillment.request` and `externalRef`)
//   send     value may leave. After the SENDING commit nothing may THROW to mean "unknown": the
//            outcome is a result, and anything that is not provably "not sent" is NEEDS_REVIEW.
//   confirm  waits for / looks up the final state of a payout that was sent.
//
// Money is bigint minor units in `costCurrency` (TON nanotons, USDT micro units). The ceiling the
// processor compares `PreparedFulfillment.costMinor` with is the one STORED on the order
// (`StoredCostCeiling`, @repo/shared): an adapter never computes or reads a tolerance.
import type {
  AdapterHealth,
  CostCurrency,
  NeedsReviewProof,
  RecipientCheckResult,
} from '@repo/shared';
import type {
  SupplierCall,
  SupplierConfirmCall,
  SupplierLookupQuery,
  SupplierLookupResult,
  SupplierNotDelivered,
  SupplierOrdersCapability,
} from './supplier-orders';

/** `ProductRoute.adapter` value: FRAGMENT, RESELLER_STARS, FAZERCARDS... */
export type AdapterCode = string;

/** A JSON-safe value: what `FulfillmentAttempt.request` / `response` can hold. No secrets. */
export type AttemptJson =
  | string
  | number
  | boolean
  | null
  | readonly AttemptJson[]
  | { readonly [key: string]: AttemptJson };

export interface ProductRef {
  readonly id: string;
  readonly slug: string;
  /**
   * For `validateRecipient` of a supplier that sells by code: the codes the check is about, i.e. the
   * product's active packs before the payment (nobody has picked one yet), the order's priced code
   * after it. One product may hold packs of several of the supplier's games. Absent or empty: a
   * supplier that needs a code cannot tell.
   */
  readonly supplierSkus?: readonly string[];
}

/**
 * When a recipient is checked. BEFORE_PAYMENT: the product form, nobody has paid. AFTER_PAYMENT: the
 * re-check of a paid order, whose NOT_FOUND means FAILED + refund, so an adapter may answer it only
 * with certainty there, and must not spend what is reserved for the customers' own checks.
 */
export type RecipientCheckMoment = 'BEFORE_PAYMENT' | 'AFTER_PAYMENT';

export interface SkuRef {
  readonly id: string | null;
  /** Units of the product the SKU (or the custom quantity) stands for. */
  readonly quantity: number;
  /**
   * The supplier's code of the pack. For an order: the code its quote was priced for (the cost
   * row's, D-108), never `Sku.supplierSku` as it is now. Absent for what has no code (Fragment, a
   * product-level price); a supplier that sells by code refuses a missing one.
   */
  readonly supplierSku?: string | null;
}

/**
 * Who gets the product, as stored on the order. `providerRef` is the handle validation returned.
 * It is `null` only for an order whose quote did not carry one (a gap, never a normal case): such
 * an order cannot be re-checked, so `prepare` MUST answer `RECIPIENT_GONE` for it (use
 * `hasProviderRef`) and the order is failed and refunded before any value moves (audit L4). An
 * adapter never pays "unchecked".
 */
export interface FulfillmentRecipient {
  readonly fields: Readonly<Record<string, string>>;
  readonly providerRef: string | null;
}

/**
 * True when the recipient can be re-checked against the provider (see `FulfillmentRecipient`).
 * Like the shared RecipientProviderRefSchema (`/\S/`): a whitespace-only handle (NBSP included,
 * `trim()` and `\s` remove the same characters) is no handle at all.
 */
export function hasProviderRef(
  recipient: FulfillmentRecipient,
): recipient is FulfillmentRecipient & { readonly providerRef: string } {
  return recipient.providerRef !== null && recipient.providerRef.trim().length > 0;
}

export interface PrepareContext {
  readonly orderId: string;
  /**
   * The customer the order belongs to (stage 2, SA M-3): an adapter may count per customer (the
   * Fragment denial streak), never per order. Never sent to a provider, never logged.
   */
  readonly userId: string;
  readonly attemptNo: number;
  readonly product: ProductRef;
  readonly sku: SkuRef;
  readonly recipient: FulfillmentRecipient;
}

/** What `prepare` hands to the processor: enough to commit SENDING, then to `send`. */
export interface PreparedFulfillment {
  readonly adapter: AdapterCode;
  /** What the provider will charge, in `costCurrency`; compared with the order's stored ceiling. */
  readonly costCurrency: CostCurrency;
  readonly costMinor: bigint;
  /**
   * What goes into `FulfillmentAttempt.request` (no secrets): destination, amount, payload hash,
   * provider request id. Persisted before `send` so a crash leaves the proof of what was meant.
   */
  readonly request: AttemptJson;
  /**
   * The reference of the payout when it is known before sending (the signed TON message hash).
   * Persisted with SENDING; the reconciler looks it up on the chain.
   */
  readonly externalRef: string | null;
}

export type PrepareResult =
  | { readonly status: 'READY'; readonly prepared: PreparedFulfillment }
  /**
   * The recipient is no longer the validated one (providerRef differs), does not exist, or has no
   * providerRef to compare (`hasProviderRef` is false): never paid unchecked.
   */
  | { readonly status: 'RECIPIENT_CHANGED' | 'RECIPIENT_GONE' }
  /**
   * The recipient is still the validated one but can no longer receive the product (phase 6: Telegram
   * Premium appeared after the quote, so Fragment refuses the gift). Nothing moved: FAILED + REFUND
   * (fulfill-eligibility.ts), never HELD and never paid.
   */
  | { readonly status: 'RECIPIENT_REFUSED' }
  /**
   * The provider asked for something we refuse (unknown pay address...): HELD (ADAPTER_ERROR),
   * never paid. `code` goes into the hold's note (S8 CR #14); `reason` is for the log only.
   */
  | { readonly status: 'REFUSED'; readonly reason: string; readonly code?: PrepareRefusalCode };

/**
 * Why a provider's prepare was refused, as a fixed code in the hold note (S8 CR #14): a KYC
 * demand, no usable wallet on the provider's side, a payee outside the allowlist, a link amount
 * that differs from the price, a product or a quantity the provider does not sell.
 */
export type PrepareRefusalCode =
  'KYC' | 'WALLET' | 'PAYEE' | 'AMOUNT_MISMATCH' | 'PRODUCT' | 'UNITS';

/**
 * A prepare failure that only says "not now" (S8 round 2, owner 2026-11-30, CR #10 / SA L-4): the
 * provider could not be asked or answered (session, rate limit, 429/5xx, a stale hash, an expired
 * link, the adapter is DOWN). Nothing was sent. The queue retries; on the last try the order is
 * HELD with NO_ADAPTER, which the order reconciler releases once a route is healthy again. Any
 * other throw of prepare holds with ADAPTER_ERROR (an owner looks). The class, never a message, is
 * what the core reads.
 */
export class AdapterTransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdapterTransientError';
  }
}

export type SendResult =
  /**
   * Handed to the provider / the chain. Not yet confirmed. `supplierOrderId`: the id the supplier gave
   * the order (supplier-orders.ts), when its answer names one.
   */
  | {
      readonly status: 'SENT';
      readonly externalRef: string;
      readonly supplierOrderId?: string;
      readonly response?: AttemptJson;
    }
  /**
   * PROVABLY not sent (e.g. refused before signing). The only result that allows FAILED +
   * refund without NEEDS_REVIEW, and only with the proof. The proof says WHAT is proven; WHO
   * vouches for it is decided by whoever passes it to `resolveNeedsReview` (the reconciler or an
   * operator), never by the adapter.
   */
  | { readonly status: 'NOT_SENT'; readonly proof: NeedsReviewProof; readonly detail?: string }
  /**
   * Anything else: a timeout, an unexpected answer. The order goes to NEEDS_REVIEW. `detail` here and
   * everywhere: a fixed code of ours, never the provider's text, an id or a name.
   */
  | { readonly status: 'UNKNOWN'; readonly detail?: string };

export type ConfirmResult =
  /** Paid out for good. `response` is stored on the attempt. */
  | { readonly status: 'DELIVERED'; readonly response?: AttemptJson }
  /** Not final yet: ask again (or time out into NEEDS_REVIEW). */
  | { readonly status: 'PENDING' }
  /** Provably not paid out (the proof decides FAILED + refund). */
  | { readonly status: 'NOT_SENT'; readonly proof: NeedsReviewProof }
  | SupplierNotDelivered
  /** The payout is final but failed on the provider side: conservative, goes to NEEDS_REVIEW. */
  | { readonly status: 'PROVIDER_FAILED'; readonly detail?: string }
  | { readonly status: 'UNKNOWN'; readonly detail?: string };

/** The longest one adapter call may run on its own, whatever the caller's signal allows. */
export const ADAPTER_CALL_TIMEOUT_MS = 10_000;

export interface AdapterBalance {
  readonly currency: CostCurrency;
  readonly amountMinor: bigint;
}

export interface FulfillmentAdapter {
  readonly code: AdapterCode;
  /**
   * Optional, after the order is DELIVERED (Fragment's confirmReq, owner 2026-12-02 Q-3 B): tells the
   * provider the payment went out. Never throws, never changes the order, never sends value.
   */
  afterPaid?(orderId: string, request: unknown): Promise<void>;
  /**
   * What the provider charges in: TON (our hot wallet, Fragment) or USDT (a supplier balance).
   * The router offers an order only to adapters of the order's own cost currency (S7 review M1):
   * an order priced in TON is never handed to a USDT reseller, nor the other way round.
   */
  readonly costCurrency: CostCurrency;

  /**
   * `validate-recipient` (and the fulfillment re-check, S7): who is this input? `UNAVAILABLE`
   * means "could not tell", never "no". The returned providerRef is the adapter's OWN handle; the
   * worker stores it namespaced (provider-ref.ts). Hard time bound (S3b gate I-1): the call
   * settles by itself within ADAPTER_CALL_TIMEOUT_MS (a real adapter bounds every request, see
   * FragmentHttp) and as soon as `signal` aborts (the caller's deadline), with UNAVAILABLE or a
   * rejection, never starting another provider request after the abort. `moment` left out means
   * AFTER_PAYMENT: the careful reading (see RecipientCheckMoment).
   */
  validateRecipient(
    product: ProductRef,
    input: Readonly<Record<string, string>>,
    signal: AbortSignal,
    moment?: RecipientCheckMoment,
  ): Promise<RecipientCheckResult>;

  /** The provider's current price for `quantity` units: what price sync stores as a snapshot. */
  quote(
    product: ProductRef,
    sku: SkuRef,
  ): Promise<{ readonly currency: CostCurrency; readonly costMinor: bigint }>;

  /** `call` bounds it, for an adapter with `supplierOrders` only (`prepareTimeoutMs`). */
  prepare(context: PrepareContext, call?: SupplierCall): Promise<PrepareResult>;

  /** Present: a supplier without an idempotency key, one `send` per order for life (supplier-orders.ts). */
  readonly supplierOrders?: SupplierOrdersCapability;

  /**
   * Called only after SENDING is committed with `prepared.request`. Must not throw for "unknown".
   * `call` is passed to an adapter with `supplierOrders` only.
   */
  send(
    context: PrepareContext,
    prepared: PreparedFulfillment,
    call?: SupplierCall,
  ): Promise<SendResult>;

  /**
   * `externalRef` is the one persisted with the attempt; safe to call any number of times. `call`
   * carries the supplier's own order id, for an adapter with `supplierOrders` only.
   */
  confirm(
    context: PrepareContext,
    externalRef: string,
    call?: SupplierConfirmCall,
  ): Promise<ConfirmResult>;

  /**
   * With `supplierOrders` only: which orders of the supplier's list could be this one, after `send`
   * had no answer. Reads only. Without it such an order goes to NEEDS_REVIEW at once.
   */
  lookup?(query: SupplierLookupQuery): Promise<SupplierLookupResult>;

  getBalance(): Promise<AdapterBalance>;

  /** What the router reads; the worker mirrors it to `adapter:health:<code>` (health-keys.ts). */
  health(): Promise<AdapterHealth>;
}
