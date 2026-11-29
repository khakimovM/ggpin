import type { Db } from '../infra/prisma/db';

/**
 * Deletes the users a suite created, with their wallets. `referredById` is write-once since phase 10
 * (migration p10_promo_checks: it can no longer be cleared), so an inviter cannot be "unlinked" first:
 * the users nobody refers to go first, then the inviters they pointed at, round by round. A user still
 * referred by somebody outside `ids` stays and makes the last delete fail loudly, as before.
 * A test-only limit: a referral cycle (A refers B and B refers A) is never deleted, because neither
 * user is ever free of referrals; no suite builds one (sign-up binds only a brand-new user to an
 * existing inviter), and such a pair would make the last delete fail loudly too.
 */
export async function deleteTestUsers(db: Db, ids: readonly string[]): Promise<void> {
  await db.wallet.deleteMany({ where: { userId: { in: [...ids] } } });
  let left = [...ids];
  while (left.length > 0) {
    const { count } = await db.user.deleteMany({
      where: { id: { in: left }, referrals: { none: {} } },
    });
    if (count === 0) break;
    const rows = await db.user.findMany({ where: { id: { in: left } }, select: { id: true } });
    left = rows.map((row) => row.id);
  }
  await db.user.deleteMany({ where: { id: { in: left } } });
}
