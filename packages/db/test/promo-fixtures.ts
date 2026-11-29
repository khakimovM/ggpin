import type { BonusCode, DiscountCode, Order, Prisma, Quote, Tx, User } from '../src/index';
import { db } from './client';
import { createDiscountCode, createOrder } from './factories';
import { createAdmin } from './order-admins';
import { uniqueHash } from './order-fixtures';

// Shared by the promo guard e2e files (phase 10 S2, migration p10_promo_checks).

let seq = 0;
const next = (): number => ++seq;

/** A refusal at the COMMIT of an interactive transaction carries the guard's message only. */
export const refusedAtCommit = async (promise: Promise<unknown>, fragment: string | RegExp) => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof Error)) throw new Error(`expected a refusal matching ${String(fragment)}`);
  if (
    typeof fragment === 'string' ? !error.message.includes(fragment) : !fragment.test(error.message)
  ) {
    throw new Error(`refusal "${error.message}" does not match ${String(fragment)}`);
  }
};

/** A bought code (tier + code + SPEND, factories.createDiscountCode) as its full row. */
export async function boughtCode(
  userId: string,
  tierData: Parameters<typeof createDiscountCode>[1] = {},
  expiresAt?: Date,
): Promise<DiscountCode> {
  const { id } = await createDiscountCode(userId, tierData, expiresAt);
  return db.discountCode.findUniqueOrThrow({ where: { id } });
}

/** The code an order with a discount used (createOrder marks its quote's code). */
export async function codeOfOrder(order: Order): Promise<DiscountCode> {
  const quote = await db.quote.findUniqueOrThrow({ where: { id: order.quoteId } });
  if (quote.discountCodeId === null) throw new Error('the order has no discount code');
  return db.discountCode.findUniqueOrThrow({ where: { id: quote.discountCodeId } });
}

/** A discounted PAID order of `user` that uses its quote's code. */
export const discountedOrder = (user: User, discountTiyin = 250_000n) =>
  createOrder(user, undefined, { discountTiyin });

/** status REFUNDED + its REFUND entry in one transaction; the admin path also writes its audit row. */
function refund(order: Order, byAdmin: boolean) {
  return db.$transaction(async (tx) => {
    await tx.order.update({ where: { id: order.id }, data: { status: 'REFUNDED' } });
    if (byAdmin) {
      // A full admin refund of a delivered order carries its AuditLog row in the same transaction
      // (p11 ledger_links checks it at the merge).
      await tx.auditLog.create({
        data: {
          actorType: 'ADMIN',
          actorId: 'test-owner',
          action: 'ORDER_REFUND',
          targetType: 'Order',
          targetId: order.id,
          reason: 'test refund',
        },
      });
    }
    await tx.ledgerEntry.create({
      data: {
        userId: order.userId,
        kind: 'REFUND',
        amountTiyin: order.priceTiyin - order.discountTiyin,
        refType: 'ORDER',
        refId: order.id,
      },
    });
  });
}

/** DELIVERED -> REFUNDED with its REFUND entry and AuditLog(ORDER_REFUND) (a full admin refund). */
export const refundDelivered = (order: Order) => refund(order, true);

/** FAILED or CANCELLED -> REFUNDED with its REFUND entry (the automatic refund, no admin). */
export const refundAutomatic = (order: Order) => refund(order, false);

/** The DB clock (UTC), the one the guards compare against. */
export async function dbNow(): Promise<Date> {
  const [row] = await db.$queryRaw<
    { now: Date }[]
  >`SELECT timezone('UTC', clock_timestamp()) AS now`;
  if (row === undefined) throw new Error('no DB clock');
  return row.now;
}

/**
 * A bought code that has expired by the DB clock, built without switching any guard off: it is
 * bought with a validity of two seconds, then the test waits until the DB clock is five seconds past
 * it, so a later backward step of the WSL/Docker clock (about -3.2 s) still leaves it expired.
 */
export async function expiredCode(userId: string): Promise<DiscountCode> {
  const code = await boughtCode(userId, {}, new Date((await dbNow()).getTime() + 2_000));
  while ((await dbNow()).getTime() <= code.expiresAt.getTime() + 5_000) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return code;
}

export type BonusKind = 'WALLET_TIYIN' | 'COINS';

/**
 * A bonus code of each reward type (5 000 so'm or 7 coins). requiresPurchase is off unless asked for,
 * so the redemption tests need no delivered order; the requiresPurchase guard has its own tests.
 */
export async function bonusCode(
  rewardType: BonusKind,
  maxUses = 10,
  requiresPurchase = false,
): Promise<BonusCode> {
  const admin = await createAdmin();
  const n = next();
  return db.bonusCode.create({
    data: {
      codeHash: `hash-${String(n)}`,
      rewardType,
      ...(rewardType === 'WALLET_TIYIN' ? { rewardTiyin: 500_000n } : { rewardCoins: 7n }),
      maxUses,
      hint: 'XY',
      label: `campaign ${String(n)}`,
      requiresPurchase,
      createdById: admin.id,
    },
  });
}

/** The reward entry of a redemption, as the redeem transaction writes it. */
export function rewardEntry(
  tx: Tx,
  code: BonusCode,
  redemption: { readonly id: string; readonly userId: string },
) {
  if (code.rewardType === 'WALLET_TIYIN') {
    return tx.ledgerEntry.create({
      data: {
        userId: redemption.userId,
        kind: 'BONUS_CODE',
        amountTiyin: code.rewardTiyin ?? 0n,
        refType: 'BONUS',
        refId: redemption.id,
      },
    });
  }
  return tx.coinEntry.create({
    data: {
      userId: redemption.userId,
      kind: 'EARN',
      coins: code.rewardCoins ?? 0n,
      refType: 'BONUS',
      refId: redemption.id,
    },
  });
}

/** One use of `code`: usedCount + 1 (the row lock comes first, as the S7 service will do it). */
export const countUse = (tx: Tx, code: BonusCode) =>
  tx.bonusCode.update({ where: { id: code.id }, data: { usedCount: { increment: 1 } } });

/** A redemption with its count and its reward in one transaction (what the S7 service will write). */
export function redeem(code: BonusCode, userId: string) {
  return db.$transaction(async (tx) => {
    await countUse(tx, code);
    const redemption = await tx.bonusRedemption.create({ data: { codeId: code.id, userId } });
    await rewardEntry(tx, code, redemption);
    return redemption;
  });
}

/** Order(PAID) + PURCHASE (+ the code marked used when `useCode`) for `quote`, in one transaction. */
export const orderFromQuote = (
  quote: Quote,
  overrides: Partial<Prisma.OrderUncheckedCreateInput> = {},
  useCode = true,
) =>
  db.$transaction(async (tx) => {
    const order = await tx.order.create({
      data: {
        userId: quote.userId,
        quoteId: quote.id,
        productId: quote.productId,
        quantity: quote.quantity,
        recipient: quote.recipient ?? {},
        priceTiyin: quote.priceTiyin,
        discountTiyin: quote.discountTiyin,
        costCurrency: quote.costCurrency,
        fxRateId: quote.fxRateId,
        costMinor: quote.costMinor,
        maxCostMinor: quote.maxCostMinor,
        status: 'PAID',
        idempotencyKey: `promo-${uniqueHash()}`,
        requestHash: 'h',
        ...overrides,
      },
    });
    await tx.ledgerEntry.create({
      data: {
        userId: order.userId,
        kind: 'PURCHASE',
        amountTiyin: -(order.priceTiyin - order.discountTiyin),
        refType: 'ORDER',
        refId: order.id,
      },
    });
    if (useCode && quote.discountCodeId !== null) {
      await tx.discountCode.update({
        where: { id: quote.discountCodeId },
        data: { usedOrderId: order.id },
      });
    }
    return order;
  });
