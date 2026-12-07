import { describe, expect, it } from 'vitest';
import type { Prisma } from '../src/index';
import { expectCheck, expectGuard, expectPrismaCode } from './check-helpers';
import { db } from './client';
import { createUser } from './factories';
import { createAdmin } from './order-admins';
import {
  bonusCode,
  boughtCode,
  countUse,
  redeem,
  refusedAtCommit,
  rewardEntry,
} from './promo-fixtures';
import { decidedOrder } from './reward-decision';

// Phase 10 S2 review round (CR #1, #2; SA M-2, L-1, L-3; migration p10_promo_checks): a bonus code is
// fixed after creation and counts its redemptions exactly; reward and text limits; every coin entry
// names its cause by kind, and a bonus EARN or a SPEND is backed by its redemption or code.

const COUNT = /usedCount does not equal its redemptions|is not counted by its code/;

describe('BonusCode: fixed after creation, usedCount only grows, never deleted', () => {
  it('reward, hash, hint, author and createdAt are immutable; the owner may edit the rest', async () => {
    const code = await bonusCode('WALLET_TIYIN');
    const otherAdmin = await createAdmin();
    const changes: Prisma.BonusCodeUncheckedUpdateInput[] = [
      { id: 'another-id' },
      { codeHash: 'another-hash' },
      { hint: 'ZZ' },
      { rewardType: 'COINS', rewardTiyin: null, rewardCoins: 7n },
      { rewardTiyin: 600_000n },
      { createdById: otherAdmin.id },
      { createdAt: new Date(0) },
    ];
    for (const data of changes) {
      await expectGuard(db.bonusCode.update({ where: { id: code.id }, data }), 'immutable');
    }
    const edited = await db.bonusCode.update({
      where: { id: code.id },
      data: {
        maxUses: 20,
        isActive: false,
        label: 'renamed',
        requiresPurchase: false,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    expect([edited.maxUses, edited.isActive, edited.label]).toEqual([20, false, 'renamed']);
  });

  it('usedCount never decreases and a code is never deleted', async () => {
    const user = await createUser();
    const code = await bonusCode('COINS');
    await redeem(code, user.id);
    await expectGuard(
      db.bonusCode.update({ where: { id: code.id }, data: { usedCount: 0 } }),
      'usedCount never decreases',
    );
    await expectGuard(db.bonusCode.delete({ where: { id: code.id } }), 'never deleted');
  });
});

describe('BonusCode.usedCount equals its redemptions at COMMIT (from both sides)', () => {
  it('an increment without a redemption, or a code born counted, is refused', async () => {
    const code = await bonusCode('COINS');
    await refusedAtCommit(
      db.$transaction((tx) => countUse(tx, code)),
      COUNT,
    );
    const admin = await createAdmin();
    await refusedAtCommit(
      db.$transaction((tx) =>
        tx.bonusCode.create({
          data: {
            codeHash: 'born-counted',
            rewardType: 'COINS',
            rewardCoins: 1n,
            maxUses: 5,
            usedCount: 1,
            hint: 'BC',
            label: 'born counted',
            createdById: admin.id,
          },
        }),
      ),
      COUNT,
    );
    expect((await db.bonusCode.findUniqueOrThrow({ where: { id: code.id } })).usedCount).toBe(0);
  });

  it('a redemption without its increment is refused', async () => {
    const user = await createUser();
    const code = await bonusCode('COINS');
    await refusedAtCommit(
      db.$transaction(async (tx) => {
        const r = await tx.bonusRedemption.create({ data: { codeId: code.id, userId: user.id } });
        await rewardEntry(tx, code, r);
      }),
      COUNT,
    );
    expect(await db.bonusRedemption.count()).toBe(0);
  });

  it('two users redeem the same code at once: both commit and usedCount is 2', async () => {
    const code = await bonusCode('COINS', 2);
    const [a, b] = [await createUser(), await createUser()];
    const results = await Promise.allSettled([redeem(code, a.id), redeem(code, b.id)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect((await db.bonusCode.findUniqueOrThrow({ where: { id: code.id } })).usedCount).toBe(2);
  });

  it('an inactive or expired code takes no redemption', async () => {
    const user = await createUser();
    const inactive = await bonusCode('COINS');
    await db.bonusCode.update({ where: { id: inactive.id }, data: { isActive: false } });
    await refusedAtCommit(redeem(inactive, user.id), 'inactive or expired');
    const expired = await bonusCode('COINS');
    await db.bonusCode.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await refusedAtCommit(redeem(expired, user.id), 'inactive or expired');
    expect(await db.bonusRedemption.count()).toBe(0);
  });
});

describe('BonusCode: reward and text limits (review SA M-2, L-3)', () => {
  it('at most 1 mln so’m or 10 000 coins; hint is 2 characters; label 1..100, not blank', async () => {
    const admin = await createAdmin();
    let n = 0;
    const make = (data: Partial<Prisma.BonusCodeUncheckedCreateInput>) =>
      db.bonusCode.create({
        data: {
          codeHash: `lim${String(n++)}`,
          rewardType: 'WALLET_TIYIN',
          rewardTiyin: 1n,
          maxUses: 1,
          hint: 'AB',
          label: 'x',
          createdById: admin.id,
          ...data,
        },
      });
    await make({ rewardTiyin: 100_000_000n, label: 'y'.repeat(100) });
    await make({ rewardType: 'COINS', rewardTiyin: null, rewardCoins: 10_000n });
    for (const data of [
      { rewardTiyin: 100_000_001n },
      { rewardType: 'COINS', rewardTiyin: null, rewardCoins: 10_001n },
      { hint: 'A' },
      { hint: 'ABC' },
      { label: '' },
      { label: '   ' },
      { label: 'y'.repeat(101) },
    ]) {
      await expectCheck(make(data), 'BonusCode_promo_check');
    }
  });
});

describe('CoinEntry: kind -> refType, and a bonus EARN or a SPEND is backed (review CR #1, SA L-1)', () => {
  const entry = (
    userId: string,
    kind: Prisma.CoinEntryUncheckedCreateInput['kind'],
    coins: bigint,
    refType: string,
    refId = `r${String(Math.random())}`,
  ) => db.coinEntry.create({ data: { userId, kind, coins, refType, refId } });

  it('each kind carries only its own refTypes; EXPIRE is refused for now', async () => {
    const user = await createUser();
    // A cashback EARN/ORDER is accepted only as a delivery's decision (p10_rewards_guard, S3).
    await decidedOrder({ cashbackCoins: 1n }, user);
    await entry(user.id, 'REVERSAL', -1n, 'ORDER');
    await entry(user.id, 'REVERSAL', -1n, 'ADMIN_ACTION');
    await entry(user.id, 'ADJUSTMENT', 1n, 'ADMIN_ACTION');
    for (const [kind, coins, refType] of [
      ['EARN', 1n, 'ADMIN_ACTION'],
      ['EARN', 1n, 'DISCOUNT_CODE'],
      ['SPEND', -1n, 'ORDER'],
      ['REVERSAL', -1n, 'BONUS'],
      ['ADJUSTMENT', 1n, 'ORDER'],
      ['EXPIRE', -1n, 'ORDER'],
      ['EXPIRE', -1n, 'ADMIN_ACTION'],
    ] as const) {
      await expectCheck(entry(user.id, kind, coins, refType), 'CoinEntry_ref_type_check');
    }
  });

  it('a bonus EARN must be the reward of a coin redemption of its own user', async () => {
    const user = await createUser();
    const other = await createUser();
    const EARN = 'not the reward of a coin redemption of its own user';
    const walletRedemption = await redeem(await bonusCode('WALLET_TIYIN'), user.id);
    const theirs = await redeem(await bonusCode('COINS'), other.id);
    await refusedAtCommit(entry(user.id, 'EARN', 7n, 'BONUS', walletRedemption.id), EARN);
    await refusedAtCommit(entry(user.id, 'EARN', 7n, 'BONUS', 'no-such-redemption'), EARN);
    // Another user's redemption: their coin code already has its EARN, so a copy is stopped by the
    // unique key; their so'm redemption has no coin entry, and an EARN for it is refused by the guard.
    await expectPrismaCode(entry(user.id, 'EARN', 7n, 'BONUS', theirs.id), 'P2002');
    const theirWallet = await redeem(await bonusCode('WALLET_TIYIN'), other.id);
    await refusedAtCommit(entry(user.id, 'EARN', 7n, 'BONUS', theirWallet.id), EARN);
    expect(await db.coinEntry.count({ where: { userId: user.id } })).toBe(0);
  });

  it('a SPEND must be the price of a discount code of its own user', async () => {
    const user = await createUser();
    const other = await createUser();
    const SPEND = 'not the price of a discount code of its own user';
    await refusedAtCommit(entry(user.id, 'SPEND', -100n, 'DISCOUNT_CODE', 'no-such-code'), SPEND);
    // Every code is born with its own SPEND, so a SPEND naming somebody else's code is a copy of that
    // key and is stopped by the unique (refType, refId, kind) before the guard runs.
    const theirs = await boughtCode(other.id);
    await expectPrismaCode(entry(user.id, 'SPEND', -100n, 'DISCOUNT_CODE', theirs.id), 'P2002');
    expect(await db.coinEntry.count({ where: { userId: user.id } })).toBe(0);
  });
});
