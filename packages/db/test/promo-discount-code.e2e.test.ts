import { describe, expect, it } from 'vitest';
import type { Prisma } from '../src/index';
import { expectCheck, expectGuard } from './check-helpers';
import { db } from './client';
import { createOrder, createQuote, createUser } from './factories';
import { orderIn } from './order-fixtures';
import {
  boughtCode,
  codeOfOrder,
  discountedOrder,
  orderFromQuote,
  refundDelivered,
  refusedAtCommit,
} from './promo-fixtures';

// Phase 10 S2 (migration p10_promo_checks, D-72 (5), (8)): discount tiers and codes. A code copies its
// tier, is bought with coins in the same transaction, never changes except usedOrderId, and
// usedOrderId only goes NULL -> an order, or back to NULL for a REFUNDED order that was never
// DELIVERED.

const DISCOUNT = 250_000n;

describe('DiscountTier and DiscountCode: a positive cap (never NULL), a validity of 1..365 days', () => {
  it('defaults to 30 days; refuses a zero or negative cap and validDays outside 1..365', async () => {
    const tier = await db.discountTier.create({
      data: { bps: 20, priceCoins: 15n, maxDiscountTiyin: 200_000n },
    });
    expect([tier.validDays, tier.maxDiscountTiyin]).toEqual([30, 200_000n]);
    await db.discountTier.create({
      data: { bps: 20, priceCoins: 15n, maxDiscountTiyin: 1n, validDays: 1 },
    });
    await db.discountTier.create({
      data: { bps: 20, priceCoins: 15n, maxDiscountTiyin: 1n, validDays: 365 },
    });
    for (const data of [
      { maxDiscountTiyin: 0n },
      { maxDiscountTiyin: -1n },
      { validDays: 0 },
      { validDays: 366 },
    ]) {
      await expectCheck(
        db.discountTier.create({
          data: { bps: 20, priceCoins: 15n, maxDiscountTiyin: 1n, ...data },
        }),
        'DiscountTier_promo_check',
      );
    }
  });

  it('a NULL cap is refused on both tables (NOT NULL, the S0 contract: every tier has a cap)', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id);
    const NULL_CAP = /null value in column "maxDiscountTiyin"/;
    await expect(
      db.$executeRaw`INSERT INTO "DiscountTier" ("id", "bps", "priceCoins", "maxDiscountTiyin", "updatedAt")
        VALUES ('t-null', 20, 15, NULL, now())`,
    ).rejects.toThrow(NULL_CAP);
    // A code's BEFORE INSERT guard runs before NOT NULL, so a NULL cap is refused as "not its tier's";
    // the column itself is NOT NULL as well (the catalog below).
    await expect(
      db.$executeRaw`INSERT INTO "DiscountCode" ("id", "userId", "tierId", "bps", "maxDiscountTiyin", "code", "updatedAt")
        VALUES ('c-null', ${user.id}, ${code.tierId}, ${code.bps}, NULL, 'NULLCAP', now())`,
    ).rejects.toThrow('must copy its tier');
    const columns = await db.$queryRaw<{ table_name: string; is_nullable: string }[]>`
      SELECT table_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'maxDiscountTiyin' ORDER BY table_name`;
    expect(columns).toEqual([
      { table_name: 'DiscountCode', is_nullable: 'NO' },
      { table_name: 'DiscountTier', is_nullable: 'NO' },
    ]);
  });

  it('a code keeps its own positive-cap CHECK (a second line behind "copies its tier")', async () => {
    const [row] = await db.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname = 'DiscountCode_max_discount_check'`;
    expect(row?.def).toBe('CHECK (("maxDiscountTiyin" > 0))');
  });
});

/** A code INSERT for `tier`, with an optional SPEND, in one transaction. */
async function buy(
  userId: string,
  code: Partial<Prisma.DiscountCodeUncheckedCreateInput>,
  spend: { coins?: bigint; userId?: string; refType?: string } | null,
) {
  const tier = await db.discountTier.create({
    data: { bps: 100, priceCoins: 70n, maxDiscountTiyin: 1_000_000n },
  });
  return db.$transaction(async (tx) => {
    const row = await tx.discountCode.create({
      data: {
        userId,
        tierId: tier.id,
        bps: 100,
        maxDiscountTiyin: 1_000_000n,
        code: `BUY-${tier.id}`,
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
        ...code,
      },
    });
    if (spend !== null) {
      await tx.coinEntry.create({
        data: {
          userId: spend.userId ?? userId,
          kind: 'SPEND',
          coins: spend.coins ?? -70n,
          refType: spend.refType ?? 'DISCOUNT_CODE',
          refId: row.id,
        },
      });
    }
    return row;
  });
}

describe('DiscountCode INSERT: copies its tier, born unused, paid with coins', () => {
  it('a code with its exact SPEND commits', async () => {
    const user = await createUser();
    const code = await buy(user.id, {}, {});
    expect([code.bps, code.maxDiscountTiyin, code.usedOrderId]).toEqual([100, 1_000_000n, null]);
  });

  it('another bps or cap than the tier’s is refused at once', async () => {
    const user = await createUser();
    for (const data of [
      { bps: 99 },
      { maxDiscountTiyin: 999_999n },
      { maxDiscountTiyin: 1_000_001n },
    ]) {
      await expectGuard(buy(user.id, data, {}), 'must copy its tier');
    }
  });

  it('a code born used is refused', async () => {
    const user = await createUser();
    const order = await createOrder(user);
    await expectGuard(buy(user.id, { usedOrderId: order.id }, {}), 'is created unused');
  });

  it('without its SPEND, or with a SPEND of another amount, user or refType, nothing commits', async () => {
    const user = await createUser();
    const other = await createUser();
    const SPEND = 'without its coin SPEND';
    await refusedAtCommit(buy(user.id, {}, null), SPEND);
    await refusedAtCommit(buy(user.id, {}, { coins: -69n }), SPEND);
    await refusedAtCommit(buy(user.id, {}, { coins: -71n }), SPEND);
    // Somebody else's SPEND also fails CoinEntry_spend_check (not the price of their own code); both
    // deferred checks run at COMMIT, either may report first.
    await refusedAtCommit(
      buy(user.id, {}, { userId: other.id }),
      /without its coin SPEND|not the price of a discount code of its own user/,
    );
    // A SPEND under another refType is refused at once by CoinEntry_ref_type_check (review round).
    await expectCheck(buy(user.id, {}, { refType: 'ORDER' }), 'CoinEntry_ref_type_check');
    expect(await db.discountCode.count()).toBe(0);
  });
});

describe('DiscountCode: fixed after INSERT, never deleted', () => {
  it('every column but usedOrderId is immutable (GG001), field by field', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id);
    const other = await boughtCode((await createUser()).id);
    const changes: Prisma.DiscountCodeUncheckedUpdateInput[] = [
      { id: 'another-id' },
      { userId: other.userId },
      { tierId: other.tierId },
      { bps: code.bps + 1 },
      { maxDiscountTiyin: 1n },
      { code: 'ANOTHER' },
      { expiresAt: new Date('2030-01-01T00:00:00.000Z') },
      { createdAt: new Date(0) },
    ];
    for (const data of changes) {
      await expectGuard(db.discountCode.update({ where: { id: code.id }, data }), 'immutable');
    }
  });

  it('is never deleted', async () => {
    const code = await boughtCode((await createUser()).id);
    await expectGuard(db.discountCode.delete({ where: { id: code.id } }), 'never deleted');
  });
});

describe('DiscountCode.usedOrderId: NULL -> its order once', () => {
  it('only an order of the code owner made from a quote of this code', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id);
    const plainOrder = await createOrder(user); // a quote without this code
    const strangersOrder = await createOrder(await createUser());
    for (const usedOrderId of [plainOrder.id, strangersOrder.id]) {
      await expectGuard(
        db.discountCode.update({ where: { id: code.id }, data: { usedOrderId } }),
        'usedOrderId must be a PAID order of the code owner',
      );
    }
  });

  it('never moves from one order to another', async () => {
    const user = await createUser();
    const order = await discountedOrder(user, DISCOUNT);
    const code = await codeOfOrder(order);
    expect(code.usedOrderId).toBe(order.id);
    const another = await discountedOrder(user, DISCOUNT);
    await expectGuard(
      db.discountCode.update({ where: { id: code.id }, data: { usedOrderId: another.id } }),
      'never moves from one order to another',
    );
  });
});

describe('DiscountCode.usedOrderId back to NULL only for a REFUNDED, never DELIVERED order (D-72 (8))', () => {
  const GIVEN_BACK = 'given back only for a REFUNDED order that was never DELIVERED';
  const release = (codeId: string) =>
    db.discountCode.update({ where: { id: codeId }, data: { usedOrderId: null } });

  it('PAID, QUEUED, PROCESSING and FAILED keep the code', async () => {
    const user = await createUser();
    const order = await discountedOrder(user, DISCOUNT);
    const code = await codeOfOrder(order);
    await expectGuard(release(code.id), GIVEN_BACK);
    for (const status of ['QUEUED', 'PROCESSING'] as const) {
      await db.order.update({ where: { id: order.id }, data: { status } });
      await expectGuard(release(code.id), GIVEN_BACK);
    }
    const failed = await orderIn(user, 'FAILED', { discountTiyin: DISCOUNT });
    await expectGuard(release((await codeOfOrder(failed)).id), GIVEN_BACK);
  });

  it('FAILED -> REFUNDED gives it back, and the code can then be used again', async () => {
    const user = await createUser();
    const refunded = await orderIn(user, 'REFUNDED', { discountTiyin: DISCOUNT });
    expect(refunded.deliveredAt).toBeNull();
    const code = await codeOfOrder(refunded);
    await release(code.id);
    expect((await db.discountCode.findUniqueOrThrow({ where: { id: code.id } })).usedOrderId).toBe(
      null,
    );
  });

  it('a DELIVERED -> REFUNDED order keeps its code; deliveredAt survives the refund', async () => {
    const user = await createUser();
    const delivered = await orderIn(user, 'DELIVERED', { discountTiyin: DISCOUNT });
    expect(delivered.deliveredAt).not.toBeNull();
    await refundDelivered(delivered);
    const after = await db.order.findUniqueOrThrow({ where: { id: delivered.id } });
    expect(after.status).toBe('REFUNDED');
    expect(after.deliveredAt).toEqual(delivered.deliveredAt);
    // deliveredAt cannot be cleared to fake "never delivered" (Order_status_guard, migration 10).
    await expectGuard(
      db.order.update({ where: { id: delivered.id }, data: { deliveredAt: null } }),
      'deliveredAt is set only by the move to DELIVERED',
    );
    await expectGuard(release((await codeOfOrder(delivered)).id), GIVEN_BACK);
  });

  it('after the refund of a never delivered order, a new order of a new quote may use the code', async () => {
    const user = await createUser();
    const refunded = await orderIn(user, 'REFUNDED', { discountTiyin: DISCOUNT });
    const code = await codeOfOrder(refunded);
    await release(code.id);
    // The refunded order cannot take it back: only a PAID order marks a code.
    await expectGuard(
      db.discountCode.update({ where: { id: code.id }, data: { usedOrderId: refunded.id } }),
      'usedOrderId must be a PAID order of the code owner',
    );
    const quote = await createQuote(user.id, { discountCodeId: code.id, discountTiyin: DISCOUNT });
    const order = await orderFromQuote(quote);
    const used = await db.discountCode.findUniqueOrThrow({ where: { id: code.id } });
    expect(used.usedOrderId).toBe(order.id);
  });
});
