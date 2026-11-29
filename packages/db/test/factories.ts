import type { Order, PaymentIntent, Prisma, Quote, User } from '../src/index';
import { db } from './client';

let counter = 0;
const next = (): number => ++counter;

export async function createUser(): Promise<User> {
  const n = next();
  return db.user.create({
    data: { telegramId: BigInt(1_000_000 + n), referralCode: `ref${n}-${Date.now()}` },
  });
}

/** The factory quote's priceTiyin. */
export const QUOTE_PRICE = 5_000_000n;

/** The factory code's tier: 5% (the largest a tier may give, PROMO_TOTAL_MAX_BPS), cap 10 000 so'm. */
const FACTORY_TIER = { bps: 500, priceCoins: 100n, maxDiscountTiyin: 1_000_000n } as const;

/**
 * The largest discount a factory code gives on a factory quote: min(cap, 5% of 50 000 so'm) =
 * 2 500 so'm (migration p10_promo_checks, Quote_discount_guard).
 */
export const FACTORY_MAX_DISCOUNT = 250_000n;

export async function createQuote(
  userId: string,
  overrides: Partial<Prisma.QuoteUncheckedCreateInput> = {},
): Promise<Quote> {
  const n = next();
  const category = await db.category.create({
    data: { slug: `cat-${n}`, nameUz: 'Kategoriya', nameRu: 'Категория' },
  });
  const product = await db.product.create({
    data: {
      slug: `prod-${n}`,
      categoryId: category.id,
      nameUz: 'Mahsulot',
      nameRu: 'Товар',
      imageUrl: 'https://example.test/p.png',
      deliveryType: 'TG_USERNAME',
      inputSchema: [],
    },
  });
  const fxRate = await db.fxRate.create({
    data: { pair: 'TON_UZS', rate: '30000.5', source: 'test' },
  });
  const costSnapshot = await db.costSnapshot.create({
    data: {
      productId: product.id,
      adapter: 'FRAGMENT',
      currency: 'TON',
      basisQuantity: 50,
      costMinor: 1_000_000_000n,
      source: 'test',
    },
  });
  return db.quote.create({
    data: {
      userId,
      productId: product.id,
      quantity: 50,
      recipient: { username: 'someone' },
      costCurrency: 'TON',
      costMinor: 1_000_000_000n,
      fxRateId: fxRate.id,
      costSnapshotId: costSnapshot.id,
      priceTiyin: QUOTE_PRICE,
      maxCostMinor: 1_100_000_000n,
      expiresAt: new Date(Date.now() + 600_000),
      ...overrides,
    },
  });
}

/**
 * A bought discount code of `userId`: the tier, the code (copying the tier's bps and cap) and its coin
 * SPEND in one transaction, as the purchase writes them (migration p10_promo_checks: the code commits
 * only with its SPEND).
 */
export async function createDiscountCode(
  userId: string,
  tierData: Partial<Prisma.DiscountTierUncheckedCreateInput> = {},
  expiresAt?: Date,
): Promise<{ readonly id: string }> {
  const n = next();
  return db.$transaction(async (tx) => {
    const tier = await tx.discountTier.create({
      data: { ...FACTORY_TIER, ...tierData },
    });
    const code = await tx.discountCode.create({
      data: {
        userId,
        tierId: tier.id,
        bps: tier.bps,
        maxDiscountTiyin: tier.maxDiscountTiyin,
        code: `DISC${n}-${Date.now()}`,
        expiresAt: expiresAt ?? new Date(Date.now() + tier.validDays * 86_400_000),
      },
    });
    await tx.coinEntry.create({
      data: {
        userId,
        kind: 'SPEND',
        coins: -tier.priceCoins,
        refType: 'DISCOUNT_CODE',
        refId: code.id,
      },
    });
    return code;
  });
}

export async function createOrder(
  user: User,
  idempotencyKey = `key-${next()}`,
  overrides: Partial<Prisma.OrderUncheckedCreateInput> = {},
  options: { readonly unguarded?: boolean } = {},
): Promise<Order> {
  // An order is created for its quote's recipient and providerRef (audit Y6): the quote gets the
  // providerRef the test asks the order for. An order with a discount needs a quote that carries a
  // discount code (audit Z4: no discount without a code), so the quote gets one.
  // Since phase 10 the quote also locks the discount amount (Quote.discountTiyin, migration
  // p10_promo_checks), bound to its code (1 .. FACTORY_MAX_DISCOUNT here), and the order uses the
  // quote's code in the same transaction. A discount the code cannot give is only meant for an
  // unguarded CHECK test of the order; its quote then has no code and a discount of 0.
  const discount = typeof overrides.discountTiyin === 'bigint' ? overrides.discountTiyin : 0n;
  const coded = discount > 0n && discount <= FACTORY_MAX_DISCOUNT;
  if (discount > FACTORY_MAX_DISCOUNT && options.unguarded !== true) {
    // A silently dropped discount would hide a wrong test value; only an unguarded test may ask for it.
    throw new Error(
      `createOrder: discount above FACTORY_MAX_DISCOUNT (${String(FACTORY_MAX_DISCOUNT)})`,
    );
  }
  const quote = await createQuote(user.id, {
    ...(overrides.providerRef === undefined ? {} : { providerRef: overrides.providerRef }),
    ...(coded
      ? { discountCodeId: (await createDiscountCode(user.id)).id, discountTiyin: discount }
      : {}),
  });
  const data: Prisma.OrderUncheckedCreateInput = {
    userId: user.id,
    quoteId: quote.id,
    productId: quote.productId,
    quantity: quote.quantity,
    recipient: { username: 'someone' },
    priceTiyin: quote.priceTiyin,
    costCurrency: quote.costCurrency,
    fxRateId: quote.fxRateId,
    costMinor: quote.costMinor,
    maxCostMinor: quote.maxCostMinor,
    status: 'PAID',
    idempotencyKey,
    requestHash: 'hash-a',
    ...overrides,
  };
  if (options.unguarded !== true) {
    // The order and its PURCHASE debit in one transaction, as the purchase writes them: the database
    // checks the pair at COMMIT (migration p5_order_purchase_ledger_check, D-60).
    return db.$transaction(async (tx) => {
      const order = await tx.order.create({ data });
      await tx.ledgerEntry.create({
        data: {
          userId: order.userId,
          kind: 'PURCHASE',
          amountTiyin: -(order.priceTiyin - order.discountTiyin),
          refType: 'ORDER',
          refId: order.id,
        },
      });
      if (quote.discountCodeId !== null) {
        await tx.discountCode.update({
          where: { id: quote.discountCodeId },
          data: { usedOrderId: order.id },
        });
      }
      return order;
    });
  }
  // For the CHECK tests of an order whose numbers differ from its quote's (audit Z4 refuses that
  // first), and for an order WITHOUT its PURCHASE debit (a state the database refuses, to prove the
  // @repo/db helpers refuse it too): the triggers are switched off for this one INSERT
  // (session_replication_role = replica, local to the transaction), so no debit is written or
  // demanded. The CHECK constraints stay on; foreign keys are triggers too and are off as well, so
  // never use this for a foreign-key test.
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
    return tx.order.create({ data });
  });
}

export async function createIntent(
  userId: string,
  idempotencyKey = `ik-${next()}`,
): Promise<PaymentIntent> {
  return db.paymentIntent.create({
    data: {
      userId,
      provider: 'CLICK',
      amountTiyin: 1_000_000n,
      purpose: 'TOPUP',
      idempotencyKey,
      requestHash: 'hash-a',
      expiresAt: new Date(Date.now() + 600_000),
    },
  });
}

type LoginRequestInput = Parameters<typeof db.loginRequest.create>[0]['data'];

/** A valid PENDING USER login request; override any column to build a case under test. */
export function loginRequestData(overrides: Partial<LoginRequestInput> = {}): LoginRequestInput {
  return {
    nonce: `nonce-${next()}-${Date.now()}`,
    kind: 'USER',
    status: 'PENDING',
    expiresAt: new Date(Date.now() + 600_000),
    ...overrides,
  };
}
