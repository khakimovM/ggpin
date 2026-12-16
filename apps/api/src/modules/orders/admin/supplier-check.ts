import { z } from 'zod';
import type { OrderAttemptRow } from './order-admin.repository';

/** Of an attempt, what decides whether a supplier may have taken the order. */
export type SupplierCheckedAttempt = Pick<
  OrderAttemptRow,
  'status' | 'supplierOrderId' | 'tonTransfer' | 'response'
>;

const OPEN: readonly string[] = ['SENDING', 'SENT', 'UNKNOWN'];

/** What the worker writes when its purchase request never left (fulfill-supplier-order.runner.ts). */
const NEVER_SENT = z.object({ supplier: z.object({ send: z.literal('TOO_OLD') }) });

const neverSent = ({ supplierOrderId, response }: SupplierCheckedAttempt): boolean =>
  supplierOrderId === null && NEVER_SENT.safeParse(response).success;

/**
 * What the owner must look at before refunding a NEEDS_REVIEW order paid from a supplier's balance
 * (D-108), or null. The system cannot prove such an order was not sent, so a refund by hand may come
 * on top of a top-up the player received. Carries the supplier's order id only, never the player.
 */
export function supplierCheckOf(
  orderStatus: string,
  costCurrency: string,
  attempts: readonly SupplierCheckedAttempt[],
): string | null {
  if (orderStatus !== 'NEEDS_REVIEW' || costCurrency === 'TON') return null;
  const unresolved = attempts.filter((a) => a.tonTransfer === null && OPEN.includes(a.status));
  if (unresolved.length === 0) return null;
  const open = unresolved.filter((a) => !neverSent(a));
  if (open.length === 0) {
    return 'the request never left for the supplier (TOO_OLD): nothing to look up there, a refund is safe';
  }
  const ids = open.flatMap((a) => (a.supplierOrderId === null ? [] : [a.supplierOrderId]));
  return ids.length === open.length
    ? `look up supplier order ${ids.join(', ')} in the supplier's own panel (status, balance) before a refund`
    : "the supplier's order id is not known: search the supplier's own order list by player, pack " +
        'and time, and check its balance, before a refund (docs/06)';
}
