import { RESTORE_QUARANTINE_ACTION, type OrderStatus } from '@repo/shared';
import { assertInTransaction, type Tx } from '../ledger/ledger.js';
import { OrderNotFoundError } from './errors.js';
import { applyTransition } from './order-transition-core.js';
import { lockOrderRow } from './payout-state.js';

/**
 * The statuses a restore can bring back although the order may have been paid out after the
 * restore point: everything not final and not already in review. PAID / QUEUED / HELD / PROCESSING
 * -> NEEDS_REVIEW are exactly the `restore_quarantine` edges of order-state.ts.
 */
export const QUARANTINABLE_STATUSES = ['PAID', 'QUEUED', 'HELD', 'PROCESSING'] as const;
export type QuarantinableStatus = (typeof QUARANTINABLE_STATUSES)[number];

const isQuarantinable = (status: OrderStatus): status is QuarantinableStatus =>
  (QUARANTINABLE_STATUSES as readonly OrderStatus[]).includes(status);

/**
 * The owner who runs the quarantine: only the owner CLI (D-46: no AdminUser row, SSH access is the
 * control; the API service proves the CLI channel before it calls this). `otpVerified` must be the
 * boolean `true`: the owner's bot code was checked before the transaction.
 */
export interface QuarantineOperator {
  readonly type: 'CLI';
  readonly id: string;
  readonly ip: string | null;
  readonly osUser: string | null;
  readonly otpVerified: true;
}

export interface QuarantineOrderInput {
  readonly orderId: string;
  readonly operator: QuarantineOperator;
  /** Why (the restore, its point in time); AuditLog.reason. */
  readonly reason: string;
  /** The `--before` bound of the run, kept in the audit row (null: no bound). */
  readonly before: Date | null;
}

export interface QuarantinedOrder {
  readonly orderId: string;
  readonly from: QuarantinableStatus;
  readonly auditId: string;
  readonly eventId: string;
}

const isNullableText = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

// JS callers are not type-checked: every field the SQL check and the audit trail rely on is checked.
export function assertQuarantineOperator(
  operator: unknown,
): asserts operator is QuarantineOperator {
  const o = (typeof operator === 'object' && operator !== null ? operator : {}) as Record<
    string,
    unknown
  >;
  if (
    o['type'] !== 'CLI' ||
    typeof o['id'] !== 'string' ||
    o['id'].trim() === '' ||
    !isNullableText(o['ip']) ||
    !isNullableText(o['osUser']) ||
    o['otpVerified'] !== true
  ) {
    throw new Error(
      'quarantineOrderAfterRestore: the owner CLI operator with a verified code is required',
    );
  }
}

/**
 * The restore quarantine of ONE order (owner decision 2026-12-04): under the order lock, an order in
 * PAID / QUEUED / HELD / PROCESSING moves to NEEDS_REVIEW with reason RESTORE_QUARANTINE (compare-
 * and-set + OrderEvent through the transition core), and the AuditLog `ORDER_RESTORE_QUARANTINE`
 * (owner CLI, OTP, the status it left) is written in the same transaction. Nothing else changes: no
 * attempt, transfer or ledger row is touched, no money moves; `order:resolve` decides it later.
 *
 * Idempotent: an order in any other status (already quarantined, in review, final) is left alone and
 * `null` is returned, so a second run writes nothing. Must run inside the caller's transaction, which
 * quarantines the whole set at once; lock order order -> (nothing else).
 */
export async function quarantineOrderAfterRestore(
  tx: Tx,
  input: QuarantineOrderInput,
): Promise<QuarantinedOrder | null> {
  assertInTransaction(tx, 'quarantineOrderAfterRestore');
  assertQuarantineOperator(input.operator);
  if (typeof input.reason !== 'string' || input.reason.trim() === '') {
    throw new Error('quarantineOrderAfterRestore: a reason is required');
  }
  const { orderId, operator } = input;
  await lockOrderRow(tx, orderId);
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { status: true, statusReason: true },
  });
  if (order === null) throw new OrderNotFoundError(orderId);
  if (!isQuarantinable(order.status)) return null;
  const from = order.status;

  const audit = await tx.auditLog.create({
    data: {
      actorType: 'CLI',
      // D-46: a CLI row has no actor id, the operator is in `after`.
      actorId: null,
      action: RESTORE_QUARANTINE_ACTION,
      targetType: 'Order',
      targetId: orderId,
      before: { status: from, statusReason: order.statusReason },
      after: {
        status: 'NEEDS_REVIEW',
        statusReason: 'RESTORE_QUARANTINE',
        from,
        before: input.before === null ? null : input.before.toISOString(),
        operator: { type: operator.type, id: operator.id, role: 'OWNER' },
        osUser: operator.osUser,
        otpVerified: operator.otpVerified,
      },
      reason: input.reason,
      ip: operator.ip,
    },
    select: { id: true },
  });
  const { eventId } = await applyTransition(tx, {
    orderId,
    from,
    to: 'NEEDS_REVIEW',
    reason: 'RESTORE_QUARANTINE',
    actor: 'restore_quarantine',
    actorRef: operator.id,
    note: `restore quarantine (audit ${audit.id})`,
  });
  return { orderId, from, auditId: audit.id, eventId };
}
