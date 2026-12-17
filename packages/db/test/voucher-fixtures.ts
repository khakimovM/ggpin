import { randomBytes } from 'node:crypto';
import type { DeliveryType, Prisma, Tx } from '../src/index';
import { VoucherEncKeys, VoucherHashKey, sealVoucherCode } from '../src/index';
import { grantDeliveryRewards } from '../src/rewards/delivery-rewards';
import { db } from './client';
import { createUser } from './factories';
import { addAttempt, bypassingGuards, orderIn } from './order-fixtures';

// Gift-card orders and codes for the D-115 tests. The keys are made anew for every run.

export const VOUCHER_KEYS = {
  enc: VoucherEncKeys.parse(`1:${randomBytes(32).toString('base64')}`),
  hash: VoucherHashKey.parse(randomBytes(32).toString('base64')),
};

let counter = 0;
/** A fake card code, different on every call. */
export const fakeCode = (): string => `FAKE-CARD-${String(++counter).padStart(6, '0')}`;

/**
 * A PROCESSING order whose product is delivered as `deliveryType` and whose pack is `skuId`. The
 * factory's product is a username product without a pack and an order never changes its pack, so both
 * are set with the guards off; everything after that runs with them on.
 */
export async function processingOrderOf(deliveryType: DeliveryType) {
  const order = await orderIn(await createUser(), 'PROCESSING');
  const skuId = await bypassingGuards(async (tx) => {
    await tx.product.update({ where: { id: order.productId }, data: { deliveryType } });
    const sku = await tx.sku.create({
      data: { productId: order.productId, labelUz: 'a', labelRu: 'b', quantity: 1, markupBps: 0 },
    });
    await tx.quote.update({ where: { id: order.quoteId }, data: { skuId: sku.id } });
    await tx.order.update({ where: { id: order.id }, data: { skuId: sku.id } });
    return sku.id;
  });
  return { order, skuId };
}

/** The same, with the attempt (SENDING) that buys the code. */
export async function cardOrder() {
  const base = await processingOrderOf('VOUCHER');
  return { ...base, attempt: await addAttempt(base.order.id, 'SENDING') };
}
export type CardOrder = Awaited<ReturnType<typeof cardOrder>>;

/** The row the worker writes for a code it bought for this order. */
export function soldVoucher(
  { order, skuId, attempt }: CardOrder,
  overrides: Partial<Prisma.VoucherUncheckedCreateInput> = {},
  code = fakeCode(),
): Prisma.VoucherUncheckedCreateInput {
  return {
    skuId,
    orderId: order.id,
    attemptId: attempt.id,
    status: 'SOLD',
    costMicroUsdt: 5_000_000n,
    ...sealVoucherCode(VOUCHER_KEYS, { orderId: order.id, code }),
    ...overrides,
  };
}

/** The worker's delivery of a PROCESSING order with its SENDING attempt, in the caller's transaction. */
export async function deliver(tx: Tx, { order, attempt }: Pick<CardOrder, 'order' | 'attempt'>) {
  await tx.fulfillmentAttempt.update({ where: { id: attempt.id }, data: { status: 'CONFIRMED' } });
  await tx.order.update({ where: { id: order.id }, data: { status: 'DELIVERED' } });
  await grantDeliveryRewards(tx, order.id);
}

/** A delivered card order and its stored code. */
export async function deliveredCard() {
  const card = await cardOrder();
  const voucher = await db.$transaction(async (tx) => {
    const row = await tx.voucher.create({ data: soldVoucher(card) });
    await deliver(tx, card);
    return row;
  });
  return { ...card, voucher };
}
