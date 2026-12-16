import type { PrepareContext } from '../adapters/fulfillment-adapter';
import type { RunOrder } from './order-state.repository';

/**
 * What an adapter is told about an order. `providerRef`: the handle the adapter compares (default:
 * the stored one). The supplier code is the one the quote was priced for (D-108), never the pack's
 * code now; an order not priced by a code (Fragment, Stars) has none.
 */
export function contextOf(
  order: RunOrder,
  attemptNo: number,
  providerRef: string | null = order.providerRef,
): PrepareContext {
  const priced = order.supplierCode?.priced ?? null;
  return {
    orderId: order.id,
    userId: order.userId,
    attemptNo,
    product: {
      id: order.productId,
      slug: order.productSlug,
      ...(priced === null ? {} : { supplierSkus: [priced] }),
    },
    sku: {
      id: order.skuId,
      quantity: order.quantity,
      ...(order.supplierCode === null ? {} : { supplierSku: order.supplierCode.priced }),
    },
    recipient: { fields: order.fields, providerRef },
  };
}
