import type { AttemptStatus, Prisma } from '@repo/db';

// What the core reads of a FulfillmentAttempt, and what it answers about its writes.

export interface AttemptRow {
  readonly id: string;
  readonly attemptNo: number;
  readonly adapter: string;
  readonly status: AttemptStatus;
  readonly externalRef: string | null;
  /** The order id the supplier gave it (D-108 (3)); written once, null until it is known. */
  readonly supplierOrderId: string | null;
  readonly request: Prisma.JsonValue;
  readonly response: Prisma.JsonValue | null;
  readonly error: string | null;
  readonly createdAt: Date;
}

export const ATTEMPT_SELECT = {
  id: true,
  attemptNo: true,
  adapter: true,
  status: true,
  externalRef: true,
  supplierOrderId: true,
  request: true,
  response: true,
  error: true,
  createdAt: true,
} satisfies Prisma.FulfillmentAttemptSelect;

export interface NewAttempt {
  readonly orderId: string;
  readonly attemptNo: number;
  readonly adapter: string;
  readonly request: Prisma.InputJsonObject;
  readonly externalRef: string | null;
  readonly costMinor: bigint;
  /** What the PURCHASE entry of the order must carry (negative tiyin). */
  readonly purchaseTiyin: bigint;
  /** The TON payload's hash of a TON-paid attempt (ton-duplicate-payload.ts), else null. */
  readonly tonPayloadHash: string | null;
  /**
   * SUPPLIER_MAX_DAILY_MICRO_USDT for an attempt paid from a supplier's USDT balance; null for a
   * TON-paid one, whose daily limit is the TON module's own (at signing).
   */
  readonly supplierDailyMaxMicroUsdt: bigint | null;
  /** A supplier without an idempotency key: the customer's unresolved orders there are counted. */
  readonly countsCustomerReviews: boolean;
}

export type CreateResult =
  | { readonly kind: 'CREATED'; readonly attempt: AttemptRow }
  /** The order left PROCESSING, or another run committed a live attempt first. */
  | { readonly kind: 'STALE' }
  /** No PURCHASE debit of the paid amount (S2 audit M1): nothing may leave for this order. */
  | { readonly kind: 'NO_PURCHASE' }
  /** Another order's live attempt or transfer carries the same TON payload (SA M-2). */
  | { readonly kind: 'DUPLICATE_PAYLOAD' }
  /** The supplier's rolling 24 h limit would be exceeded (D-108 (7)). */
  | { readonly kind: 'SUPPLIER_DAILY_LIMIT' }
  /** The customer has too many unresolved orders at this supplier (supplier-customer-reviews.ts). */
  | { readonly kind: 'CUSTOMER_REVIEWS' };

export type FailHoldResult =
  | { readonly kind: 'HELD'; readonly eventId: string }
  /** The attempt owns a TON transfer after all: it may have been sent, never failed here. */
  | { readonly kind: 'HAS_TRANSFER' }
  | { readonly kind: 'STALE' };
