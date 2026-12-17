import { afterAll, describe, expect, it } from 'vitest';
import type { DeliveryType, Tx } from '../src/index';
import { db, disconnect } from './client';
import { addAttempt, paidOrder, statusOf } from './order-fixtures';
import { asRole, failure } from './production-roles';
import {
  cardOrder,
  deliver,
  deliveredCard,
  processingOrderOf,
  soldVoucher,
} from './voucher-fixtures';

// Migration voucher_delivery_guard (D-115): a VOUCHER order is DELIVERED only with its SOLD voucher,
// and no other order notices that the rule exists. Then the production privileges (grants.sql).

afterAll(disconnect);

const WITHOUT = 'without its SOLD voucher';

describe('DELIVERED of a VOUCHER order', () => {
  it('is refused at COMMIT without a voucher, and nothing of the delivery stays', async () => {
    const card = await cardOrder();
    await expect(db.$transaction((tx) => deliver(tx, card))).rejects.toThrow(WITHOUT);
    expect(await statusOf(card.order.id)).toBe('PROCESSING');
    expect(await db.orderReward.count({ where: { orderId: card.order.id } })).toBe(0);
  });

  it('commits with the code, in either order inside the transaction', async () => {
    const first = await cardOrder();
    await db.$transaction(async (tx) => {
      await tx.voucher.create({ data: soldVoucher(first) });
      await deliver(tx, first);
    });
    const second = await cardOrder();
    await db.$transaction(async (tx) => {
      await deliver(tx, second);
      await tx.voucher.create({ data: soldVoucher(second) });
    });
    expect(await statusOf(first.order.id)).toBe('DELIVERED');
    expect(await statusOf(second.order.id)).toBe('DELIVERED');
  });

  it('is refused when the voucher is not SOLD, or belongs to another order', async () => {
    const card = await cardOrder();
    const other = await cardOrder();
    await db.voucher.create({ data: soldVoucher(other) });
    await db.voucher.create({ data: soldVoucher(card, { status: 'INVALID' }) });
    await expect(db.$transaction((tx) => deliver(tx, card))).rejects.toThrow(WITHOUT);
  });

  it('a delivered one whose code turns out bad can still be marked INVALID', async () => {
    const card = await deliveredCard();
    await db.voucher.update({ where: { orderId: card.order.id }, data: { status: 'INVALID' } });
    expect(await statusOf(card.order.id)).toBe('DELIVERED');
  });
});

describe('every other order is delivered as before', () => {
  it('a Stars order (no pack) needs no voucher', async () => {
    const { order } = await paidOrder('PROCESSING');
    const attempt = await addAttempt(order.id, 'SENDING');
    await db.$transaction((tx) => deliver(tx, { order, attempt }));
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });

  const OTHERS: readonly DeliveryType[] = ['TG_USERNAME', 'GAME_ID', 'STEAM_LOGIN', 'USERNAME'];
  it.each(OTHERS)('a %s order with a pack needs no voucher', async (deliveryType) => {
    const { order } = await processingOrderOf(deliveryType);
    const attempt = await addAttempt(order.id, 'SENDING');
    await db.$transaction((tx) => deliver(tx, { order, attempt }));
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });

  it('a VOUCHER order that was delivered without a voucher earlier is not looked at again', async () => {
    const { order } = await processingOrderOf('USERNAME');
    const attempt = await addAttempt(order.id, 'SENDING');
    await db.$transaction((tx) => deliver(tx, { order, attempt }));
    const where = { id: order.id };
    await db.product.update({ where: { id: order.productId }, data: { deliveryType: 'VOUCHER' } });
    await db.order.update({ where, data: { status: 'DELIVERED', statusReason: null } });
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });
});

describe('the production privileges (grants.sql)', () => {
  it('ggpin_fulfillment stores the code and delivers; it can not update or delete it', async () => {
    const card = await cardOrder();
    const sale = await asRole('fulfillment', async (tx) => {
      await tx.voucher.create({ data: soldVoucher(card) });
      await deliver(tx, card);
    });
    expect(failure(sale)).toBe('undefined');
    const { id } = await db.voucher.create({ data: soldVoucher(card) });
    for (const work of [
      (tx: Tx) => tx.$executeRaw`UPDATE "Voucher" SET "status" = 'INVALID' WHERE "id" = ${id}`,
      (tx: Tx) => tx.$executeRaw`DELETE FROM "Voucher" WHERE "id" = ${id}`,
    ]) {
      expect(failure(await asRole('fulfillment', work))).toContain('permission denied');
    }
  });

  it('ggpin_api reads, stamps revealedAt and status; it can not insert or touch the code', async () => {
    const { id } = (await deliveredCard()).voucher;
    const allowed = await asRole('api', async (tx) => {
      await tx.voucher.findUniqueOrThrow({ where: { id } });
      await tx.voucher.update({ where: { id }, data: { revealedAt: new Date() } });
      await tx.voucher.update({ where: { id }, data: { status: 'INVALID' } });
    });
    expect(failure(allowed)).toBe('undefined');
    const other = await cardOrder();
    const denied: readonly ((tx: Tx) => Promise<unknown>)[] = [
      (tx) => tx.voucher.create({ data: soldVoucher(other) }),
      (tx) => tx.$executeRaw`UPDATE "Voucher" SET "codeEnc" = 'x' WHERE "id" = ${id}`,
      (tx) => tx.$executeRaw`UPDATE "Voucher" SET "codeHash" = 'x' WHERE "id" = ${id}`,
      (tx) => tx.$executeRaw`UPDATE "Voucher" SET "orderId" = NULL WHERE "id" = ${id}`,
      (tx) => tx.$executeRaw`DELETE FROM "Voucher" WHERE "id" = ${id}`,
    ];
    for (const work of denied) {
      expect(failure(await asRole('api', work))).toMatch(/permission denied|P2010|denied access/);
    }
  });

  it('ggpin_api can not make a RESERVED row SOLD without the attempt that bought the code', async () => {
    const sell = (id: string) =>
      asRole('api', (tx) => tx.voucher.update({ where: { id }, data: { status: 'SOLD' } }));
    const card = await cardOrder();
    const unbought = await db.voucher.create({
      data: soldVoucher(card, { status: 'RESERVED', attemptId: null }),
    });
    expect(failure(await sell(unbought.id))).toContain('only with an order, its attempt');
    const bought = await db.voucher.create({
      data: soldVoucher(await cardOrder(), { status: 'RESERVED' }),
    });
    expect(failure(await sell(bought.id))).toBe('undefined');
  });

  it('ggpin_bankfeed sees nothing of it', async () => {
    const error = await asRole('bankfeed', (tx) => tx.$queryRaw`SELECT 1 FROM "Voucher" LIMIT 1`);
    expect(failure(error)).toContain('permission denied');
  });

  it('Stars are delivered between the migration and grants.sql, when the worker has no Voucher', async () => {
    const { order } = await paidOrder('PROCESSING');
    const attempt = await addAttempt(order.id, 'SENDING');
    const keep = (statement: string): boolean => !statement.includes('"Voucher"');
    const blind = await asRole(
      'fulfillment',
      (tx) => tx.$queryRaw`SELECT 1 FROM "Voucher" LIMIT 1`,
      keep,
    );
    expect(failure(blind)).toContain('permission denied');
    const error = await asRole('fulfillment', (tx) => deliver(tx, { order, attempt }), keep);
    expect(failure(error)).toBe('undefined');
  });
});
