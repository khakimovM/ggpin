import { Prisma } from '@repo/db';
import { PROMO_SETTING_KEYS } from '@repo/shared';
import type { PrismaService } from '../../infra/prisma/prisma.service';

type Db = PrismaService['client'];

/** The coin unit the reward suites use: 10 so'm, so the factory order (5 500 so'm) earns 2 coins. */
export const TEST_COIN_UNIT_TIYIN = 1000n;

/**
 * Runs `work` with a 10 so'm coin, then puts the stored value back. The migration's D-72 defaults
 * (1 % referral, 0.5 % cashback, a 100 so'm coin) stay as they are, but at 100 so'm the factory
 * order earns no coin, so a cashback could not be seen. The setting is shared by every suite of the
 * test database, hence the restore.
 */
export async function withTestCoinUnit<T>(db: Db, work: () => Promise<T>): Promise<T> {
  const key = PROMO_SETTING_KEYS.coinUnitTiyin;
  const before = await db.setting.findUnique({ where: { key } });
  const value = TEST_COIN_UNIT_TIYIN.toString();
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  try {
    return await work();
  } finally {
    if (before === null) {
      await db.setting.delete({ where: { key } });
    } else {
      const old = before.value === null ? Prisma.JsonNull : before.value;
      await db.setting.update({ where: { key }, data: { value: old } });
    }
  }
}
