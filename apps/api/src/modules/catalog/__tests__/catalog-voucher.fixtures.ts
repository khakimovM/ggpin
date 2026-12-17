import { randomBytes } from 'node:crypto';
import {
  VoucherEncKeys,
  VoucherHashKey,
  sealVoucherCode,
  transitionOrder,
  type PrismaClient,
} from '@repo/db';
import {
  fixtureCatalog,
  fixtureQuote,
  moveOrder,
  paidOrder,
} from '../../admin/__tests__/admin-fixture-orders';
import { nextTestTelegramId } from '../../../config/__tests__/test-telegram-id';

// The gift-card codes of the catalog e2e: what its stock counts (AVAILABLE) and what it must not.

/**
 * Stock rows without an order. The database creates no such row since migration voucher_base (D-115),
 * but one that is older stays and the catalog still counts it, so they are written with the triggers
 * off (test role only, like packages/db/test/order-fixtures.ts bypassingGuards).
 */
export async function oldStockVouchers(
  db: PrismaClient,
  skuId: string,
  statuses: readonly ('AVAILABLE' | 'RESERVED')[],
): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    await tx.voucher.createMany({
      data: statuses.map((status) => ({
        skuId,
        status,
        codeEnc: `enc-${randomBytes(8).toString('hex')}`,
        codeHash: `hash-${randomBytes(8).toString('hex')}`,
        costMicroUsdt: 1_000_000n,
      })),
    });
  });
}

/** A code bought for a customer, along the legal path: a DELIVERED order with its SOLD voucher. */
export async function soldVoucher(
  db: PrismaClient,
  pack: { readonly productId: string; readonly skuId: string },
): Promise<void> {
  const user = await db.user.create({
    data: {
      telegramId: BigInt(nextTestTelegramId()),
      referralCode: `cv${randomBytes(6).toString('hex')}`,
    },
  });
  const catalog = { ...(await fixtureCatalog(db, 'cat-')), ...pack };
  const quote = await fixtureQuote(db, catalog, user.id, {
    priceTiyin: 2_000_000n,
    recipient: { username: 'someone' },
  });
  const { id: orderId } = await paidOrder(db, quote, 'cat-');
  await moveOrder(db, orderId, 'PROCESSING');
  const keys = {
    enc: VoucherEncKeys.parse(`1:${randomBytes(32).toString('base64')}`),
    hash: VoucherHashKey.parse(randomBytes(32).toString('base64')),
  };
  await db.$transaction(async (tx) => {
    const { id: attemptId } = await tx.fulfillmentAttempt.create({
      data: {
        orderId,
        attemptNo: 1,
        adapter: 'BUYPIN',
        status: 'SENDING',
        request: {},
        externalRef: `e2e-ref-${randomBytes(6).toString('hex')}`,
      },
      select: { id: true },
    });
    await tx.voucher.create({
      data: {
        skuId: pack.skuId,
        orderId,
        attemptId,
        status: 'SOLD',
        costMicroUsdt: 1_000_000n,
        ...sealVoucherCode(keys, { orderId, code: `FAKE-${randomBytes(8).toString('hex')}` }),
      },
    });
    await tx.fulfillmentAttempt.update({
      where: { id: attemptId },
      data: { status: 'CONFIRMED' },
    });
    await transitionOrder(tx, { orderId, from: 'PROCESSING', to: 'DELIVERED', actor: 'system' });
  });
}
