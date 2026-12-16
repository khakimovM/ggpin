import { AdapterTransientError, type SendResult } from '../fulfillment-adapter';
import { SupplierNotAskedError, type KnownSupplierOrder } from '../supplier-orders';
import { BuypinError } from './buypin-error';
import type { BuypinKnownOrder } from './buypin-order-parsers';
import { buypinPlayerOf } from './buypin-player';
import { parseBuypinSku } from './buypin-sku';

// How what happened at BuyPin is said in the words of the payout core (buypin.adapter.ts). Pure.

/** Our own request budget was empty: that says nothing about BuyPin (the core counts outages). */
export function notAsked(error: unknown): unknown {
  return error instanceof BuypinError && error.code === 'BUDGET'
    ? new SupplierNotAskedError()
    : error;
}

/** Our other orders as their list would show them; one we cannot read that way is left out. */
export function knownOrders(known: readonly KnownSupplierOrder[]): readonly BuypinKnownOrder[] {
  return known.flatMap(({ supplierOrderId, supplierSku, fields, sentAt }) => {
    const sku = parseBuypinSku(supplierSku);
    const player = buypinPlayerOf(fields);
    return sku === null || player === null
      ? []
      : [{ orderId: supplierOrderId, sku, player, sentAt }];
  });
}

/** A read that failed before anything was bought: the job tries again. Any other error is a bug. */
export function transient(error: unknown): never {
  if (error instanceof BuypinError) throw new AdapterTransientError(`buypin: ${error.code}`);
  throw error;
}

/**
 * BuyPin refused the order. MANUAL on purpose: the core refunds nobody for it (only a documented final
 * status of an order does), the order waits for a person in NEEDS_REVIEW.
 */
export function notSent(detail: string): SendResult {
  return {
    status: 'NOT_SENT',
    detail,
    proof: {
      kind: 'MANUAL',
      evidence: `BuyPin refused the order request (${detail})`,
      reason: 'refused before an order was created',
    },
  };
}
