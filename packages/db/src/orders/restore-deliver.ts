import {
  RESTORE_DELIVER_ACTION,
  RESTORE_EVIDENCE_ADAPTER,
  RestoreEvidenceSchema,
  TON_TX_HINT_ACTION,
  restoreEvidenceKey,
  type RestoreEvidence,
} from '@repo/shared';
import { assertInTransaction, type Tx } from '../ledger/ledger.js';
import { OrderNotFoundError } from './errors.js';
import { applyTransition } from './order-transition-core.js';
import { lockOrderRow } from './payout-state.js';
import { assertQuarantineOperator, type QuarantineOperator } from './restore-quarantine.js';

/** Why the restore delivery refused; nothing was written. */
export type RestoreDeliverProblem =
  /** The order is not NEEDS_REVIEW with reason RESTORE_QUARANTINE (and not this run's replay). */
  | 'NOT_QUARANTINED'
  /** An attempt is in flight or a transfer is unresolved: order:resolve / ton:hint decide it. */
  | 'LIVE_PAYOUT'
  /** The evidence is already the delivery of another order, or a TON hash we know elsewhere. */
  | 'EVIDENCE_USED'
  /** The evidence does not match RestoreEvidenceSchema. */
  | 'INVALID_EVIDENCE';

export class RestoreDeliverError extends Error {
  constructor(
    readonly problem: RestoreDeliverProblem,
    readonly orderId: string,
  ) {
    super(`Order ${orderId} cannot be delivered after the restore: ${problem}`);
    this.name = 'RestoreDeliverError';
  }
}

export interface RestoreDeliverInput {
  readonly orderId: string;
  /** `unknown` on purpose: validated here. */
  readonly evidence: unknown;
  readonly operator: QuarantineOperator;
  readonly reason: string;
}

export interface RestoreDeliverResult {
  /** False: this very evidence already delivered this order (a re-run); nothing was written. */
  readonly applied: boolean;
  readonly orderId: string;
  readonly attemptId: string;
  readonly auditId: string | null;
}

const LIVE_ATTEMPTS = ['SENDING', 'SENT', 'UNKNOWN', 'CONFIRMED'] as const;
const SETTLED_TRANSFERS = ['EXPIRED', 'ONCHAIN_FAILED'] as const;

/**
 * A TON hash that a row of ours already names: our own transfer (its transaction or its external
 * message hash), a Z6 hint, or any hash of a
 * resolve proof (our transaction, a bounce's return, a seqno's consuming transaction).
 */
/**
 * A Fragment reference that a row of ours already names (delta review): the payout reference of an
 * attempt of any adapter, or the `requestRef` of a FRAGMENT_STATUS resolve proof; compared in
 * lowercase, the canonical spelling of the evidence (security audit L-2).
 */
async function fragmentRefKnown(tx: Tx, ref: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ found: boolean }[]>`
    SELECT (
      EXISTS (SELECT 1 FROM "FulfillmentAttempt" a WHERE lower(a."externalRef") = ${ref})
      OR EXISTS (
        SELECT 1 FROM "AuditLog" l
        WHERE l."action" = 'ORDER_REVIEW_RESOLVE'
          AND lower(l."after" -> 'proof' ->> 'requestRef') = ${ref}
      )
    ) AS "found"`;
  return rows[0]?.found === true;
}

async function tonHashKnown(tx: Tx, txHash: string): Promise<boolean> {
  // Our own transaction, or the external message hash of one we signed (security audit L-2).
  const transfer = await tx.tonTransfer.findFirst({
    where: { OR: [{ txHash }, { extMsgHash: txHash }] },
    select: { id: true },
  });
  if (transfer !== null) return true;
  const audit = await tx.auditLog.findFirst({
    where: {
      OR: [
        { action: TON_TX_HINT_ACTION, after: { path: ['txHash'], equals: txHash } },
        { action: 'ORDER_REVIEW_RESOLVE', after: { path: ['proof', 'txHash'], equals: txHash } },
        // Review m4: a bounce's return and the transaction that consumed a seqno are named too.
        {
          action: 'ORDER_REVIEW_RESOLVE',
          after: { path: ['proof', 'returnTxHash'], equals: txHash },
        },
        {
          action: 'ORDER_REVIEW_RESOLVE',
          after: { path: ['proof', 'consumingTxHash'], equals: txHash },
        },
      ],
    },
    select: { id: true },
  });
  return audit !== null;
}

/**
 * The delivery of an order that the restore quarantine parked although it was delivered after the
 * restore point (owner decision 2026-12-04, `order:deliver-after-restore`). Under the order lock:
 * the order is NEEDS_REVIEW with reason RESTORE_QUARANTINE, no attempt is in flight and every
 * transfer it still has is EXPIRED or ONCHAIN_FAILED; the evidence (a TON transaction hash or a
 * Fragment reference) is not already ours elsewhere. Then, in the caller's ONE transaction:
 * a FulfillmentAttempt (adapter RESTORE_EVIDENCE, externalRef = the evidence key, born SENDING,
 * then CONFIRMED) re-creates the payout record the restore lost, the AuditLog
 * ORDER_RESTORE_DELIVER (owner CLI, OTP) is written, and NEEDS_REVIEW -> DELIVERED runs through the
 * transition core (OrderEvent). No TonTransfer is invented: its signed-message columns are not
 * known, and a supplier-style attempt without one is what the delivery rule accepts.
 *
 * The buyer's money does not move here and no "delivered" notice goes to the buyer. The delivery
 * rewards are the transition core's business (D-79): NEEDS_REVIEW -> DELIVERED grants the referral
 * bonus and the cashback EARN once per order (OrderReward is unique per order) in this same
 * transaction; their post-commit effects (the caches, the REFERRAL_BONUS notice) are the caller's.
 * That is right because the restore removed the earlier grant together with the delivery.
 *
 * Idempotent: the same evidence on an order it already delivered returns `applied: false`. The
 * unique (adapter, externalRef) keeps one piece of evidence to one order even under a race.
 */
export async function deliverQuarantinedOrder(
  tx: Tx,
  input: RestoreDeliverInput,
): Promise<RestoreDeliverResult> {
  assertInTransaction(tx, 'deliverQuarantinedOrder');
  assertQuarantineOperator(input.operator);
  if (typeof input.reason !== 'string' || input.reason.trim() === '') {
    throw new Error('deliverQuarantinedOrder: a reason is required');
  }
  const { orderId, operator } = input;
  const parsed = RestoreEvidenceSchema.safeParse(input.evidence);
  if (!parsed.success) throw new RestoreDeliverError('INVALID_EVIDENCE', orderId);
  const evidence: RestoreEvidence = parsed.data;
  const key = restoreEvidenceKey(evidence);

  await lockOrderRow(tx, orderId);
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { status: true, statusReason: true },
  });
  if (order === null) throw new OrderNotFoundError(orderId);
  const existing = await tx.fulfillmentAttempt.findFirst({
    where: { adapter: RESTORE_EVIDENCE_ADAPTER, externalRef: key },
    select: { id: true, orderId: true },
  });
  if (existing !== null) {
    if (existing.orderId === orderId && order.status === 'DELIVERED') {
      return { applied: false, orderId, attemptId: existing.id, auditId: null };
    }
    throw new RestoreDeliverError('EVIDENCE_USED', orderId);
  }
  if (order.status !== 'NEEDS_REVIEW' || order.statusReason !== 'RESTORE_QUARANTINE') {
    throw new RestoreDeliverError('NOT_QUARANTINED', orderId);
  }
  const known =
    evidence.kind === 'TON_TX'
      ? await tonHashKnown(tx, evidence.txHash)
      : await fragmentRefKnown(tx, evidence.ref);
  if (known) throw new RestoreDeliverError('EVIDENCE_USED', orderId);
  const [live, unsettled, last] = await Promise.all([
    tx.fulfillmentAttempt.count({ where: { orderId, status: { in: [...LIVE_ATTEMPTS] } } }),
    tx.tonTransfer.count({
      where: { attempt: { orderId }, status: { notIn: [...SETTLED_TRANSFERS] } },
    }),
    tx.fulfillmentAttempt.aggregate({ where: { orderId }, _max: { attemptNo: true } }),
  ]);
  if (live > 0 || unsettled > 0) throw new RestoreDeliverError('LIVE_PAYOUT', orderId);

  const attempt = await tx.fulfillmentAttempt.create({
    data: {
      orderId,
      attemptNo: (last._max.attemptNo ?? 0) + 1,
      adapter: RESTORE_EVIDENCE_ADAPTER,
      status: 'SENDING',
      externalRef: key,
      request: { restore: true, evidence },
    },
    select: { id: true },
  });
  await tx.fulfillmentAttempt.update({
    where: { id: attempt.id },
    data: { status: 'CONFIRMED' },
  });
  const audit = await tx.auditLog.create({
    data: {
      actorType: 'CLI',
      // D-46: a CLI row has no actor id, the operator is in `after`.
      actorId: null,
      action: RESTORE_DELIVER_ACTION,
      targetType: 'Order',
      targetId: orderId,
      before: { status: 'NEEDS_REVIEW', statusReason: 'RESTORE_QUARANTINE' },
      after: {
        status: 'DELIVERED',
        attemptId: attempt.id,
        evidence: { ...evidence, key },
        operator: { type: operator.type, id: operator.id, role: 'OWNER' },
        osUser: operator.osUser,
        otpVerified: operator.otpVerified,
      },
      reason: input.reason,
      ip: operator.ip,
    },
    select: { id: true },
  });
  await applyTransition(tx, {
    orderId,
    from: 'NEEDS_REVIEW',
    to: 'DELIVERED',
    actor: 'admin',
    actorRef: operator.id,
    note: `restore delivery (audit ${audit.id})`,
  });
  return { applied: true, orderId, attemptId: attempt.id, auditId: audit.id };
}
