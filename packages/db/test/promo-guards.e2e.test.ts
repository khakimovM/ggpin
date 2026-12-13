import { isLedgerAmountAllowed } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { expectCheck, expectGuard, expectPrismaCode } from './check-helpers';
import { db } from './client';
import {
  FACTORY_MAX_DISCOUNT,
  QUOTE_PRICE,
  createOrder,
  createQuote,
  createUser,
} from './factories';
import {
  bonusCode,
  boughtCode,
  codeOfOrder,
  discountedOrder,
  expiredCode,
  orderFromQuote,
  redeem,
  refusedAtCommit,
} from './promo-fixtures';
import { decidedOrder } from './reward-decision';

// Phase 10 S2 (migration p10_promo_checks, D-72): the ledger kind BONUS_CODE, the discount a quote
// locks and the order that must carry it, the write-once inviter, OrderReward and Broadcast. Every
// guard has an accepted and a refused case. Discount codes and bonus codes have their own files.

const MUST = 'must equal its quote';
const DISCOUNT = 250_000n;

describe('LedgerEntry: BONUS_CODE is a credit', () => {
  it('a positive BONUS_CODE commits with its redemption; 0 and a debit are refused by the sign CHECK', async () => {
    const user = await createUser();
    const code = await bonusCode('WALLET_TIYIN');
    const redemption = await redeem(code, user.id);
    const entry = await db.ledgerEntry.findFirstOrThrow({ where: { refId: redemption.id } });
    expect([entry.kind, entry.amountTiyin, entry.refType]).toEqual([
      'BONUS_CODE',
      500_000n,
      'BONUS',
    ]);
    for (const amountTiyin of [0n, -1n]) {
      await expectCheck(
        db.ledgerEntry.create({
          data: { userId: user.id, kind: 'BONUS_CODE', amountTiyin, refType: 'BONUS', refId: 'x' },
        }),
        'LedgerEntry_amount_sign_check',
      );
    }
    // The shared mirror of the CHECK says the same (wallet.test.ts holds the whole table).
    expect([1n, 0n, -1n].map((a) => isLedgerAmountAllowed('BONUS_CODE', a))).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe('Quote.discountTiyin: 0 without a code, below the price, immutable', () => {
  it('a discount needs a code; with a code it is 1 .. min(cap, price x bps), rounded down', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id); // 5%, cap 10 000 so'm: min = 2 500 so'm on 50 000
    await createQuote(user.id, { discountCodeId: code.id, discountTiyin: FACTORY_MAX_DISCOUNT });
    await createQuote(user.id, { discountCodeId: code.id, discountTiyin: 1n });
    const plain = await createQuote(user.id);
    expect(plain.discountTiyin).toBe(0n);
    await expectCheck(createQuote(user.id, { discountTiyin: 1n }), 'Quote_discount_check');
    const BOUND = 'discountTiyin must be 1 .. min';
    for (const discountTiyin of [0n, -1n, FACTORY_MAX_DISCOUNT + 1n, QUOTE_PRICE]) {
      await expectGuard(createQuote(user.id, { discountCodeId: code.id, discountTiyin }), BOUND);
    }
    // The cap binds when it is below the percentage: 3% of 50 000 so'm = 1 500 so'm, cap 1 000 so'm.
    const capped = await boughtCode(user.id, { bps: 300, maxDiscountTiyin: 100_000n });
    await createQuote(user.id, { discountCodeId: capped.id, discountTiyin: 100_000n });
    await expectGuard(
      createQuote(user.id, { discountCodeId: capped.id, discountTiyin: 100_001n }),
      BOUND,
    );
    // Rounded down: 0.01% of 5 000 099 tiyin is 500.0099 tiyin -> at most 500.
    const tiny = await boughtCode(user.id, { bps: 1 });
    const odd = { discountCodeId: tiny.id, priceTiyin: 5_000_099n };
    await createQuote(user.id, { ...odd, discountTiyin: 500n });
    await expectGuard(createQuote(user.id, { ...odd, discountTiyin: 501n }), BOUND);
  });

  it('the code must be the quote owner’s, unused and unexpired when the quote is made', async () => {
    const owner = await createUser();
    const thief = await createUser();
    const NOT_USABLE = 'must be an unused, unexpired code of the quote';
    const code = await boughtCode(owner.id);
    await expectGuard(
      createQuote(thief.id, { discountCodeId: code.id, discountTiyin: DISCOUNT }),
      NOT_USABLE,
    );
    const used = await codeOfOrder(await discountedOrder(owner));
    await expectGuard(
      createQuote(owner.id, { discountCodeId: used.id, discountTiyin: DISCOUNT }),
      NOT_USABLE,
    );
    const expired = await expiredCode(owner.id);
    await expectGuard(
      createQuote(owner.id, { discountCodeId: expired.id, discountTiyin: DISCOUNT }),
      NOT_USABLE,
    );
  });

  it('the locked discount never changes (GG001)', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id);
    const quote = await createQuote(user.id, { discountCodeId: code.id, discountTiyin: DISCOUNT });
    for (const discountTiyin of [DISCOUNT + 1n, 0n]) {
      await expectGuard(
        db.quote.update({ where: { id: quote.id }, data: { discountTiyin } }),
        'immutable',
      );
    }
  });
});

describe('Order: the discount is exactly the quote’s, from a code of the order’s own user', () => {
  it('the order carries exactly the quote’s discount (no more, no less, not 0)', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id);
    const quote = await createQuote(user.id, { discountCodeId: code.id, discountTiyin: DISCOUNT });
    for (const discountTiyin of [DISCOUNT + 1n, DISCOUNT - 1n, 0n]) {
      await expectGuard(orderFromQuote(quote, { discountTiyin }), MUST);
    }
    expect(await db.order.count({ where: { quoteId: quote.id } })).toBe(0);
    const order = await orderFromQuote(quote);
    expect(order.discountTiyin).toBe(DISCOUNT);
  });

  it('a coded order commits only when it marks the code used (deferred)', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id);
    const quote = await createQuote(user.id, { discountCodeId: code.id, discountTiyin: DISCOUNT });
    await refusedAtCommit(orderFromQuote(quote, {}, false), 'the code is not marked used by it');
    expect(await db.order.count({ where: { quoteId: quote.id } })).toBe(0);
    const order = await orderFromQuote(quote);
    const used = await db.discountCode.findUniqueOrThrow({ where: { id: code.id } });
    expect(used.usedOrderId).toBe(order.id);
  });

  it('an order without a code keeps discount 0', async () => {
    const quote = await createQuote((await createUser()).id);
    await expectGuard(orderFromQuote(quote, { discountTiyin: 1n }), MUST);
    expect((await orderFromQuote(quote)).discountTiyin).toBe(0n);
  });
});

describe('User.referredById is written once', () => {
  it('NULL -> an inviter once; never changed or cleared afterwards', async () => {
    const [user, a, b] = [await createUser(), await createUser(), await createUser()];
    await db.user.update({ where: { id: user.id }, data: { referredById: a.id } });
    for (const referredById of [b.id, null]) {
      await expectGuard(
        db.user.update({ where: { id: user.id }, data: { referredById } }),
        'referredById is written once',
      );
    }
    // The same value is no change; other columns stay writable.
    await db.user.update({ where: { id: user.id }, data: { referredById: a.id, locale: 'ru' } });
    const row = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect([row.referredById, row.locale, row.marketingOptOut]).toEqual([a.id, 'ru', false]);
  });
});

describe('OrderReward: sane numbers, one per order, append-only', () => {
  const reward = (orderId: string, buyerId: string, data: Record<string, unknown> = {}) =>
    db.orderReward.create({
      data: {
        orderId,
        buyerId,
        referralBps: 100,
        referralTiyin: 0n,
        cashbackBps: 50,
        cashbackCoins: 1n,
        coinUnitTiyin: 10_000n,
        ...data,
      },
    });

  it('accepts a decision and refuses broken numbers', async () => {
    const buyer = await createUser();
    const inviter = await createUser();
    const bad: Record<string, unknown>[] = [
      { referralBps: -1 },
      { referralBps: 10_001 },
      { cashbackBps: -1 },
      { cashbackBps: 10_001 },
      { referrerId: inviter.id, referralTiyin: -1n },
      { cashbackCoins: -1n },
      { referrerId: buyer.id }, // the buyer is not their own inviter
      { referralTiyin: 100n }, // a bonus without an inviter
    ];
    for (const data of bad) {
      const order = await createOrder(buyer);
      await expectCheck(reward(order.id, buyer.id, data), 'OrderReward_values_check');
    }
    // Accepted only as the decision of a delivery (migration p10_rewards_guard, phase 10 S3): the
    // order DELIVERED, the inviter the buyer's own, the granted bonus and coins as entries.
    const invited = await createUser();
    await db.user.update({ where: { id: invited.id }, data: { referredById: inviter.id } });
    const { order } = await decidedOrder(
      { referrerId: inviter.id, referralTiyin: 5_000n, cashbackCoins: 1n, skipReason: null },
      invited,
    );
    await decidedOrder({ skipReason: 'NO_REFERRER' }, buyer);
    await expectPrismaCode(reward(order.id, invited.id), 'P2002');
  });

  it('is never updated or deleted (GG001)', async () => {
    const { reward: row } = await decidedOrder({ cashbackCoins: 1n });
    await expectGuard(
      db.orderReward.update({ where: { id: row.id }, data: { cashbackCoins: 2n } }),
      'append-only',
    );
    await expectGuard(db.orderReward.delete({ where: { id: row.id } }), 'append-only');
  });
});

describe('Broadcast: a known status', () => {
  it('DRAFT, SENDING, DONE and CANCELLED only; the new counters start at 0', async () => {
    const admin = await db.adminUser.create({
      data: { telegramId: 77n, name: 'o', role: 'OWNER' },
    });
    const base = { textUz: 'a', textRu: 'b', audience: {}, createdById: admin.id };
    // Broadcast_values_check (D-106): SENDING/DONE carry startedAt, DONE/CANCELLED finishedAt.
    const at = new Date();
    const times: Record<string, { startedAt?: Date; finishedAt?: Date }> = {
      DRAFT: {},
      SENDING: { startedAt: at },
      DONE: { startedAt: at, finishedAt: at },
      CANCELLED: { finishedAt: at },
    };
    for (const status of ['DRAFT', 'SENDING', 'DONE', 'CANCELLED']) {
      const row = await db.broadcast.create({ data: { ...base, ...times[status], status } });
      expect([row.blockedCount, row.cursorUserId, row.testSentAt]).toEqual([0, null, null]);
    }
    for (const status of ['SENT', 'draft', '']) {
      await expectCheck(
        db.broadcast.create({ data: { ...base, status } }),
        'Broadcast_status_check',
      );
    }
  });
});
