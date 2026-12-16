import { describe, expect, it } from 'vitest';
import {
  ReviewProofError,
  StaleOrderStateError,
  failSupplierOrderAndRefund,
  resolveNeedsReview,
  sumBalance,
  type ResolveNeedsReviewInput,
} from '../src/index';
import { db } from './client';
import {
  OPERATOR,
  PRICE,
  RECONCILER,
  captureError,
  paidOrder,
  refunds,
  statusOf,
} from './order-fixtures';
import { asRole, failure } from './production-roles';
import {
  attemptOf,
  databaseNow,
  sendingAttempt,
  supplierId,
  supplierOrder,
  supplierProof,
  supplierReview,
} from './supplier-fixtures';

// D-108 (4): the supplier's final failed / refunded refunds the customer without a human, exactly
// once, and only when the proof names the order id stored on the order's own attempt.

type Proof = Awaited<ReturnType<typeof supplierProof>>;
const refund = (orderId: string, proof: Proof) =>
  db.$transaction((tx) =>
    failSupplierOrderAndRefund(tx, { orderId, proof, response: { status: 'failed' } }),
  );
const resolve = (input: ResolveNeedsReviewInput) =>
  db.$transaction((tx) => resolveNeedsReview(tx, input));

async function expectNothingMoved(orderId: string, userId: string, attemptId: string) {
  expect(await refunds(orderId)).toHaveLength(0);
  expect(await sumBalance(db, userId)).toBe(-PRICE);
  expect((await attemptOf(attemptId)).status).not.toBe('FAILED');
  expect(await db.auditLog.count({ where: { targetId: orderId } })).toBe(0);
}

describe('failSupplierOrderAndRefund: a PROCESSING order', () => {
  it.each(['FAILED', 'REFUNDED'] as const)(
    '%s: one refund, the proof on the attempt',
    async (s) => {
      const { user, order, attempt } = await supplierOrder();
      const proof = await supplierProof(attempt, s);
      const outcome = await refund(order.id, proof);
      expect(outcome).toMatchObject({ outcome: 'REFUNDED', amountTiyin: PRICE, userId: user.id });
      expect(await statusOf(order.id)).toBe('REFUNDED');
      expect(await refunds(order.id)).toHaveLength(1);
      expect(await sumBalance(db, user.id)).toBe(0n);
      expect(await attemptOf(attempt.id)).toMatchObject({
        status: 'FAILED',
        error: 'SUPPLIER_NOT_DELIVERED',
        response: { status: 'failed', supplierStatus: proof },
      });
    },
  );

  it('said twice, also at the same moment: the customer is refunded once', async () => {
    const { user, order, attempt } = await supplierOrder();
    const proof = await supplierProof(attempt, 'FAILED');
    const results = await Promise.all([1, 2, 3].map(() => captureError(refund(order.id, proof))));
    expect(results.filter((r) => r === undefined)).toHaveLength(1);
    expect(results.filter((r) => r instanceof StaleOrderStateError)).toHaveLength(2);
    expect(await captureError(refund(order.id, proof))).toBeInstanceOf(StaleOrderStateError);
    expect(await refunds(order.id)).toHaveLength(1);
    expect(await sumBalance(db, user.id)).toBe(0n);
  });

  it('a proof that is not about this order’s own attempt is refused, and nothing moves', async () => {
    const other = await supplierOrder();
    const mine = await supplierOrder();
    const good = await supplierProof(mine.attempt, 'FAILED');
    const long = new Date(Date.now() - 3_600_000).toISOString();
    const ahead = new Date(Date.now() + 3_600_000).toISOString();
    const wrong: readonly (readonly [string, Proof, string])[] = [
      ['an order of another customer', await supplierProof(other.attempt, 'FAILED'), 'MISMATCH'],
      ['an id nobody stored', { ...good, supplierOrderId: supplierId() }, 'MISMATCH'],
      ['another supplier', { ...good, adapter: 'OTHER' }, 'MISMATCH'],
      ['asked before the attempt existed', { ...good, observedAt: long }, 'MISMATCH'],
      ['asked in the future', { ...good, observedAt: ahead }, 'MISMATCH'],
      ['a delivery', { ...good, status: 'COMPLETED' }, 'WRONG_KIND'],
      ['no id', { ...good, supplierOrderId: '' }, 'INVALID'],
    ];
    for (const [label, proof, problem] of wrong) {
      const error = await captureError(refund(mine.order.id, proof));
      expect(error, label).toBeInstanceOf(ReviewProofError);
      expect(error, label).toMatchObject({ problem });
      expect(await statusOf(mine.order.id), label).toBe('PROCESSING');
      await expectNothingMoved(mine.order.id, mine.user.id, mine.attempt.id);
    }
  });

  it('an attempt that never learned its id cannot be refunded by any supplier proof', async () => {
    const { user, order, attempt } = await supplierOrder(null);
    const guess = { ...(await supplierProof(attempt, 'FAILED')), supplierOrderId: supplierId() };
    expect(await captureError(refund(order.id, guess))).toMatchObject({ problem: 'MISMATCH' });
    await expectNothingMoved(order.id, user.id, attempt.id);
  });

  it('an earlier attempt that is closed does not block the refund of the one that was sent', async () => {
    const { order } = await paidOrder('PROCESSING');
    const first = await sendingAttempt(order.id, 1);
    await db.fulfillmentAttempt.update({ where: { id: first.id }, data: { status: 'FAILED' } });
    const second = await sendingAttempt(order.id, 2);
    const id = supplierId();
    await db.fulfillmentAttempt.update({
      where: { id: second.id },
      data: { status: 'SENT', supplierOrderId: id },
    });
    const proof = await supplierProof(await attemptOf(second.id), 'FAILED');
    expect(await refund(order.id, proof)).toMatchObject({ outcome: 'REFUNDED' });
    expect((await attemptOf(first.id)).response).toBeNull();
  });

  it('NEEDS_REVIEW is not refunded here: that exit needs the audit row', async () => {
    const { user, order, attempt } = await supplierReview();
    const error = await captureError(refund(order.id, await supplierProof(attempt, 'FAILED')));
    expect(error).toBeInstanceOf(StaleOrderStateError);
    await expectNothingMoved(order.id, user.id, attempt.id);
  });
});

describe('resolveNeedsReview with SUPPLIER_STATUS: the answer came late', () => {
  it('COMPLETED delivers, the attempt is CONFIRMED and the audit row keeps the proof', async () => {
    const { user, order, attempt } = await supplierReview();
    const proof = await supplierProof(attempt, 'COMPLETED');
    await resolve({ orderId: order.id, to: 'DELIVERED', proof, resolver: RECONCILER });
    expect(await statusOf(order.id)).toBe('DELIVERED');
    expect((await attemptOf(attempt.id)).status).toBe('CONFIRMED');
    expect(await refunds(order.id)).toHaveLength(0);
    expect(await sumBalance(db, user.id)).toBe(-PRICE);
    const audit = await db.auditLog.findMany({ where: { targetId: order.id } });
    expect(audit).toMatchObject([{ action: 'ORDER_REVIEW_RESOLVE', after: { proof } }]);
  });

  it('FAILED refunds once; a second answer finds the order gone', async () => {
    const { user, order, attempt } = await supplierReview();
    const proof = await supplierProof(attempt, 'FAILED');
    const input = { orderId: order.id, to: 'FAILED', proof, resolver: RECONCILER } as const;
    const results = await Promise.all([1, 2].map(() => captureError(resolve(input))));
    expect(results.filter((r) => r === undefined)).toHaveLength(1);
    expect(results.filter((r) => r instanceof StaleOrderStateError)).toHaveLength(1);
    expect(await statusOf(order.id)).toBe('REFUNDED');
    expect(await refunds(order.id)).toHaveLength(1);
    expect(await sumBalance(db, user.id)).toBe(0n);
  });

  it('an operator, the wrong exit, another id or an attempt without one is refused', async () => {
    const { user, order, attempt } = await supplierReview();
    const proof = await supplierProof(attempt, 'FAILED');
    const orderId = order.id;
    const refused: readonly (readonly [ResolveNeedsReviewInput, string])[] = [
      [{ orderId, to: 'FAILED', proof, resolver: OPERATOR }, 'ACTOR_MISMATCH'],
      [{ orderId, to: 'DELIVERED', proof, resolver: RECONCILER }, 'WRONG_KIND'],
      [
        { orderId, to: 'FAILED', proof: { ...proof, status: 'COMPLETED' }, resolver: RECONCILER },
        'WRONG_KIND',
      ],
      [
        {
          orderId,
          to: 'FAILED',
          proof: { ...proof, supplierOrderId: supplierId() },
          resolver: RECONCILER,
        },
        'MISMATCH',
      ],
    ];
    for (const [input, problem] of refused) {
      expect(await captureError(resolve(input))).toMatchObject({ problem });
      expect(await statusOf(orderId)).toBe('NEEDS_REVIEW');
      await expectNothingMoved(orderId, user.id, attempt.id);
    }
    const blind = await supplierReview(null);
    const guess = { ...proof, observedAt: await databaseNow() };
    const error = await captureError(
      resolve({ orderId: blind.order.id, to: 'FAILED', proof: guess, resolver: RECONCILER }),
    );
    expect(error).toMatchObject({ problem: 'MISMATCH' });
    await expectNothingMoved(blind.order.id, blind.user.id, blind.attempt.id);
  });
});

describe('as the production role ggpin_fulfillment (grants.sql, row-level security)', () => {
  it('may refund a PROCESSING order and write the late result of a reviewed one', async () => {
    const running = await supplierOrder();
    const runningProof = await supplierProof(running.attempt, 'FAILED');
    const direct = await asRole('fulfillment', (tx) =>
      failSupplierOrderAndRefund(tx, {
        orderId: running.order.id,
        proof: runningProof,
        response: {},
      }),
    );
    expect(failure(direct)).toBe('undefined');
    for (const [to, status] of [
      ['FAILED', 'REFUNDED'],
      ['DELIVERED', 'COMPLETED'],
    ] as const) {
      const { order, attempt } = await supplierReview();
      const proof = await supplierProof(attempt, status);
      const error = await asRole('fulfillment', (tx) =>
        resolveNeedsReview(tx, { orderId: order.id, to, proof, resolver: RECONCILER }),
      );
      expect(failure(error), to).toBe('undefined');
    }
  });

  it('cannot write the audit row of a proof the attempt does not carry', async () => {
    const { order, attempt } = await supplierReview();
    const good = await supplierProof(attempt, 'FAILED');
    const write = (proof: Readonly<Record<string, string>>) =>
      asRole('fulfillment', async (tx) => {
        await tx.fulfillmentAttempt.update({
          where: { id: attempt.id },
          data: { status: 'FAILED' },
        });
        await tx.auditLog.create({
          data: {
            actorType: 'SYSTEM',
            action: 'ORDER_REVIEW_RESOLVE',
            targetType: 'Order',
            targetId: order.id,
            reason: 'forged',
            after: {
              proof,
              resolver: 'reconciler',
              operator: null,
              osUser: null,
              otpVerified: null,
            },
          },
        });
      });
    expect(failure(await write(good))).toBe('undefined');
    for (const forged of [
      { ...good, supplierOrderId: supplierId() },
      { ...good, adapter: 'OTHER' },
      { ...good, status: 'COMPLETED' },
      { ...good, returnTxHash: 'a'.repeat(64) },
    ]) {
      expect(failure(await write(forged))).toContain('row-level security');
    }
  });
});
