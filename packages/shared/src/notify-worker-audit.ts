// Two owner alerts a worker role may queue are about an operator's AuditLog row: `adminAction`
// (refId = the row) and `reviewResolved` (`<orderId>_<auditId>`). The fulfillment role queues them
// only when its audit-effects sweep replays an action the api crashed before telling (effectsOf),
// or when its own reconciler resolves a review (review-resolver.ts). The api renders such a job from
// a worker queue only when the row really is one of those (P11-S6 audit L-2), so a compromised
// worker cannot make the owner read "admin did X" about a row nobody wrote for that purpose.
// Pure: the api reads the row, this decides.
import { refIdSubject, type OwnerAlertKind } from './notify';
import { ORDER_EFFECTS_ACTIONS, hasOrderEffects } from './orders/order-effects-plan';
import { AUDIT_EFFECTS_WINDOW_MS } from './orders/reconcile-config';

/** The `AuditLog.actorType` of an operator: the owner CLI channel or the admin panel. */
export const OPERATOR_ACTOR_TYPES: readonly string[] = Object.freeze(['CLI', 'ADMIN']);

/**
 * How old an operator's row may be when the api renders a worker-queued `adminAction` (P11-S6 CR #3,
 * round 3). The sweep reads rows up to AUDIT_EFFECTS_WINDOW_MS old when it ADDS the job; the api
 * measures when it RUNS it, which may be later (the api was down, the bot off, retries with
 * backoff). Another day of slack keeps those legitimate late jobs; a forged one about an old row is
 * still refused after two days.
 */
export const WORKER_AUDIT_MAX_AGE_MS = AUDIT_EFFECTS_WINDOW_MS + 24 * 60 * 60 * 1000;

/**
 * A row may look this much "from the future": its createdAt is the database clock, the check runs
 * on the api clock. Anything later is refused.
 */
export const WORKER_ROW_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** The owner alerts whose worker-queued copy is checked against its audit row. */
export const WORKER_AUDITED_ALERTS: readonly OwnerAlertKind[] = Object.freeze([
  'adminAction',
  'reviewResolved',
]);

/** The AuditLog columns the check reads. */
export interface WorkerAlertAudit {
  readonly id: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly actorType: string;
  readonly createdAt: Date;
}

/** The AuditLog id a worker-queued alert names (null: it names none, or its refId is malformed). */
export function workerAlertAuditId(alert: OwnerAlertKind, refId: string): string | null {
  if (alert === 'adminAction') return refId;
  if (alert !== 'reviewResolved') return null;
  const orderId = refIdSubject(refId);
  return orderId === null ? null : refId.slice(orderId.length + 1);
}

/**
 * True when a worker-queued `adminAction` / `reviewResolved` may be rendered from `audit` (the row
 * `workerAlertAuditId` names, null when there is none):
 * - adminAction: an operator's row (OPERATOR_ACTOR_TYPES) of an action whose effects the sweep
 *   replays, on its own target type (hasOrderEffects), written at most WORKER_AUDIT_MAX_AGE_MS ago
 *   (and not more than WORKER_ROW_CLOCK_SKEW_MS in the future);
 * - reviewResolved: the ORDER_REVIEW_RESOLVE row of THIS order (the reconciler's SYSTEM rows
 *   included: it resolves reviews itself).
 * Any other alert: false (it is not checked here, see WORKER_AUDITED_ALERTS).
 */
export function workerAlertAuditOk(
  alert: OwnerAlertKind,
  refId: string,
  audit: WorkerAlertAudit | null,
  nowMs: number,
): boolean {
  const auditId = workerAlertAuditId(alert, refId);
  if (audit === null || auditId === null || audit.id !== auditId) return false;
  if (alert === 'adminAction') {
    const ageMs = nowMs - audit.createdAt.getTime();
    return (
      OPERATOR_ACTOR_TYPES.includes(audit.actorType) &&
      hasOrderEffects(audit) &&
      ageMs >= -WORKER_ROW_CLOCK_SKEW_MS &&
      ageMs <= WORKER_AUDIT_MAX_AGE_MS
    );
  }
  return (
    audit.action === ORDER_EFFECTS_ACTIONS.reviewResolve &&
    audit.targetType === 'Order' &&
    audit.targetId === refIdSubject(refId)
  );
}
