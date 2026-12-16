import { describe, expect, it } from 'vitest';
import { expectCheck, expectGuard, expectPrismaCode } from './check-helpers';
import { db } from './client';
import { moveAttempt, paidOrder } from './order-fixtures';
import {
  SUPPLIER_ADAPTER,
  attemptOf,
  rawMove,
  sendingAttempt,
  supplierId,
  supplierOrder,
  supplierProof,
  supplierReview,
} from './supplier-fixtures';

// D-108 (3), (4) in SQL (ggpin_attempt_supplier_guard): the supplier's order id is written once, on
// an attempt in flight; an attempt that has one fails only on the supplier's own final answer about
// that very id, or in NEEDS_REVIEW. Each write here goes past the helpers, on purpose.

const setId = (id: string, supplierOrderId: string | null) =>
  db.fulfillmentAttempt.update({ where: { id }, data: { supplierOrderId } });

describe('the supplier order id', () => {
  it('an attempt is born without an id and without a supplier status', async () => {
    const { order } = await paidOrder('PROCESSING');
    const data = {
      orderId: order.id,
      attemptNo: 1,
      adapter: SUPPLIER_ADAPTER,
      status: 'SENDING' as const,
      request: {},
      externalRef: `born-${order.id}`,
    };
    const born = 'is created without a supplier order id';
    await expectGuard(
      db.fulfillmentAttempt.create({ data: { ...data, supplierOrderId: supplierId() } }),
      born,
    );
    await expectGuard(
      db.fulfillmentAttempt.create({ data: { ...data, response: { supplierStatus: {} } } }),
      born,
    );
    expect((await db.fulfillmentAttempt.create({ data })).supplierOrderId).toBeNull();
  });

  it.each(['SENDING', 'SENT', 'UNKNOWN'] as const)('is written once on a %s attempt', async (s) => {
    const { attempt } = await supplierOrder(null, s);
    const id = supplierId();
    expect((await setId(attempt.id, id)).supplierOrderId).toBe(id);
    await expectGuard(setId(attempt.id, supplierId()), 'supplierOrderId is written once');
    await expectGuard(setId(attempt.id, null), 'supplierOrderId is written once');
    expect((await attemptOf(attempt.id)).supplierOrderId).toBe(id);
  });

  it('is never written on a closed attempt, nor together with the closing', async () => {
    const closed = await supplierOrder(null, 'SENDING');
    await moveAttempt(closed.attempt.id, 'FAILED');
    const inFlight = 'is written only on an attempt in flight';
    await expectGuard(setId(closed.attempt.id, supplierId()), inFlight);

    const closing = await supplierOrder(null, 'SENT');
    await expectGuard(
      db.fulfillmentAttempt.update({
        where: { id: closing.attempt.id },
        data: { status: 'FAILED', supplierOrderId: supplierId() },
      }),
      inFlight,
    );
  });

  it('is 1..128 characters and belongs to one attempt of the adapter', async () => {
    const first = await supplierOrder();
    const second = await supplierOrder(null);
    const check = 'FulfillmentAttempt_supplier_order_id_check';
    await expectCheck(setId(second.attempt.id, ''), check);
    await expectCheck(setId(second.attempt.id, 'x'.repeat(129)), check);
    await expectPrismaCode(setId(second.attempt.id, first.attempt.supplierOrderId), 'P2002');
    expect((await attemptOf(second.attempt.id)).supplierOrderId).toBeNull();
  });
});

describe('an attempt with a supplier order fails only on the supplier’s answer about it', () => {
  it('PROCESSING: FAILED without the answer is refused, with it accepted', async () => {
    const { attempt } = await supplierOrder();
    await expectGuard(rawMove(attempt.id, 'FAILED'), 'fails only on the supplier');
    const answer = await supplierProof(attempt, 'REFUNDED');
    const failed = await rawMove(attempt.id, 'FAILED', { supplierStatus: answer });
    expect(failed.status).toBe('FAILED');
    await expectGuard(
      rawMove(attempt.id, 'FAILED', { supplierStatus: { ...answer, status: 'FAILED' } }),
      'supplierStatus must be the final answer',
    );
  });

  it.each([
    ['another order id', { supplierOrderId: 'SUP-other' }],
    ['another supplier', { adapter: 'OTHER' }],
    ['a delivery', { status: 'COMPLETED' }],
    ['a status that is not final', { status: 'PROCESSING' }],
    ['no status', { status: null }],
    ['another kind of proof', { kind: 'MANUAL' }],
    ['no kind', { kind: null }],
  ])('%s is refused', async (_, change) => {
    const { attempt } = await supplierOrder();
    const answer = { ...(await supplierProof(attempt, 'FAILED')), ...change };
    await expectGuard(
      rawMove(attempt.id, 'FAILED', { supplierStatus: answer }),
      'supplierStatus must be the final answer',
    );
    expect((await attemptOf(attempt.id)).status).toBe('SENT');
  });

  it('an attempt WITHOUT an id can never carry one, and the answer comes only with FAILED', async () => {
    const without = await supplierOrder(null);
    const own = 'supplierStatus must be the final answer';
    for (const supplierOrderId of [null, 'SUP-guess']) {
      const answer = { ...(await supplierProof(without.attempt, 'FAILED')), supplierOrderId };
      await expectGuard(rawMove(without.attempt.id, 'FAILED', { supplierStatus: answer }), own);
    }
    const alive = await supplierOrder();
    const answer = await supplierProof(alive.attempt, 'FAILED');
    await expectGuard(rawMove(alive.attempt.id, 'UNKNOWN', { supplierStatus: answer }), own);
  });

  it('NEEDS_REVIEW: the owner’s proof decides, so the attempt may be closed without the answer', async () => {
    const { attempt } = await supplierReview();
    expect((await rawMove(attempt.id, 'FAILED')).status).toBe('FAILED');
  });

  it('an attempt without an id keeps its old rule (Stars, Premium, a proven "not sent")', async () => {
    const { order } = await paidOrder('PROCESSING');
    const attempt = await sendingAttempt(order.id);
    expect((await rawMove(attempt.id, 'FAILED')).status).toBe('FAILED');
  });
});
