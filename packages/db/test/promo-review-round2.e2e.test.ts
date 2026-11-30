import { describe, expect, it } from 'vitest';
import { expectCheck, expectGuard } from './check-helpers';
import { db } from './client';
import { createDiscountCode, createOrder, createUser } from './factories';
import { orderIn } from './order-fixtures';
import {
  bonusCode,
  countUse,
  dbNow,
  redeem,
  refundDelivered,
  refusedAtCommit,
  rewardEntry,
} from './promo-fixtures';
import { decidedOrder } from './reward-decision';

// Phase 10 S2 review round 2 (CR #1-#4, SA R2-1..R2-6; migration p10_promo_checks): the coin reverse
// guard split by WHEN, the redemption time from the DB clock, a code's expiry bound to its tier,
// REVERSAL < 0, requiresPurchase, no late inviter for a user with invitees, and maxUses under a race.

const DAY = 86_400_000;

describe('CoinEntry reverse guards: two triggers, each with its own WHEN (CR #1, SA R2-5)', () => {
  it('a cashback EARN/ORDER fires neither (WHEN), so it never reads the promo tables', async () => {
    const rows = await db.$queryRaw<{ name: string; def: string }[]>`
      SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS def FROM pg_trigger t
      WHERE t.tgrelid = '"CoinEntry"'::regclass AND NOT t.tgisinternal ORDER BY t.tgname`;
    const def = (name: string) => rows.find((row) => row.name === name)?.def ?? '';
    expect(def('CoinEntry_bonus_earn_check')).toContain(
      `WHEN ((((new.kind)::text = 'EARN'::text) AND (new."refType" = 'BONUS'::text)))`,
    );
    expect(def('CoinEntry_spend_check')).toContain(`WHEN (((new.kind)::text = 'SPEND'::text))`);
    expect(rows.map((row) => row.name)).not.toContain('CoinEntry_promo_check');
    // Since phase 10 S3 a cashback EARN/ORDER has its own guard (p10_rewards_guard): written here
    // as a delivery's decision, it still commits without the two promo triggers.
    const { order } = await decidedOrder({ cashbackCoins: 5n });
    expect(await db.coinEntry.count({ where: { refId: order.id, kind: 'EARN' } })).toBe(1);
  });
});

describe('BonusRedemption.createdAt is the DB clock (CR #2, SA R2-2)', () => {
  it('a back-dated createdAt neither redeems an expired code nor is kept', async () => {
    const user = await createUser();
    const code = await bonusCode('COINS');
    await db.bonusCode.update({
      where: { id: code.id },
      data: { expiresAt: new Date((await dbNow()).getTime() - 60_000) },
    });
    const backDated = new Date((await dbNow()).getTime() - DAY);
    await refusedAtCommit(
      db.$transaction(async (tx) => {
        await countUse(tx, code);
        const r = await tx.bonusRedemption.create({
          data: { codeId: code.id, userId: user.id, createdAt: backDated },
        });
        await rewardEntry(tx, code, r);
      }),
      'inactive or expired',
    );
    const fresh = await bonusCode('COINS');
    const before = await dbNow();
    const kept = await db.$transaction(async (tx) => {
      await countUse(tx, fresh);
      const r = await tx.bonusRedemption.create({
        data: { codeId: fresh.id, userId: user.id, createdAt: backDated },
      });
      await rewardEntry(tx, fresh, r);
      return r;
    });
    // Margins well beyond the WSL/Docker clock steps (-3.2 s, memory note) so the test is not flaky.
    expect(kept.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 10_000);
  });
});

describe('DiscountCode.expiresAt: in the future, at most validDays ahead (CR #3, SA R2-6)', () => {
  it('now + validDays commits; the past and 2099 are refused', async () => {
    const user = await createUser();
    const now = (await dbNow()).getTime();
    await createDiscountCode(user.id, { validDays: 7 }, new Date(now + 7 * DAY));
    const BOUND = 'expiresAt must be in the future and at most the tier';
    for (const expiresAt of [
      new Date(now - 10_000),
      new Date(now + 7 * DAY + 5 * 60_000),
      new Date('2099-01-01T00:00:00.000Z'),
    ]) {
      await expectGuard(createDiscountCode(user.id, { validDays: 7 }, expiresAt), BOUND);
    }
  });
});

describe('CoinEntry: a REVERSAL takes coins back (SA R2-1)', () => {
  it('-1 commits; +1 is refused', async () => {
    const user = await createUser();
    const ref = { userId: user.id, kind: 'REVERSAL' as const, refType: 'ADMIN_ACTION' };
    await db.coinEntry.create({ data: { ...ref, coins: -1n, refId: 'audit-1' } });
    await expectCheck(
      db.coinEntry.create({ data: { ...ref, coins: 1n, refId: 'audit-2' } }),
      'CoinEntry_reversal_sign_check',
    );
  });
});

describe('BonusCode.requiresPurchase: a delivered purchase first (SA R2-3, D-72 (9))', () => {
  it('refused without a delivered order (none, only PAID, or fully refunded); accepted after a delivery', async () => {
    const NEEDS = 'needs a delivered purchase of its user';
    const code = await bonusCode('WALLET_TIYIN', 10, true);
    const newcomer = await createUser();
    await refusedAtCommit(redeem(code, newcomer.id), NEEDS);
    const payer = await createUser();
    await createOrder(payer);
    await refusedAtCommit(redeem(code, payer.id), NEEDS);
    // Delivered, then fully refunded by the admin: no purchase any more (review round 3, CR #2).
    const refunded = await createUser();
    await refundDelivered(await orderIn(refunded, 'DELIVERED'));
    await refusedAtCommit(redeem(code, refunded.id), NEEDS);
    const buyer = await createUser();
    await orderIn(buyer, 'DELIVERED');
    await redeem(code, buyer.id);
    // A code without the flag needs nothing.
    await redeem(await bonusCode('WALLET_TIYIN'), newcomer.id);
    expect(await db.bonusRedemption.count()).toBe(2);
  });
});

describe('User.referredById: not bound for a user who already invited others (SA R2-4)', () => {
  it('a user with an invitee keeps no inviter; A <-> B is refused', async () => {
    const INVITED = 'not bound for a user who already invited others';
    const [a, b, x] = [await createUser(), await createUser(), await createUser()];
    await db.user.update({ where: { id: b.id }, data: { referredById: a.id } });
    await expectGuard(
      db.user.update({ where: { id: a.id }, data: { referredById: b.id } }),
      INVITED,
    );
    await expectGuard(
      db.user.update({ where: { id: a.id }, data: { referredById: x.id } }),
      INVITED,
    );
    expect((await db.user.findUniqueOrThrow({ where: { id: a.id } })).referredById).toBeNull();
  });
});

describe('BonusCode maxUses = 1 under a race (CR #4)', () => {
  it('two users redeem at once: exactly one commits, usedCount is 1', async () => {
    const code = await bonusCode('COINS', 1);
    const [a, b] = [await createUser(), await createUser()];
    const results = await Promise.allSettled([redeem(code, a.id), redeem(code, b.id)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((r) => r.status === 'rejected');
    if (lost?.status !== 'rejected') throw new Error('no loser');
    expect(String(lost.reason)).toContain('BonusCode_usage_check');
    expect((await db.bonusCode.findUniqueOrThrow({ where: { id: code.id } })).usedCount).toBe(1);
    expect(await db.bonusRedemption.count({ where: { codeId: code.id } })).toBe(1);
  });
});
