import { ORDER_STATUSES, ORDER_TRANSITIONS, type OrderStatus } from '@repo/shared';

// The order states `stats:beta` treats as "not decided yet", derived from the state machine
// (packages/shared/src/order-state.ts) instead of typed into SQL, so a new edge or state changes
// the report with it. Every actor counts: the question is what CAN still happen to the order.

function reachable(from: OrderStatus): Set<OrderStatus> {
  const seen = new Set<OrderStatus>();
  const queue: OrderStatus[] = [from];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const to of Object.keys(ORDER_TRANSITIONS[next]) as OrderStatus[]) {
      if (!seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  }
  return seen;
}

/** Undelivered states from which DELIVERED can still be reached (counted as pending in the SLA). */
export const MAY_STILL_DELIVER: readonly OrderStatus[] = Object.freeze(
  ORDER_STATUSES.filter((s) => s !== 'DELIVERED' && reachable(s).has('DELIVERED')),
);

/** States with an edge into NEEDS_REVIEW: such an order may still enter review. */
export const MAY_ENTER_REVIEW: readonly OrderStatus[] = Object.freeze(
  ORDER_STATUSES.filter((s) => 'NEEDS_REVIEW' in ORDER_TRANSITIONS[s]),
);
