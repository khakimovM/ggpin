import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RestoreDeliverError,
  deliverQuarantinedOrder,
  sumBalance,
  type RestoreDeliverProblem,
} from '../src/index';
import { expectGuard } from './check-helpers';
import { db } from './client';
import {
  PRICE,
  addAttempt,
  addTransfer,
  captureError,
  events,
  moveAttempt,
  paidOrder,
  statusOf,
} from './order-fixtures';
import { QUARANTINE_OPERATOR, quarantineNow } from './quarantine-fixtures';

// The restore delivery (owner decision 2026-12-04): an order the restore quarantine parked that was
// in fact delivered after the restore point is closed with the owner's evidence. One attempt
// (RESTORE_EVIDENCE, CONFIRMED) re-creates the lost payout record, then NEEDS_REVIEW -> DELIVERED,
// with the owner's ORDER_RESTORE_DELIVER row; no money moves, one piece of evidence = one order.

const tonEvidence = () => ({ kind: 'TON_TX', txHash: randomBytes(32).toString('hex') }) as const;

const deliver = (orderId: string, evidence: unknown) =>
  db.$transaction((tx) =>
    deliverQuarantinedOrder(tx, {
      orderId,
      evidence,
      operator: QUARANTINE_OPERATOR,
      reason: 'Fragment shows the stars delivered at 03:40',
    }),
  );

async function quarantined(status: 'PAID' | 'QUEUED' | 'HELD' | 'PROCESSING' = 'PAID') {
  const paid = await paidOrder(status);
  await quarantineNow(paid.order.id);
  return paid;
}

async function expectProblem(promise: Promise<unknown>, problem: RestoreDeliverProblem) {
  const error = await captureError(promise);
  expect(error).toBeInstanceOf(RestoreDeliverError);
  expect((error as RestoreDeliverError).problem).toBe(problem);
}

describe('deliverQuarantinedOrder', () => {
  it('TON evidence: a CONFIRMED RESTORE_EVIDENCE attempt, DELIVERED, the audit row; no money; a re-run writes nothing', async () => {
    const { order, user } = await quarantined('QUEUED');
    const evidence = tonEvidence();
    const done = await deliver(order.id, evidence);
    expect(done.applied).toBe(true);
    const row = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([row.status, row.statusReason]).toEqual(['DELIVERED', null]);
    expect(row.deliveredAt).not.toBeNull();
    const attempt = await db.fulfillmentAttempt.findUniqueOrThrow({
      where: { id: done.attemptId },
    });
    expect(attempt).toMatchObject({
      adapter: 'RESTORE_EVIDENCE',
      status: 'CONFIRMED',
      externalRef: `ton:${evidence.txHash}`,
    });
    expect(await db.tonTransfer.count({ where: { attemptId: attempt.id } })).toBe(0);
    const audit = await db.auditLog.findUniqueOrThrow({ where: { id: done.auditId ?? '' } });
    expect(audit).toMatchObject({
      action: 'ORDER_RESTORE_DELIVER',
      actorType: 'CLI',
      actorId: null,
    });
    expect(audit.after).toMatchObject({
      attemptId: attempt.id,
      otpVerified: true,
      operator: { role: 'OWNER' },
      evidence: { kind: 'TON_TX', txHash: evidence.txHash, key: `ton:${evidence.txHash}` },
    });
    expect((await events(order.id)).at(-1)).toMatchObject({
      from: 'NEEDS_REVIEW',
      to: 'DELIVERED',
      actor: 'ADMIN:e2e-owner',
      note: `restore delivery (audit ${String(done.auditId)})`,
    });
    // No money moves and, on this branch, no reward exists to grant (phase 10 is not merged).
    expect(await sumBalance(db, user.id)).toBe(-PRICE);
    expect(await db.coinEntry.count({ where: { userId: user.id } })).toBe(0);

    const again = await deliver(order.id, evidence);
    expect(again).toMatchObject({ applied: false, attemptId: attempt.id, auditId: null });
    expect(
      await db.auditLog.count({ where: { targetId: order.id, action: 'ORDER_RESTORE_DELIVER' } }),
    ).toBe(1);
  });

  it('Fragment evidence works the same; an order with EXPIRED transfers of before the restore too', async () => {
    const paid = await paidOrder('PROCESSING');
    const attempt = await addAttempt(paid.order.id, 'SENDING');
    await addTransfer(attempt.id, 'EXPIRED');
    await moveAttempt(attempt.id, 'FAILED');
    await db.order.update({
      where: { id: paid.order.id },
      data: { status: 'HELD', statusReason: 'LOW_BALANCE' },
    });
    await quarantineNow(paid.order.id);
    const ref = `req-${randomBytes(6).toString('hex')}`;
    const done = await deliver(paid.order.id, { kind: 'FRAGMENT', ref });
    expect(await statusOf(paid.order.id)).toBe('DELIVERED');
    const created = await db.fulfillmentAttempt.findUniqueOrThrow({
      where: { id: done.attemptId },
    });
    expect([created.externalRef, created.attemptNo]).toEqual([`fragment:${ref}`, 2]);
  });

  it('one piece of evidence delivers one order: the same evidence elsewhere is refused', async () => {
    const evidence = tonEvidence();
    const first = await quarantined();
    await deliver(first.order.id, evidence);
    const second = await quarantined();
    await expectProblem(deliver(second.order.id, evidence), 'EVIDENCE_USED');
    expect(await statusOf(second.order.id)).toBe('NEEDS_REVIEW');
  });

  it('a TON hash that is already one of our transfers (its tx or its message) is refused (EVIDENCE_USED)', async () => {
    const other = await paidOrder('PROCESSING');
    const attempt = await addAttempt(other.order.id, 'SENDING');
    const transfer = await addTransfer(attempt.id, 'CONFIRMED');
    const { order } = await quarantined();
    await expectProblem(
      deliver(order.id, { kind: 'TON_TX', txHash: transfer.txHash }),
      'EVIDENCE_USED',
    );
    // Security audit L-2: the external message hash of a transfer we signed is ours too.
    await expectProblem(
      deliver(order.id, { kind: 'TON_TX', txHash: transfer.extMsgHash }),
      'EVIDENCE_USED',
    );
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
  });

  it('a Fragment ref we already know (any attempt, a resolve proof; any case) is refused (EVIDENCE_USED)', async () => {
    const tag = randomBytes(4).toString('hex');
    const other = await paidOrder('PROCESSING');
    await addAttempt(other.order.id, 'SENDING', { externalRef: `REQ-${tag}` });
    await db.auditLog.create({
      data: {
        actorType: 'CLI',
        action: 'ORDER_REVIEW_RESOLVE',
        targetType: 'Order',
        targetId: other.order.id,
        after: { proof: { kind: 'FRAGMENT_STATUS', requestRef: `Proof-${tag}` } },
      },
    });
    const { order } = await quarantined();
    for (const ref of [`req-${tag}`, `proof-${tag}`]) {
      await expectProblem(deliver(order.id, { kind: 'FRAGMENT', ref }), 'EVIDENCE_USED');
    }
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
    await deliver(order.id, { kind: 'FRAGMENT', ref: `new-${tag}` });
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });

  it('only a restore-quarantined order: PAID or an ordinary review is refused (NOT_QUARANTINED)', async () => {
    const paid = await paidOrder('PAID');
    await expectProblem(deliver(paid.order.id, tonEvidence()), 'NOT_QUARANTINED');
    const review = await paidOrder('NEEDS_REVIEW');
    await expectProblem(deliver(review.order.id, tonEvidence()), 'NOT_QUARANTINED');
  });

  it("an attempt in flight is the chain proof's business (LIVE_PAYOUT); malformed evidence is refused", async () => {
    const paid = await paidOrder('PROCESSING');
    await addAttempt(paid.order.id, 'SENDING');
    await quarantineNow(paid.order.id);
    await expectProblem(deliver(paid.order.id, tonEvidence()), 'LIVE_PAYOUT');
    const { order } = await quarantined();
    for (const bad of [{ kind: 'TON_TX', txHash: 'AB'.repeat(32) }, { kind: 'MANUAL' }, null]) {
      await expectProblem(deliver(order.id, bad), 'INVALID_EVIDENCE');
    }
  });
});

describe("the database: DELIVERED with a re-created attempt only on the owner's restore path", () => {
  const restoreAttempt = (
    orderId: string,
    externalRef = `ton:${randomBytes(32).toString('hex')}`,
  ) => ({
    orderId,
    attemptNo: 9,
    adapter: 'RESTORE_EVIDENCE',
    status: 'SENDING' as const,
    externalRef,
    request: {},
  });

  it('a RESTORE_EVIDENCE attempt is refused for an order that is not quarantined (PROCESSING, a plain review)', async () => {
    for (const status of ['PROCESSING', 'NEEDS_REVIEW'] as const) {
      const { order } = await paidOrder(status);
      await expectGuard(
        db.fulfillmentAttempt.create({ data: restoreAttempt(order.id) }),
        'only for a restore-quarantined order',
      );
    }
  });

  it('an ordinary attempt is still refused for a quarantined order', async () => {
    const { order } = await quarantined();
    await expectGuard(
      db.fulfillmentAttempt.create({ data: { ...restoreAttempt(order.id), adapter: 'FRAGMENT' } }),
      'only be created for an order that is PROCESSING',
    );
  });

  type RawAudit = { actorType?: 'ADMIN'; after?: Record<string, unknown> } | null;
  it.each<[string, RawAudit]>([
    ['no audit row', null],
    ['an ADMIN row', { actorType: 'ADMIN' }],
    ['no verified code', { after: { otpVerified: false } }],
    ['another attempt named', { after: { attemptId: 'other' } }],
  ])('a raw delivery with %s cannot commit', async (_label, audit) => {
    const { order } = await quarantined();
    const raw = db.$transaction(async (tx) => {
      const attempt = await tx.fulfillmentAttempt.create({ data: restoreAttempt(order.id) });
      await tx.fulfillmentAttempt.update({
        where: { id: attempt.id },
        data: { status: 'CONFIRMED' },
      });
      if (audit !== null) {
        await tx.auditLog.create({
          data: {
            actorType: audit.actorType ?? 'CLI',
            actorId: audit.actorType === 'ADMIN' ? 'admin-1' : null,
            action: 'ORDER_RESTORE_DELIVER',
            targetType: 'Order',
            targetId: order.id,
            after: {
              attemptId: attempt.id,
              otpVerified: true,
              operator: { role: 'OWNER' },
              ...audit.after,
            },
          },
        });
      }
      await tx.order.update({ where: { id: order.id }, data: { status: 'DELIVERED' } });
    });
    const error = await captureError(raw);
    expect(error).toBeInstanceOf(Error);
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
    expect(await db.fulfillmentAttempt.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('a re-created attempt that stops short of the delivery cannot commit', async () => {
    const { order } = await quarantined();
    const error = await captureError(
      db.$transaction((tx) => tx.fulfillmentAttempt.create({ data: restoreAttempt(order.id) })),
    );
    expect((error as Error).message).toContain('RESTORE_EVIDENCE');
    expect(await db.fulfillmentAttempt.count({ where: { orderId: order.id } })).toBe(0);
  });
});
