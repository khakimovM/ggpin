import { describe, expect, it } from 'vitest';
import { expectCheck, expectGuard } from './check-helpers';
import { db } from './client';
import { createOrder, createQuote, createUser } from './factories';
import { bypassingGuards, orderIn } from './order-fixtures';
import { boughtCode, codeOfOrder, orderFromQuote, refundAutomatic } from './promo-fixtures';
import { decidedOrder } from './reward-decision';

// Phase 10 S2 review round (CR/SA 2026-11-27, migration p10_promo_checks): one code under two
// concurrent orders, the CANCELLED refund, the order-side "code of its own user" second line, the
// inviter bound before the first order, the NOT NULL expiry, the https button and OrderReward ranges.

const DISCOUNT = 250_000n;

describe('one discount code, two orders at once (review CR #5)', () => {
  it('two concurrent purchases with the same code: exactly one commits, the code is its', async () => {
    const user = await createUser();
    const code = await boughtCode(user.id);
    const quotes = [
      await createQuote(user.id, { discountCodeId: code.id, discountTiyin: DISCOUNT }),
      await createQuote(user.id, { discountCodeId: code.id, discountTiyin: DISCOUNT }),
    ];
    // Two interactive transactions on two pool connections: the second one's code UPDATE waits for the
    // first one's row lock, then sees usedOrderId already set and is refused ("never moves").
    const results = await Promise.allSettled(quotes.map((quote) => orderFromQuote(quote)));
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    expect([won.length, lost.length]).toEqual([1, 1]);
    // The loser's code UPDATE waited for the winner's row lock and then met a code already used.
    const loser = lost[0];
    if (loser?.status !== 'rejected') throw new Error('no loser');
    expect(String(loser.reason)).toContain('GG001');
    expect(String(loser.reason)).toContain('usedOrderId never moves from one order to another');
    const winner = won[0];
    if (winner?.status !== 'fulfilled') throw new Error('no winner');
    const after = await db.discountCode.findUniqueOrThrow({ where: { id: code.id } });
    expect(after.usedOrderId).toBe(winner.value.id);
    expect(await db.order.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.ledgerEntry.count({ where: { userId: user.id, kind: 'PURCHASE' } })).toBe(1);
  });
});

describe('a CANCELLED order gives its code back on refund (review CR #6, D-72 (8))', () => {
  it('CANCELLED keeps the code; CANCELLED -> REFUNDED releases it for a new quote', async () => {
    const user = await createUser();
    const cancelled = await orderIn(user, 'CANCELLED', { discountTiyin: DISCOUNT });
    const code = await codeOfOrder(cancelled);
    const release = () =>
      db.discountCode.update({ where: { id: code.id }, data: { usedOrderId: null } });
    await expectGuard(release(), 'given back only for a REFUNDED order that was never DELIVERED');
    await refundAutomatic(cancelled); // status REFUNDED + its REFUND entry, one transaction
    await release();
    const quote = await createQuote(user.id, { discountCodeId: code.id, discountTiyin: DISCOUNT });
    const order = await orderFromQuote(quote);
    expect((await db.discountCode.findUniqueOrThrow({ where: { id: code.id } })).usedOrderId).toBe(
      order.id,
    );
  });
});

describe('Order: the quote’s code must be the order’s user’s (second line behind the quote guard)', () => {
  it('a quote that carries another user’s code (written with the guards off) gives no order', async () => {
    const owner = await createUser();
    const thief = await createUser();
    const code = await boughtCode(owner.id);
    // Quote_discount_guard refuses this quote; built with the triggers off to reach the order guard.
    const base = await createQuote(thief.id);
    const quote = await bypassingGuards((tx) =>
      tx.quote.create({
        data: {
          userId: thief.id,
          productId: base.productId,
          quantity: base.quantity,
          recipient: base.recipient ?? {},
          costCurrency: base.costCurrency,
          costMinor: base.costMinor,
          fxRateId: base.fxRateId,
          costSnapshotId: base.costSnapshotId,
          priceTiyin: base.priceTiyin,
          maxCostMinor: base.maxCostMinor,
          expiresAt: base.expiresAt,
          discountCodeId: code.id,
          discountTiyin: DISCOUNT,
        },
      }),
    );
    await expectGuard(orderFromQuote(quote, {}, false), 'must equal its quote');
    expect(await db.order.count({ where: { quoteId: quote.id } })).toBe(0);
  });
});

describe('User.referredById is bound only before the first order (review SA L-2)', () => {
  it('binds a user without orders; refuses a user who already has one', async () => {
    const inviter = await createUser();
    const fresh = await createUser();
    await db.user.update({ where: { id: fresh.id }, data: { referredById: inviter.id } });
    const buyer = await createUser();
    await createOrder(buyer);
    await expectGuard(
      db.user.update({ where: { id: buyer.id }, data: { referredById: inviter.id } }),
      "bound only before the user's first order",
    );
    const row = await db.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(row.referredById).toBeNull();
  });
});

describe('DiscountCode.expiresAt is NOT NULL (review CR #7)', () => {
  it('the column is NOT NULL', async () => {
    const [column] = await db.$queryRaw<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'DiscountCode' AND column_name = 'expiresAt'`;
    expect(column?.is_nullable).toBe('NO');
  });
});

describe('Broadcast.buttonUrl is an https link (review SA I-3)', () => {
  it('NULL or https:// only', async () => {
    const admin = await db.adminUser.create({
      data: { telegramId: 78n, name: 'o', role: 'OWNER' },
    });
    const base = { textUz: 'a', textRu: 'b', audience: {}, createdById: admin.id, status: 'DRAFT' };
    await db.broadcast.create({ data: base });
    // Broadcast_values_check (D-106): a button is its two texts and its link together.
    const texts = { buttonTextUz: 'Ochish', buttonTextRu: 'Открыть' };
    await db.broadcast.create({ data: { ...base, ...texts, buttonUrl: 'https://ggpin.uz/x' } });
    for (const buttonUrl of [
      'http://ggpin.uz',
      'javascript:alert(1)',
      'tg://resolve',
      ' https://a',
    ]) {
      await expectCheck(
        db.broadcast.create({ data: { ...base, ...texts, buttonUrl } }),
        'Broadcast_button_url_check',
      );
    }
  });
});

describe('OrderReward: rates within 3%, a known skip reason (review SA L-4, CR #12)', () => {
  it('300 bps and the six skip reasons are accepted; 301 bps and other reasons are refused', async () => {
    const buyer = await createUser();
    // As a delivery's decision (p10_rewards_guard, S3); a broken one fails its CHECK at insert.
    const reward = (data: Record<string, unknown>) =>
      decidedOrder({ referralBps: 0, cashbackBps: 0, ...data }, buyer);
    await reward({ referralBps: 300, cashbackBps: 300 });
    for (const skipReason of [
      'NO_REFERRER',
      'REFERRER_BLOCKED',
      'DAILY_CAP',
      'RATE_ZERO',
      'SETTINGS_INVALID',
      'BUYER_BLOCKED',
    ]) {
      await reward({ skipReason });
    }
    for (const data of [{ referralBps: 301 }, { cashbackBps: 301 }, { skipReason: 'OTHER' }]) {
      await expectCheck(reward(data), 'OrderReward_values_check');
    }
  });
});
