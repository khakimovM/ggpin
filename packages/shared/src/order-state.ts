// The ONLY source of allowed Order.status transitions (.claude/rules/45-fulfillment.md).
// Table = docs/06-FULFILLMENT.md "Holatlar oqimi" + D-23 (DELIVERED→REFUNDED, HELD→CANCELLED).
import { z } from 'zod';

// There is deliberately no QUOTED state: a Quote is its own model (03-DATA-MODEL) and an Order
// is only created, already PAID, inside the purchase transaction.
export const ORDER_STATUSES = [
  'PAID',
  'QUEUED',
  'PROCESSING',
  'HELD',
  'NEEDS_REVIEW',
  'DELIVERED',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
] as const;

export const orderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

/**
 * `system` = ordinary API/worker code paths (fulfillment processor, releasing HELD orders);
 * `reconciler` = the reconcile job, the only automated actor allowed to resolve NEEDS_REVIEW,
 * and only with proof from the chain/supplier; `admin` = a human operator (audited);
 * `restore_quarantine` = the owner's `order:quarantine-after-restore` CLI after a database restore
 * (owner decision 2026-12-04): its only edges lead into NEEDS_REVIEW, and only the dedicated helper
 * of @repo/db (`quarantineOrderAfterRestore`) acts as it.
 */
export const ORDER_ACTORS = ['system', 'reconciler', 'admin', 'restore_quarantine'] as const;
export type OrderActor = (typeof ORDER_ACTORS)[number];

const SYSTEM: readonly OrderActor[] = ['system'];
const ADMIN: readonly OrderActor[] = ['admin'];
const ANY: readonly OrderActor[] = ['system', 'admin'];
const RESOLVERS: readonly OrderActor[] = ['reconciler', 'admin'];
const QUARANTINE: readonly OrderActor[] = ['restore_quarantine'];
const SYSTEM_OR_QUARANTINE: readonly OrderActor[] = ['system', 'restore_quarantine'];

type TransitionTable = Readonly<
  Record<OrderStatus, Readonly<Partial<Record<OrderStatus, readonly OrderActor[]>>>>
>;

// The table is the sole authority on Order.status. A caller that could push an actor into one of
// these arrays would silently widen who may move money, so every level is frozen: a mutation
// attempt throws in strict mode instead of taking effect.
function freezeTable(table: TransitionTable): TransitionTable {
  for (const edges of Object.values(table)) {
    for (const actors of Object.values(edges)) Object.freeze(actors);
    Object.freeze(edges);
  }
  return Object.freeze(table);
}

// Why each actor list:
// - cancellations and DELIVERED→REFUNDED move or return money by human decision → admin only;
// - NEEDS_REVIEW means we cannot prove whether the TON/supplier payment went out, so it is
//   resolved ONLY by the reconciler (with chain/supplier proof) or an operator. The ordinary
//   processor (system) must not: moving it to FAILED would auto-refund an order that may
//   already have been paid out (docs/06-FULFILLMENT.md, rules/45-fulfillment.md);
// - HELD is released by the worker when price/limits recover, or by an operator;
// - the refund legs (FAILED/CANCELLED→REFUNDED) are written by the refund transaction itself,
//   which runs as system after a failure and as admin after an admin cancellation;
// - after a database restore (PITR / dump) an order that was in fact delivered later may look PAID,
//   QUEUED, HELD or PROCESSING again, its attempts and transfers lost: fulfilling it would pay twice.
//   The owner's restore quarantine moves every such order to NEEDS_REVIEW (owner decision
//   2026-12-04). Only `restore_quarantine` takes the new edges: neither the processor nor an admin
//   panel route may park a healthy order in review (PROCESSING -> NEEDS_REVIEW stays system's too).
export const ORDER_TRANSITIONS: TransitionTable = freezeTable({
  PAID: { QUEUED: SYSTEM, CANCELLED: ADMIN, NEEDS_REVIEW: QUARANTINE },
  QUEUED: { PROCESSING: SYSTEM, CANCELLED: ADMIN, NEEDS_REVIEW: QUARANTINE },
  PROCESSING: {
    DELIVERED: SYSTEM,
    FAILED: SYSTEM,
    HELD: SYSTEM,
    NEEDS_REVIEW: SYSTEM_OR_QUARANTINE,
  },
  HELD: { QUEUED: ANY, FAILED: ANY, CANCELLED: ADMIN, NEEDS_REVIEW: QUARANTINE },
  NEEDS_REVIEW: { DELIVERED: RESOLVERS, FAILED: RESOLVERS },
  DELIVERED: { REFUNDED: ADMIN },
  FAILED: { REFUNDED: ANY },
  CANCELLED: { REFUNDED: ANY },
  REFUNDED: {},
});

export type IllegalTransitionReason = 'NO_SUCH_TRANSITION' | 'ACTOR_NOT_ALLOWED';

export class IllegalOrderTransitionError extends Error {
  constructor(
    readonly from: OrderStatus,
    readonly to: OrderStatus,
    readonly actor: OrderActor,
    readonly reason: IllegalTransitionReason,
  ) {
    super(`Illegal order transition ${from} -> ${to} by ${actor} (${reason})`);
    this.name = 'IllegalOrderTransitionError';
  }
}

// Own properties only: the status names are plain object keys, so an inherited one
// (`Object.prototype.FAILED = ['system']` from a prototype-pollution bug anywhere in the
// process) would otherwise appear as an edge in every row and let money move without a rule.
// `from`/`to` are typed, but they also arrive from DB rows and job payloads at runtime.
function allowedActors(from: OrderStatus, to: OrderStatus): readonly OrderActor[] | undefined {
  if (!Object.hasOwn(ORDER_TRANSITIONS, from)) return undefined;
  const edges = ORDER_TRANSITIONS[from];
  return Object.hasOwn(edges, to) ? edges[to] : undefined;
}

export function canTransition(from: OrderStatus, to: OrderStatus, actor: OrderActor): boolean {
  return allowedActors(from, to)?.includes(actor) ?? false;
}

/** Throws IllegalOrderTransitionError unless `actor` may move an order from → to. */
export function assertTransition(from: OrderStatus, to: OrderStatus, actor: OrderActor): void {
  const actors = allowedActors(from, to);
  if (!actors) throw new IllegalOrderTransitionError(from, to, actor, 'NO_SUCH_TRANSITION');
  if (!actors.includes(actor)) {
    throw new IllegalOrderTransitionError(from, to, actor, 'ACTOR_NOT_ALLOWED');
  }
}

/** Statuses `actor` may move an order to next. */
export function nextStatuses(from: OrderStatus, actor: OrderActor): OrderStatus[] {
  return ORDER_STATUSES.filter((to) => canTransition(from, to, actor));
}

/**
 * No outgoing edge for anyone. Only REFUNDED: DELIVERED and CANCELLED still have a refund edge,
 * so UI polling must not use this to decide when to stop (see CLIENT_STATUS_GROUP).
 */
export function isTerminalStatus(status: OrderStatus): boolean {
  // Own-key check first: a status read from a DB row or job payload is not guaranteed to match
  // the type, and `constructor` / `__proto__` would otherwise resolve through the prototype.
  if (!Object.hasOwn(ORDER_TRANSITIONS, status)) return false;
  return Object.keys(ORDER_TRANSITIONS[status]).length === 0;
}

/** Client-facing grouping from docs/04-API-CONTRACT.md; the label text lives in i18n. */
export const CLIENT_STATUS_GROUPS = [
  'QUEUED',
  'PROCESSING',
  'REVIEW',
  'DELIVERED',
  'REFUNDED',
  'CANCELLED',
] as const;
export type ClientStatusGroup = (typeof CLIENT_STATUS_GROUPS)[number];

export const CLIENT_STATUS_GROUP: Record<OrderStatus, ClientStatusGroup> = {
  PAID: 'QUEUED',
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  HELD: 'REVIEW',
  NEEDS_REVIEW: 'REVIEW',
  DELIVERED: 'DELIVERED',
  FAILED: 'REFUNDED',
  REFUNDED: 'REFUNDED',
  CANCELLED: 'CANCELLED',
};
