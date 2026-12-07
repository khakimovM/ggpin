import { REWARD_SKIP_REASONS } from '@repo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Order, Prisma } from '../src/index';
import { db } from './client';
import { expectCheck } from './check-helpers';
import { createOrder, createUser } from './factories';
import { bypassingGuards, walkTo } from './order-fixtures';
import { decidedOrder, decision, rawDelivered, writeDecision } from './reward-decision';
import { inviterAndBuyer, processingOrder, setPromoSettings } from './reward-fixtures';

// Phase 10 S3 review round (2026-11-30), migration p10_rewards_guard:
// - security review M-1: an OrderReward (and with it a bonus or coins) only in the transaction
//   that delivered its order; a DELIVERED order of the past never gets one later;
// - CR #12 (owner): the decision snapshots its coin unit, and its coins are at most
//   floor(floor(paid x cashbackBps / 10000) / coinUnitTiyin), the shared cashbackCoins;
// - SA L-4 (owner): a BUYER_BLOCKED decision grants nothing;
// - SA N-1: the coin unit within the shared 1 000..1 000 000 tiyin; SA I-2: a skip reason means no
//   bonus, SETTINGS_INVALID no coins; SA N-3: delivering one order opens no door for an old one.

beforeEach(() => setPromoSettings());

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value
    ? Reflect.get(value, name)
    : undefined;
}

/**
 * The SQLSTATEs an error carries, a few causes deep: Prisma 7 with the pg adapter puts the server's
 * code in `cause.originalCode` (DriverAdapterError, a COMMIT failure) or in
 * `meta.driverAdapterError.cause.originalCode` (a statement failure).
 */
function sqlStates(error: unknown): unknown[] {
  const found: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    found.push(field(current, 'code'), field(current, 'originalCode'));
    found.push(field(field(field(current, 'meta'), 'driverAdapterError'), 'cause'));
    current = field(current, 'cause');
  }
  return found.flatMap((value) =>
    typeof value === 'object' && value !== null ? [field(value, 'originalCode')] : [value],
  );
}

/** Refused at COMMIT by a p10_rewards_guard trigger: the rule in the message, SQLSTATE GG001. */
async function expectGuard(promise: Promise<unknown>, fragment: string): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, fragment).toBeInstanceOf(Error);
  expect(error instanceof Error ? error.message : '').toContain(fragment);
  expect(sqlStates(error)).toContain('GG001');
}

/** Refused at the insert by a CHECK: its name in the message, SQLSTATE 23514 check_violation. */
async function expectCheckViolation(promise: Promise<unknown>, constraint: string): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, constraint).toBeInstanceOf(Error);
  expect(error instanceof Error ? error.message : '').toContain(constraint);
  expect(sqlStates(error)).toContain('23514');
}

/** An order DELIVERED an hour ago with no decision (as before p10_rewards_guard), guards off. */
async function deliveredLongAgo(): Promise<Order> {
  const { buyer } = await inviterAndBuyer();
  const order = await processingOrder(buyer);
  await bypassingGuards((tx) =>
    tx.order.update({
      where: { id: order.id },
      data: { status: 'DELIVERED', deliveredAt: new Date(Date.now() - 3_600_000) },
    }),
  );
  return order;
}

describe('no late decision for an order delivered by another transaction (M-1)', () => {
  it('a late OrderReward alone is refused at COMMIT (GG001)', async () => {
    const order = await deliveredLongAgo();
    await expectGuard(
      db.$transaction((tx) => writeDecision(tx, decision(order))),
      'not the decision of an order its buyer got delivered in this transaction',
    );
    expect(await db.orderReward.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('a late decision with its bonus and coins is refused at COMMIT, nothing stays', async () => {
    const order = await deliveredLongAgo();
    const buyer = await db.user.findUniqueOrThrow({ where: { id: order.userId } });
    await expectGuard(
      db.$transaction((tx) =>
        writeDecision(
          tx,
          decision(order, {
            referrerId: buyer.referredById,
            referralTiyin: 50_000n,
            cashbackCoins: 2n,
            skipReason: null,
          }),
        ),
      ),
      'not the decision of an order',
    );
    const bonus = await db.ledgerEntry.count({
      where: { refId: order.id, kind: 'REFERRAL_BONUS' },
    });
    const coins = await db.coinEntry.count({ where: { refId: order.id, kind: 'EARN' } });
    expect([bonus, coins]).toEqual([0, 0]);
  });

  it('delivering B and deciding the old A in one transaction is refused at COMMIT (SA N-3)', async () => {
    const old = await deliveredLongAgo();
    const fresh = await processing();
    await expectGuard(
      db.$transaction(async (tx) => {
        // B is delivered right (its own decision, so Order_delivered_reward_check holds) ...
        await rawDelivered(tx, fresh.id);
        await writeDecision(tx, decision(fresh));
        // ... which must not open a door for A, delivered by another transaction.
        await writeDecision(tx, decision(old));
      }),
      'not the decision of an order its buyer got delivered in this transaction',
    );
    expect((await db.order.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe(
      'PROCESSING',
    );
    expect(await db.orderReward.count({ where: { orderId: { in: [old.id, fresh.id] } } })).toBe(0);
  });
});

/** A PROCESSING factory order (price 5 000 000 tiyin, no discount) of a fresh buyer. */
async function processing(): Promise<Order> {
  const order = await createOrder(await createUser());
  await walkTo(order.id, 'PROCESSING');
  return order;
}

function deliverWith(order: Order, data: Partial<Prisma.OrderRewardUncheckedCreateInput>) {
  return db.$transaction(async (tx) => {
    await rawDelivered(tx, order.id);
    await writeDecision(tx, decision(order, data));
  });
}

describe('the coins are at most the shared cashback of what was paid, in its unit (CR #12)', () => {
  // Paid 5 000 000 tiyin at 50 bps = 25 000 tiyin of cashback.
  it.each([
    ['unit 10 000: 2 coins', 10_000n, 2n],
    ['unit 1 000: 25 coins', 1_000n, 25n],
  ] as const)('%s pass, one more is refused (GG001)', async (_, unit, exact) => {
    const ok = await processing();
    await deliverWith(ok, { cashbackBps: 50, coinUnitTiyin: unit, cashbackCoins: exact });
    expect(
      (await db.orderReward.findUniqueOrThrow({ where: { orderId: ok.id } })).cashbackCoins,
    ).toBe(exact);
    const over = await processing();
    await expectGuard(
      deliverWith(over, { cashbackBps: 50, coinUnitTiyin: unit, cashbackCoins: exact + 1n }),
      'more cashback coins than cashbackBps',
    );
    expect((await db.order.findUniqueOrThrow({ where: { id: over.id } })).status).toBe(
      'PROCESSING',
    );
  });

  it('a coin unit outside 1 000..1 000 000 tiyin fails its CHECK (23514); the bounds pass (N-1)', async () => {
    // COIN_UNIT_MIN_TIYIN / COIN_UNIT_MAX_TIYIN of the shared PromoSettingsSchema, mirrored in SQL.
    for (const coinUnitTiyin of [999n, 1_000_001n, 0n, -1n]) {
      await expectCheckViolation(
        deliverWith(await processing(), { coinUnitTiyin }),
        'OrderReward_coin_unit_check',
      );
    }
    for (const coinUnitTiyin of [1_000n, 1_000_000n]) {
      const order = await processing();
      await deliverWith(order, { coinUnitTiyin });
      expect(
        (await db.orderReward.findUniqueOrThrow({ where: { orderId: order.id } })).coinUnitTiyin,
      ).toBe(coinUnitTiyin);
    }
  });
});

describe('a skip reason means no bonus; SETTINGS_INVALID means no coins (SA I-2)', () => {
  it('a bonus with any skip reason fails the values CHECK (23514)', async () => {
    const inviter = await createUser();
    for (const skipReason of REWARD_SKIP_REASONS) {
      await expectCheckViolation(
        deliverWith(await processing(), { referrerId: inviter.id, referralTiyin: 1n, skipReason }),
        'OrderReward_values_check',
      );
    }
  });

  it('SETTINGS_INVALID with coins fails the values CHECK; other reasons keep their coins', async () => {
    await expectCheckViolation(
      deliverWith(await processing(), { skipReason: 'SETTINGS_INVALID', cashbackCoins: 1n }),
      'OrderReward_values_check',
    );
    // NO_REFERRER (the helper's default) is about the inviter only: the buyer's cashback stands.
    const { order } = await decidedOrder({ cashbackCoins: 2n });
    expect(
      (await db.orderReward.findUniqueOrThrow({ where: { orderId: order.id } })).cashbackCoins,
    ).toBe(2n);
  });
});

describe('BUYER_BLOCKED grants nothing (SA L-4)', () => {
  it('with coins it fails the values CHECK; with nothing granted it is stored', async () => {
    await expectCheck(
      deliverWith(await processing(), { skipReason: 'BUYER_BLOCKED', cashbackCoins: 1n }),
      'OrderReward_values_check',
    );
    const { order } = await decidedOrder({ skipReason: 'BUYER_BLOCKED' });
    expect(
      (await db.orderReward.findUniqueOrThrow({ where: { orderId: order.id } })).skipReason,
    ).toBe('BUYER_BLOCKED');
  });
});
