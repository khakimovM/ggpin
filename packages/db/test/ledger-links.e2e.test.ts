import { describe, expect, it } from 'vitest';
import { expectGuard, expectPrismaCode } from './check-helpers';
import { db } from './client';
import { FACTORY_MAX_DISCOUNT, createUser } from './factories';
import { PRICE, bypassingGuards, paidOrder, refunds } from './order-fixtures';
import {
  createBankMessage,
  createConfirmedPayment,
  createReview,
  p2pFixture,
  paymentData,
} from './payments-factories';

// Migration p11_ledger_links (P11-S6-C, code review M1, security audit H-1/H-2): a credit in the
// wallet ledger is bound to the record that caused it, for every role, checked at COMMIT.
//   LedgerEntry_topup_payment_check: TOPUP -> a CONFIRMED payment of its user for its amount.
//   LedgerEntry_refund_order_check: REFUND/ORDER -> a REFUNDED order of its user, price - discount.
//   (Order_delivered_refund_audit_check: order-delivered-refund-audit.e2e.test.ts.)
// A single statement commits on its own (expectGuard sees GG001); a failure at the COMMIT of an
// interactive transaction carries the message only.

const TOPUP_RULE = 'is a TOPUP that is not the credit of a CONFIRMED payment';
const REFUND_RULE = 'is an ORDER REFUND that is not the refund of a REFUNDED order';

async function walletUser() {
  const user = await createUser();
  await db.wallet.create({ data: { userId: user.id } });
  return user;
}

const topup = (userId: string, refId: string, amountTiyin: bigint, refType = 'PAYMENT') =>
  db.ledgerEntry.create({ data: { userId, kind: 'TOPUP', amountTiyin, refType, refId } });

describe('TOPUP is the credit of a CONFIRMED payment (LedgerEntry_topup_payment_check)', () => {
  it('the credit of its own CONFIRMED payment for its amount commits', async () => {
    const user = await walletUser();
    const payment = await createConfirmedPayment(user.id, 700_000n);
    await topup(user.id, payment.id, 700_000n);
    expect(await db.ledgerEntry.count({ where: { refId: payment.id, kind: 'TOPUP' } })).toBe(1);
  });

  it('the payment may come later in the same transaction (the matcher writes it first, the check waits for COMMIT)', async () => {
    const user = await walletUser();
    const message = await createBankMessage({ amountTiyin: 300_000n });
    const review = await createReview({ bankMessageId: message.id });
    await db.$transaction(async (tx) => {
      const entry = await tx.ledgerEntry.create({
        data: {
          userId: user.id,
          kind: 'TOPUP',
          amountTiyin: 300_000n,
          refType: 'PAYMENT',
          refId: 'later',
        },
      });
      await tx.payment.create({
        data: {
          ...paymentData(user.id, message.id, { amountTiyin: 300_000n, reviewId: review.id }),
          id: 'later',
        },
      });
      return entry;
    });
    expect(await db.ledgerEntry.count({ where: { refId: 'later' } })).toBe(1);
  });

  it('a TOPUP that points at no payment cannot commit', async () => {
    const user = await walletUser();
    await expectGuard(topup(user.id, 'p_fake', 500n), TOPUP_RULE);
    expect(await db.ledgerEntry.count({ where: { userId: user.id } })).toBe(0);
  });

  it("another user's payment does not count", async () => {
    const owner = await walletUser();
    const thief = await walletUser();
    const payment = await createConfirmedPayment(owner.id, 500_000n);
    await expectGuard(topup(thief.id, payment.id, 500_000n), TOPUP_RULE);
    expect(await db.ledgerEntry.count({ where: { userId: thief.id } })).toBe(0);
  });

  it.each([499_999n, 500_001n, 5_000_000n])(
    'another amount (%s) does not count',
    async (amount) => {
      const user = await walletUser();
      const payment = await createConfirmedPayment(user.id, 500_000n);
      await expectGuard(topup(user.id, payment.id, amount), TOPUP_RULE);
    },
  );

  it('a payment that is not CONFIRMED at COMMIT does not count (CREATED, or cancelled in the same transaction)', async () => {
    const user = await walletUser();
    const message = await createBankMessage({ amountTiyin: 400_000n });
    const review = await createReview({ bankMessageId: message.id });
    const created = await db.payment.create({
      data: paymentData(user.id, message.id, {
        amountTiyin: 400_000n,
        reviewId: review.id,
        status: 'CREATED',
      }),
    });
    await expectGuard(topup(user.id, created.id, 400_000n), TOPUP_RULE);

    const confirmed = await createConfirmedPayment(user.id, 400_000n);
    await expect(
      db.$transaction(async (tx) => {
        await tx.ledgerEntry.create({
          data: {
            userId: user.id,
            kind: 'TOPUP',
            amountTiyin: 400_000n,
            refType: 'PAYMENT',
            refId: confirmed.id,
          },
        });
        await tx.payment.update({ where: { id: confirmed.id }, data: { status: 'CANCELLED' } });
      }),
    ).rejects.toThrow(TOPUP_RULE);
    expect(await db.ledgerEntry.count({ where: { userId: user.id } })).toBe(0);
  });

  it('a TOPUP under another refType is refused even when the id is a real payment', async () => {
    const user = await walletUser();
    const payment = await createConfirmedPayment(user.id, 500_000n);
    for (const refType of ['ORDER', 'ADMIN_ACTION', 'REFERRAL']) {
      await expectGuard(topup(user.id, payment.id, 500_000n, refType), TOPUP_RULE);
    }
  });

  it('other kinds are not asked for a payment (TOPUP_REVERSAL, ADJUSTMENT)', async () => {
    const user = await walletUser();
    await db.ledgerEntry.create({
      data: {
        userId: user.id,
        kind: 'ADJUSTMENT',
        amountTiyin: 10n,
        refType: 'ADMIN_ACTION',
        refId: 'a1',
      },
    });
    await db.ledgerEntry.create({
      data: {
        userId: user.id,
        kind: 'TOPUP_REVERSAL',
        amountTiyin: -10n,
        refType: 'PAYMENT',
        refId: 'p1',
      },
    });
    expect(await db.ledgerEntry.count({ where: { userId: user.id } })).toBe(2);
  });
});

describe('one CONFIRMED payment per request (Payment_intentId_confirmed_key)', () => {
  it('a second CONFIRMED payment of the same intent is a unique violation; a CANCELLED one is not', async () => {
    const fx = await p2pFixture();
    const second = await createBankMessage({ cardId: fx.cardId, last4: fx.cardLast4 });
    const third = await createBankMessage({ cardId: fx.cardId, last4: fx.cardLast4 });
    await db.payment.create({
      data: paymentData(fx.userId, fx.messageId, { intentId: fx.intentId }),
    });
    await expectPrismaCode(
      db.payment.create({ data: paymentData(fx.userId, second.id, { intentId: fx.intentId }) }),
      'P2002',
    );
    await db.payment.create({
      data: paymentData(fx.userId, third.id, { intentId: fx.intentId, status: 'CANCELLED' }),
    });
    expect(await db.payment.count({ where: { intentId: fx.intentId } })).toBe(2);
  });
});

describe('an ORDER REFUND is the refund of a REFUNDED order (LedgerEntry_refund_order_check)', () => {
  const refundEntry = (userId: string, orderId: string, amountTiyin: bigint) =>
    db.ledgerEntry.create({
      data: { userId, kind: 'REFUND', amountTiyin, refType: 'ORDER', refId: orderId },
    });
  // REFUNDED without its entry (guards off), so only the entry's own check is under test.
  const refundedWithoutEntry = async () => {
    const { user, order } = await paidOrder('FAILED');
    await bypassingGuards((tx) =>
      tx.order.update({ where: { id: order.id }, data: { status: 'REFUNDED' } }),
    );
    return { user, order };
  };

  it('the legal refund (REFUNDED + its entry in one transaction) commits', async () => {
    // paidOrder walks PAID -> ... -> FAILED -> REFUNDED with the entry in one transaction.
    const { order } = await paidOrder('REFUNDED');
    expect(await refunds(order.id)).toHaveLength(1);
  });

  it('a refund of an order that does not exist cannot commit', async () => {
    const user = await walletUser();
    await expectGuard(refundEntry(user.id, 'o_fake', PRICE), REFUND_RULE);
  });

  it.each(['PAID', 'FAILED', 'DELIVERED'] as const)(
    'a refund of a %s order cannot commit',
    async (status) => {
      const { user, order } = await paidOrder(status);
      await expectGuard(refundEntry(user.id, order.id, PRICE), REFUND_RULE);
      expect(await refunds(order.id)).toHaveLength(0);
    },
  );

  it('a refund to another user, or of another amount, does not count; the exact one does', async () => {
    const { user, order } = await refundedWithoutEntry();
    const stranger = await walletUser();
    await expectGuard(refundEntry(stranger.id, order.id, PRICE), REFUND_RULE);
    await expectGuard(refundEntry(user.id, order.id, PRICE + 1n), REFUND_RULE);
    await expectGuard(refundEntry(user.id, order.id, PRICE - 1n), REFUND_RULE);
    await refundEntry(user.id, order.id, PRICE);
    expect(await refunds(order.id)).toHaveLength(1);
  });

  it('with a discount the refund is price - discount', async () => {
    // The largest discount a factory code may give (phase 10: a code takes at most 500 bps).
    const { user, order } = await paidOrder('FAILED', FACTORY_MAX_DISCOUNT);
    await bypassingGuards((tx) =>
      tx.order.update({ where: { id: order.id }, data: { status: 'REFUNDED' } }),
    );
    await expectGuard(refundEntry(user.id, order.id, PRICE), REFUND_RULE);
    await refundEntry(user.id, order.id, PRICE - FACTORY_MAX_DISCOUNT);
    expect(await refunds(order.id)).toHaveLength(1);
  });

  it('a REFUND under ADMIN_ACTION (an admin partial refund) is not bound to an order', async () => {
    const user = await walletUser();
    await db.ledgerEntry.create({
      data: {
        userId: user.id,
        kind: 'REFUND',
        amountTiyin: 100n,
        refType: 'ADMIN_ACTION',
        refId: 'audit-1',
      },
    });
    expect(await db.ledgerEntry.count({ where: { userId: user.id } })).toBe(1);
  });
});
