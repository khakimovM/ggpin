import type { HeldPayout } from './held-payout';
import type { SweepCursor } from './order-sweeps.repository';

// What HeldSourcesRepository reads about a HELD order (phase 5 S9e): the facts its release policy needs.

export interface HeldOrder {
  readonly id: string;
  readonly userId: string;
  readonly statusReason: string | null;
  readonly productId: string;
  readonly skuId: string | null;
  readonly quantity: number;
  readonly providerRef: string | null;
  readonly costCurrency: string;
  readonly costMinor: bigint;
  readonly maxCostMinor: bigint;
  readonly createdAt: Date;
  /** The latest HELD event's time, and how many HELD events the order has (the hold fence). */
  readonly heldAt: Date;
  readonly heldEvents: number;
  /** PURCHASE of the order: the owner's, and exactly `priceTiyin - discountTiyin` taken. */
  readonly purchaseMatches: boolean;
  /** HELD -> QUEUED moves the reconciler made (`reconcile release: ...` by SYSTEM). */
  readonly releasesUsed: number;
  /** The order's latest attempt (its adapter keeps the route, its cost was the refused one). */
  readonly lastAttempt: { readonly adapter: string; readonly costMinor: bigint | null } | null;
  /** A late chain fact or a transfer that is not EXPIRED keeps the order (S9f, held-payout.ts). */
  readonly payout: HeldPayout;
}

/**
 * What a look at one order found: no longer HELD, HELD without any HELD event (the history guard
 * was bypassed: never acted on, the owner is told), or the facts of its hold.
 */
export type HeldLook =
  | { readonly kind: 'gone' }
  | { readonly kind: 'noHeldEvent' }
  | { readonly kind: 'held'; readonly order: HeldOrder };

/** Where a refund's effects go again: the order and its owner. */
export interface RefundedOrder extends SweepCursor {
  readonly userId: string;
}
