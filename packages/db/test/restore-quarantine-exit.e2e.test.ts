import { describe, expect, it } from 'vitest';
import { ReviewProofError, sumBalance } from '../src/index';
import { db } from './client';
import {
  OPERATOR,
  PRICE,
  RECONCILER,
  addAttempt,
  addTransfer,
  captureError,
  manualProof,
  moveAttempt,
  notSentProof,
  paidOrder,
  refunds,
  statusOf,
} from './order-fixtures';
import { resolve } from './order-resolve';
import { quarantineNow as quarantine, expectCommitRefused } from './quarantine-fixtures';

// The way out of the restore quarantine (owner decision 2026-12-04): order:resolve's helper with an
// operator's evidence. The reconciler reads the RESTORED chain rows, so it may not decide a
// quarantined order (resolveNeedsReview and Order_quarantine_exit_check). An order that the restore
// left without any attempt can be failed and refunded with MANUAL evidence; DELIVERED needs an
// attempt row, which the restore lost (an open owner question, see the report).

describe('leaving the quarantine: an operator decides, never the reconciler', () => {
  /** HELD after an attempt whose transfer provably EXPIRED before the restore point. */
  async function heldWithExpiredTransfer() {
    const paid = await paidOrder('PROCESSING');
    const attempt = await addAttempt(paid.order.id, 'SENDING');
    const transfer = await addTransfer(attempt.id, 'EXPIRED');
    await moveAttempt(attempt.id, 'FAILED');
    await db.order.update({
      where: { id: paid.order.id },
      data: { status: 'HELD', statusReason: 'LOW_BALANCE' },
    });
    return { ...paid, transfer };
  }

  it('the reconciler is refused (ACTOR_MISMATCH) even with a TON_NOT_SENT proof; nothing moves', async () => {
    const { order, user, transfer } = await heldWithExpiredTransfer();
    await quarantine(order.id);
    const error = await captureError(
      resolve({
        orderId: order.id,
        to: 'FAILED',
        proof: notSentProof(transfer),
        resolver: RECONCILER,
      }),
    );
    expect(error).toBeInstanceOf(ReviewProofError);
    expect((error as ReviewProofError).problem).toBe('ACTOR_MISMATCH');
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
    expect(await refunds(order.id)).toHaveLength(0);
    expect(await sumBalance(db, user.id)).toBe(-PRICE);
  });

  it("the database refuses an exit whose resolution row is the reconciler's", async () => {
    const { order } = await paidOrder('PAID');
    await quarantine(order.id);
    const exit = (resolver: string) =>
      db.$transaction(async (tx) => {
        await tx.order.update({ where: { id: order.id }, data: { status: 'FAILED' } });
        await tx.auditLog.create({
          data: {
            actorType: 'SYSTEM',
            action: 'ORDER_REVIEW_RESOLVE',
            targetType: 'Order',
            targetId: order.id,
            after: { resolver },
          },
        });
      });
    await expectCommitRefused(exit('reconciler'), 'left the restore quarantine');
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
  });

  it('the owner CLI resolves it with MANUAL evidence and RESTORE_CHECKED: FAILED + one REFUND, the reason kept', async () => {
    const { order, user } = await paidOrder('PAID');
    await quarantine(order.id);
    const result = await resolve({
      orderId: order.id,
      to: 'FAILED',
      proof: manualProof,
      resolver: OPERATOR,
      acknowledgements: ['RESTORE_CHECKED'],
    });
    expect(result.refund?.outcome).toBe('REFUNDED');
    const row = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([row.status, row.statusReason]).toEqual(['REFUNDED', 'RESTORE_QUARANTINE']);
    expect(await refunds(order.id)).toHaveLength(1);
    expect(await sumBalance(db, user.id)).toBe(0n);
  });

  it('DELIVERED needs an attempt the restore kept: without one MANUAL is refused (MISMATCH)', async () => {
    const { order } = await paidOrder('QUEUED');
    await quarantine(order.id);
    const error = await captureError(
      resolve({ orderId: order.id, to: 'DELIVERED', proof: manualProof, resolver: OPERATOR }),
    );
    expect(error).toBeInstanceOf(ReviewProofError);
    expect((error as ReviewProofError).problem).toBe('MISMATCH');
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
  });
});
