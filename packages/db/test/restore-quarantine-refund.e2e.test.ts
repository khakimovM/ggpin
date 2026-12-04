import { describe, expect, it } from 'vitest';
import { ReviewProofError, sumBalance, type ReviewProofProblem } from '../src/index';
import { db } from './client';
import {
  OPERATOR,
  PRICE,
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
import { resolve, type ResolveInput } from './order-resolve';
import { expectCommitRefused, quarantineNow as quarantine } from './quarantine-fixtures';

// Security audit M-1 (owner 2026-12-04): the restore may have erased a later attempt of an order
// that DID pay (attempt 1 EXPIRED before T, attempt 2 paid after T, gone with the restore). So a
// quarantined order is refunded only with an owner's MANUAL evidence, a verified code and the
// RESTORE_CHECKED statement (the hot wallet's outgoing transactions after T and the Fragment history
// were checked); TON_NOT_SENT and the other automatic proofs, which read the surviving rows, are
// refused, in the helper and at COMMIT.

/** HELD with attempt 1 provably EXPIRED before the restore point: what TON_NOT_SENT would "prove". */
async function quarantinedAfterExpiredAttempt() {
  const paid = await paidOrder('PROCESSING');
  const attempt = await addAttempt(paid.order.id, 'SENDING');
  const transfer = await addTransfer(attempt.id, 'EXPIRED');
  await moveAttempt(attempt.id, 'FAILED');
  await db.order.update({
    where: { id: paid.order.id },
    data: { status: 'HELD', statusReason: 'LOW_BALANCE' },
  });
  await quarantine(paid.order.id);
  return { ...paid, transfer };
}

async function expectRefusedWith(input: ResolveInput, problem: ReviewProofProblem, userId: string) {
  const error = await captureError(resolve(input));
  expect(error).toBeInstanceOf(ReviewProofError);
  expect((error as ReviewProofError).problem).toBe(problem);
  expect(await statusOf(input.orderId)).toBe('NEEDS_REVIEW');
  expect(await refunds(input.orderId)).toHaveLength(0);
  expect(await sumBalance(db, userId)).toBe(-PRICE);
}

describe('refunding a restore-quarantined order (security audit M-1)', () => {
  it('TON_NOT_SENT by the owner CLI is refused (QUARANTINE_NEEDS_MANUAL), even with the statement', async () => {
    const { order, user, transfer } = await quarantinedAfterExpiredAttempt();
    for (const acknowledgements of [[], ['RESTORE_CHECKED']] as const) {
      await expectRefusedWith(
        {
          orderId: order.id,
          to: 'FAILED',
          proof: notSentProof(transfer),
          resolver: OPERATOR,
          acknowledgements,
        },
        'QUARANTINE_NEEDS_MANUAL',
        user.id,
      );
    }
  });

  it('MANUAL without the statement (RESTORE_CHECK_REQUIRED) or without a verified code (OWNER_REQUIRED) is refused', async () => {
    const { order, user } = await quarantinedAfterExpiredAttempt();
    await expectRefusedWith(
      { orderId: order.id, to: 'FAILED', proof: manualProof, resolver: OPERATOR },
      'RESTORE_CHECK_REQUIRED',
      user.id,
    );
    await expectRefusedWith(
      {
        orderId: order.id,
        to: 'FAILED',
        proof: manualProof,
        resolver: { ...OPERATOR, otpVerified: false },
        acknowledgements: ['RESTORE_CHECKED'],
      },
      'OWNER_REQUIRED',
      user.id,
    );
  });

  it('MANUAL + a verified code + the statement refunds it once', async () => {
    const { order, user } = await quarantinedAfterExpiredAttempt();
    const result = await resolve({
      orderId: order.id,
      to: 'FAILED',
      proof: manualProof,
      resolver: OPERATOR,
      acknowledgements: ['RESTORE_CHECKED'],
    });
    expect(result.refund?.outcome).toBe('REFUNDED');
    expect(await refunds(order.id)).toHaveLength(1);
    expect(await sumBalance(db, user.id)).toBe(0n);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { targetId: order.id, action: 'ORDER_REVIEW_RESOLVE' },
    });
    expect(audit.after).toMatchObject({ acknowledgements: ['RESTORE_CHECKED'], otpVerified: true });
  });

  it.each([
    [
      'a TON_NOT_SENT proof',
      { proof: { kind: 'TON_NOT_SENT' }, otpVerified: true, acknowledgements: ['RESTORE_CHECKED'] },
    ],
    [
      'MANUAL without the statement',
      { proof: { kind: 'MANUAL' }, otpVerified: true, acknowledgements: [] },
    ],
    [
      'MANUAL without a verified code',
      { proof: { kind: 'MANUAL' }, otpVerified: false, acknowledgements: ['RESTORE_CHECKED'] },
    ],
  ])('the database refuses a raw refund exit with %s', async (_label, after) => {
    const { order } = await paidOrder('PAID');
    await quarantine(order.id);
    const raw = db.$transaction(async (tx) => {
      await tx.order.update({ where: { id: order.id }, data: { status: 'FAILED' } });
      await tx.auditLog.create({
        data: {
          actorType: 'CLI',
          action: 'ORDER_REVIEW_RESOLVE',
          targetType: 'Order',
          targetId: order.id,
          after: { resolver: 'operator', operator: { role: 'OWNER' }, ...after },
        },
      });
    });
    await expectCommitRefused(raw, 'left the restore quarantine');
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
  });
});
