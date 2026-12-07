import { readFileSync } from 'node:fs';
import {
  DISCOUNT_TIERS_DEFAULT,
  PROMO_SETTING_KEYS,
  PROMO_SETTINGS_DEFAULT,
  PromoSettingsSchema,
  parsePromoSettings,
} from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { seedDiscountTiers } from '../prisma/seed/seed-promo';
import { expectGuard, expectPrismaCode } from './check-helpers';
import { db } from './client';
import { createUser } from './factories';
import { createAdmin } from './order-admins';
import { bonusCode, countUse, redeem, refusedAtCommit, rewardEntry } from './promo-fixtures';

// Phase 10 S2 (migration p10_promo, p10_promo_checks; D-72 (3)-(5), (9)): a bonus code redemption and
// its reward exist only together, BONUS_CODE so'm is always such a reward, the promo Setting rows have
// the shape of PromoSettingsSchema, and the seed writes the designed tiers.

const migration = (name: string) =>
  readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), 'utf8');

/** The text between two marker lines of a migration (inclusive of nothing outside). */
function block(sql: string, begin: string, end: string): string {
  const from = sql.indexOf(begin);
  const to = sql.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`markers ${begin} / ${end} not found`);
  return sql.slice(from + begin.length, to);
}

const REWARD = /without the reward of its code|not the reward of a redemption/;

describe('BonusRedemption: with its reward, in the same transaction', () => {
  it('a so’m code credits BONUS_CODE and a coin code earns coins, each referencing the redemption', async () => {
    const user = await createUser();
    const wallet = await bonusCode('WALLET_TIYIN');
    const coins = await bonusCode('COINS');
    const r1 = await redeem(wallet, user.id);
    const r2 = await redeem(coins, user.id);
    const ledger = await db.ledgerEntry.findMany({ where: { refType: 'BONUS' } });
    const earned = await db.coinEntry.findMany({ where: { refType: 'BONUS' } });
    expect(ledger.map((e) => [e.refId, e.kind, e.amountTiyin])).toEqual([
      [r1.id, 'BONUS_CODE', 500_000n],
    ]);
    expect(earned.map((e) => [e.refId, e.kind, e.coins])).toEqual([[r2.id, 'EARN', 7n]]);
  });

  it('without its reward, or with the wrong one, nothing commits', async () => {
    const user = await createUser();
    const other = await createUser();
    const wallet = await bonusCode('WALLET_TIYIN');
    const coins = await bonusCode('COINS');
    const attempt = (
      code: typeof wallet,
      write: (tx: Parameters<typeof rewardEntry>[0], id: string) => Promise<unknown>,
    ) =>
      db.$transaction(async (tx) => {
        await countUse(tx, code); // counted, so only the reward is under test
        const r = await tx.bonusRedemption.create({ data: { codeId: code.id, userId: user.id } });
        await write(tx, r.id);
      });
    await refusedAtCommit(
      attempt(wallet, () => Promise.resolve()),
      REWARD,
    );
    await refusedAtCommit(
      attempt(coins, () => Promise.resolve()),
      REWARD,
    );
    // so'm code, coin reward; coin code, so'm reward
    await refusedAtCommit(
      attempt(wallet, (tx, id) => rewardEntry(tx, coins, { id, userId: user.id })),
      REWARD,
    );
    await refusedAtCommit(
      attempt(coins, (tx, id) => rewardEntry(tx, wallet, { id, userId: user.id })),
      REWARD,
    );
    // the right kind for somebody else, or for another amount
    await refusedAtCommit(
      attempt(wallet, (tx, id) => rewardEntry(tx, wallet, { id, userId: other.id })),
      REWARD,
    );
    await refusedAtCommit(
      attempt(wallet, (tx, id) =>
        tx.ledgerEntry.create({
          data: {
            userId: user.id,
            kind: 'BONUS_CODE',
            amountTiyin: 499_999n,
            refType: 'BONUS',
            refId: id,
          },
        }),
      ),
      REWARD,
    );
    expect(await db.bonusRedemption.count()).toBe(0);
    expect(await db.ledgerEntry.count({ where: { kind: 'BONUS_CODE' } })).toBe(0);
  });

  it('BONUS_CODE so’m without a redemption of the entry’s user is refused at COMMIT', async () => {
    const user = await createUser();
    const other = await createUser();
    const wallet = await bonusCode('WALLET_TIYIN');
    const theirs = await redeem(wallet, other.id);
    // Somebody else's redemption of a so'm code without a so'm entry yet: only a coin code has none.
    const theirCoins = await redeem(await bonusCode('COINS'), other.id);
    const credit = (refType: string, refId: string) =>
      db.$transaction((tx) =>
        tx.ledgerEntry.create({
          data: { userId: user.id, kind: 'BONUS_CODE', amountTiyin: 500_000n, refType, refId },
        }),
      );
    const NOT_A_REWARD = 'not the reward of a redemption of its own user';
    await refusedAtCommit(credit('BONUS', 'no-such-redemption'), NOT_A_REWARD);
    await refusedAtCommit(credit('ADMIN_ACTION', theirs.id), NOT_A_REWARD);
    await refusedAtCommit(credit('BONUS', theirCoins.id), NOT_A_REWARD);
    // A second credit of a redemption that has its reward is stopped by the unique key already.
    await expectPrismaCode(credit('BONUS', theirs.id), 'P2002');
    expect(await db.ledgerEntry.count({ where: { userId: user.id } })).toBe(0);
  });

  it('a redemption is never updated or deleted (GG001)', async () => {
    const user = await createUser();
    const r = await redeem(await bonusCode('COINS'), user.id);
    const other = await createUser();
    await expectGuard(
      db.bonusRedemption.update({ where: { id: r.id }, data: { userId: other.id } }),
      'append-only',
    );
    await expectGuard(db.bonusRedemption.delete({ where: { id: r.id } }), 'append-only');
  });

  it('BonusCode: active, needs a purchase by default; hint and label are kept as given', async () => {
    const admin = await createAdmin();
    const code = await db.bonusCode.create({
      data: {
        codeHash: 'defaults',
        rewardType: 'WALLET_TIYIN',
        rewardTiyin: 1n,
        maxUses: 1,
        hint: 'XY',
        label: 'defaults',
        createdById: admin.id,
      },
    });
    expect([code.isActive, code.requiresPurchase, code.hint]).toEqual([true, true, 'XY']);
  });
});

describe('p10_promo: the tables that get NOT NULL columns must be empty (GG002)', () => {
  const guard = block(migration('20261127100000_p10_promo'), 'DO $$', '$$;');
  const run = (tx: { $executeRawUnsafe: (sql: string) => Promise<number> }) =>
    tx.$executeRawUnsafe(`DO $$${guard}$$;`);

  it('passes on empty tables and stops with a clear GG002 message otherwise', async () => {
    await run(db);
    await db.discountTier.create({ data: { bps: 20, priceCoins: 15n, maxDiscountTiyin: 1n } });
    await expectGuard(run(db), '"DiscountTier" and "DiscountCode" must be empty', 'GG002');
    await db.discountTier.deleteMany();
    await bonusCode('COINS');
    await expectGuard(run(db), '"BonusCode" must be empty before hint and label', 'GG002');
  });
});

describe('promo Setting rows (D-72 (3), (4))', () => {
  const insert = block(
    migration('20261127100100_p10_promo_checks'),
    '-- BEGIN promo settings',
    '-- END promo settings',
  );

  const stored = async () => {
    const rows = await db.setting.findMany();
    const byKey = new Map(rows.map((row) => [row.key, row.value]));
    return Object.fromEntries(
      Object.entries(PROMO_SETTING_KEYS).map(([field, key]) => [field, byKey.get(key)]),
    );
  };

  it('the migration writes exactly the shape PromoSettingsSchema reads, with the D-72 values', async () => {
    // The e2e setup TRUNCATEs every table before a test, so the migration's block is run again here.
    await db.$executeRawUnsafe(insert);
    expect(await db.setting.count()).toBe(4);
    const value = await stored();
    expect(PromoSettingsSchema.safeParse(value).success).toBe(true);
    expect(value).toEqual({
      referralBps: 100,
      cashbackBps: 50,
      coinUnitTiyin: '10000',
      referralDailyCapTiyin: '10000000',
    });
    expect(parsePromoSettings(value)).toEqual(PROMO_SETTINGS_DEFAULT);
  });

  it('keeps a value the owner already set (ON CONFLICT DO NOTHING)', async () => {
    await db.setting.create({ data: { key: 'REFERRAL_BPS', value: 200, updatedBy: 'owner' } });
    await db.$executeRawUnsafe(insert);
    const row = await db.setting.findUniqueOrThrow({ where: { key: 'REFERRAL_BPS' } });
    expect([row.value, row.updatedBy]).toEqual([200, 'owner']);
    expect(await db.setting.count()).toBe(4);
  });
});

describe('promo seed: the designed discount tiers (D-72 (5))', () => {
  it('writes nothing when any tier exists (the owner manages them from then on)', async () => {
    await db.discountTier.create({ data: { bps: 300, priceCoins: 50n, maxDiscountTiyin: 1n } });
    expect(await seedDiscountTiers(db)).toBe(0);
    expect((await db.discountTier.findMany()).map((t) => t.bps)).toEqual([300]);
  });

  it('creates the four tiers once; a re-run creates nothing', async () => {
    expect(await seedDiscountTiers(db)).toBe(4);
    expect(await seedDiscountTiers(db)).toBe(0);
    const tiers = await db.discountTier.findMany({ orderBy: { bps: 'asc' } });
    expect(
      tiers.map((t) => ({
        bps: t.bps,
        priceCoins: t.priceCoins,
        maxDiscountTiyin: t.maxDiscountTiyin,
        validDays: t.validDays,
      })),
    ).toEqual([...DISCOUNT_TIERS_DEFAULT]);
    expect(tiers.every((t) => t.isActive)).toBe(true);
  });
});
