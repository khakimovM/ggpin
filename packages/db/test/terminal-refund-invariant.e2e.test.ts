import { describe, expect, it } from 'vitest';
import { PurchaseEntryMissingError, failAndRefundOrder, sumBalance } from '../src/index';
import { createUser } from './factories';
import { db } from './client';
import {
  RECONCILER,
  addAttempt,
  addTransfer,
  captureError,
  events,
  notSentProof,
  orderWithoutDebitIn,
  paidOrder,
  refunds,
  reviewOrder,
  statusOf,
} from './order-fixtures';
import { resolve } from './order-resolve';

// 9-B CR #3 / SA-6 (D-70 Q6), the behaviour half: each reviewed writer that moves an order to FAILED
// (terminal-refund-invariant.test.ts lists them; nothing writes CANCELLED yet) commits it only
// together with its refund. Success leaves REFUNDED + one REFUND entry; a refund that cannot be
// written rolls the FAILED move back too, so FAILED is never seen at rest.

/** A user with a wallet whose order has no PURCHASE entry: the refund leg must refuse it. */
async function orderWithoutDebit(status: 'PROCESSING' | 'HELD') {
  const user = await createUser();
  await db.wallet.create({ data: { userId: user.id } });
  return { user, order: await orderWithoutDebitIn(user, status) };
}

const atRest = (ids: readonly string[]) =>
  db.order.count({ where: { id: { in: [...ids] }, status: { in: ['FAILED', 'CANCELLED'] } } });

describe('failAndRefundOrder: FAILED only with its refund', () => {
  it.each(['PROCESSING', 'HELD'] as const)(
    'from %s: commits REFUNDED and one REFUND entry, never FAILED',
    async (from) => {
      const { user, order } = await paidOrder(from);
      await db.$transaction((tx) =>
        failAndRefundOrder(tx, {
          orderId: order.id,
          from,
          reason: from === 'HELD' ? 'HELD_EXPIRED' : 'RECIPIENT_GONE',
          actor: 'system',
        }),
      );
      expect(await statusOf(order.id)).toBe('REFUNDED');
      expect(await refunds(order.id)).toHaveLength(1);
      expect(await sumBalance(db, user.id)).toBe(0n);
      expect(await atRest([order.id])).toBe(0);
    },
  );

  it('a refund that cannot be written (no PURCHASE entry) rolls the FAILED move back', async () => {
    const { order } = await orderWithoutDebit('PROCESSING');
    const error = await captureError(
      db.$transaction((tx) =>
        failAndRefundOrder(tx, {
          orderId: order.id,
          from: 'PROCESSING',
          reason: 'RECIPIENT_GONE',
          actor: 'system',
        }),
      ),
    );
    expect(error).toBeInstanceOf(PurchaseEntryMissingError);
    expect(await statusOf(order.id)).toBe('PROCESSING');
    expect((await events(order.id)).some((e) => e.to === 'FAILED')).toBe(false);
    expect(await refunds(order.id)).toHaveLength(0);
  });
});

describe('resolveNeedsReview -> FAILED: only with its refund', () => {
  it('a not-sent proof commits REFUNDED and one REFUND entry, never FAILED', async () => {
    const { order, transfer } = await reviewOrder('EXPIRED');
    await resolve({
      orderId: order.id,
      to: 'FAILED',
      proof: notSentProof(transfer),
      resolver: RECONCILER,
    });
    expect(await statusOf(order.id)).toBe('REFUNDED');
    expect(await refunds(order.id)).toHaveLength(1);
    expect(await atRest([order.id])).toBe(0);
  });

  it('a refund that cannot be written (no PURCHASE entry) leaves the order in NEEDS_REVIEW', async () => {
    const { order } = await orderWithoutDebit('PROCESSING');
    const attempt = await addAttempt(order.id, 'SENDING');
    const transfer = await addTransfer(attempt.id, 'EXPIRED');
    await db.fulfillmentAttempt.update({ where: { id: attempt.id }, data: { status: 'UNKNOWN' } });
    await db.order.update({
      where: { id: order.id },
      data: { status: 'NEEDS_REVIEW', statusReason: 'CONFIRM_TIMEOUT' },
    });

    const error = await captureError(
      resolve({
        orderId: order.id,
        to: 'FAILED',
        proof: notSentProof(transfer),
        resolver: RECONCILER,
      }),
    );
    expect(error).toBeInstanceOf(PurchaseEntryMissingError);
    expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
    expect((await events(order.id)).some((e) => e.to === 'FAILED')).toBe(false);
    const row = await db.fulfillmentAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    expect(row.status).toBe('UNKNOWN');
  });
});
