import {
  recordedBounceOf,
  transitionOrder,
  type AttemptStatus,
  type OrderStatus,
  type Prisma,
  type Tx,
} from '@repo/db';
import type { TonTxRef } from './ton-gateway';
import { withTonFacts } from './ton-row-locks';
import { earlierLivePayout } from './ton-sign-guards';
import type { OurTxFacts, ReturnTxFacts } from './ton-tx-facts';
import {
  NOTHING,
  WRITTEN,
  addFactOnce,
  addFacts,
  databaseNow,
  tonOf,
  txFacts,
  type LateRows,
  type LateWrite,
} from './ton-late-rows';

// A late bounce (phase 5 S9f): the destination of a CONFIRMED transfer sent the value back after
// the transfer was decided. BOUNCED (S5's shape: the `bounce` facts the owner's TON_BOUNCED proof
// needs, the attempt UNKNOWN, PROCESSING -> NEEDS_REVIEW) only while that is the order's one live
// payout (`lateBounceMode`, review F1, audit L-2); otherwise, and for a returned amount outside
// what TON_BOUNCED accepts (F4), the transfer stays CONFIRMED and the facts go to `lateBounce`
// (written once). Runs on rows TonLateRepository has locked (order -> attempt -> transfer).

export type ReturnOutOfRange = 'RETURN_ABOVE_SENT' | 'RETURN_BELOW_FLOOR';

export interface LateBounce {
  readonly kind: 'LATE_BOUNCE';
  readonly tx: OurTxFacts;
  readonly returnTx: ReturnTxFacts;
  /** The returned amount is outside what TON_BOUNCED accepts: facts only. */
  readonly outOfRange: ReturnOutOfRange | null;
}

const OPEN_ATTEMPT: readonly AttemptStatus[] = ['SENDING', 'SENT', 'UNKNOWN'];

/**
 * BOUNCED needs: the order PROCESSING / NEEDS_REVIEW (the database guard refuses BOUNCED
 * otherwise), the transfer's own attempt open (an EXPIRED-then-found transfer's attempt is FAILED:
 * a dead attempt never takes the order back), every other transfer of the order provably not sent,
 * and a returned amount TON_BOUNCED accepts. Anything else: facts only.
 */
export function lateBounceMode(input: {
  readonly orderStatus: OrderStatus | null;
  readonly attemptStatus: AttemptStatus | null;
  readonly othersQuiet: boolean;
  readonly outOfRange: boolean;
}): 'BOUNCED' | 'FACTS' {
  const reviewable = input.orderStatus === 'PROCESSING' || input.orderStatus === 'NEEDS_REVIEW';
  const open = input.attemptStatus !== null && OPEN_ATTEMPT.includes(input.attemptStatus);
  return reviewable && open && input.othersQuiet && !input.outOfRange ? 'BOUNCED' : 'FACTS';
}

/** The facts the owner's TON_BOUNCED proof reads (S5's `bounce` shape, money as strings). */
function bounceFacts(outcome: LateBounce) {
  return {
    ...txFacts(outcome.tx),
    returnTxHash: outcome.returnTx.hash,
    returnLt: outcome.returnTx.lt.toString(),
    returnedNanoTon: outcome.returnTx.returnedNano.toString(),
    destinationTxHash: outcome.returnTx.destTxHash,
    destinationTxLt: outcome.returnTx.destTxLt.toString(),
  };
}

export async function bounceLate(tx: Tx, rows: LateRows, outcome: LateBounce): Promise<LateWrite> {
  const t = rows.transfer;
  // Only the transaction recorded on the transfer (its chain data is written once).
  if (t.status !== 'CONFIRMED' || t.txHash !== outcome.tx.hash || t.txLt !== outcome.tx.lt) {
    return NOTHING;
  }
  const order = rows.order?.status ?? null;
  const othersQuiet =
    rows.orderId === null ||
    rows.attemptId === null ||
    (await earlierLivePayout(tx, rows.orderId, rows.attemptId)) === null;
  const mode = lateBounceMode({
    orderStatus: order,
    attemptStatus: rows.attempt?.status ?? null,
    othersQuiet,
    outOfRange: outcome.outOfRange !== null,
  });
  if (mode === 'FACTS') {
    const detail = outcome.outOfRange === null ? {} : { detail: outcome.outOfRange };
    return addFactOnce(tx, rows, 'lateBounce', {
      ...bounceFacts(outcome),
      ...detail,
      orderStatus: order ?? 'NONE',
    });
  }
  // R4-1: the order row is locked (by the repository) before the BOUNCED update.
  await tx.tonTransfer.update({ where: { id: rows.transferId }, data: { status: 'BOUNCED' } });
  const attempt = rows.attempt;
  if (attempt !== null && rows.attemptId !== null) {
    const open = attempt.status === 'SENDING' || attempt.status === 'SENT';
    await tx.fulfillmentAttempt.update({
      where: { id: rows.attemptId },
      data: {
        ...(open ? { status: 'UNKNOWN' as const } : {}),
        response: withTonFacts(attempt.response, { bounce: bounceFacts(outcome) }),
      },
    });
  }
  if (order !== 'PROCESSING' || rows.orderId === null) return WRITTEN;
  await transitionOrder(tx, {
    orderId: rows.orderId,
    from: 'PROCESSING',
    to: 'NEEDS_REVIEW',
    actor: 'system',
    reason: 'ADAPTER_ERROR',
    note: `ton transfer ${rows.transferId} bounced late`,
  });
  return { written: true, reviewed: true };
}

/** S12 (Q-13): every source, at least one witness, listed the recorded return transaction. */
export interface BounceWitnessed {
  readonly kind: 'BOUNCE_WITNESSED';
  readonly returnTx: TonTxRef;
  /** The payee's bounce transaction the chain was bound through; null for an older fact. */
  readonly destinationTx: TonTxRef | null;
  readonly returnedNano: bigint;
  readonly witnesses: number;
}

/**
 * Adds `verifiedBy` to the BOUNCED transfer's `ton.bounce` fact (the owner's TON_BOUNCED proof is
 * bound to a witnessed fact only). Only the very bounce that was read (our transaction, the return
 * transaction and the amount as recorded), only once, nothing else changes: no status, no money.
 */
export async function witnessBounce(
  tx: Tx,
  rows: LateRows,
  outcome: BounceWitnessed,
): Promise<LateWrite> {
  const t = rows.transfer;
  const attempt = rows.attempt;
  if (t.status !== 'BOUNCED' || t.txHash === null || t.txLt === null || attempt === null) {
    return NOTHING;
  }
  const bounce = recordedBounceOf(attempt.response);
  const raw = tonOf(attempt.response)['bounce'];
  if (bounce === null || bounce.verifiedBy !== null || typeof raw !== 'object' || raw === null) {
    return NOTHING;
  }
  const returnLt = outcome.returnTx.lt.toString();
  if (
    Array.isArray(raw) ||
    bounce.txHash !== t.txHash ||
    bounce.txLt !== t.txLt.toString() ||
    bounce.returnTxHash !== outcome.returnTx.hash ||
    bounce.returnLt !== returnLt ||
    bounce.returnedNanoTon !== outcome.returnedNano.toString() ||
    bounce.destinationTxLt !== (outcome.destinationTx?.lt.toString() ?? null) ||
    (outcome.destinationTx !== null && bounce.destinationTxHash !== outcome.destinationTx.hash)
  ) {
    return NOTHING;
  }
  const verifiedBy: Prisma.InputJsonObject = {
    witnesses: outcome.witnesses,
    returnTxHash: bounce.returnTxHash,
    returnLt,
    checkedAt: (await databaseNow(tx)).toISOString(),
  };
  return (await addFacts(tx, rows, { bounce: { ...raw, verifiedBy } })) ? WRITTEN : NOTHING;
}
