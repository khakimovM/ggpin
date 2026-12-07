import { randomBytes } from 'node:crypto';
import { sumBalance } from '@repo/db';
import { cashbackCoins, notifyJobId, referralBonusTiyin } from '@repo/shared';
import {
  PRICE_TIYIN,
  buildOrdersCatalog,
  type OrdersCatalog,
} from '../../modules/orders/__tests__/orders-e2e.fixtures';
import { moneyOf, reviewOrder, tonTxProof } from './order-cli.fixtures';
import { ACTOR, useOpsE2e } from './ops-e2e.harness';
import { TEST_COIN_UNIT_TIYIN, withTestCoinUnit } from './promo-settings.fixture';

// order:resolve --delivered grants the delivery rewards (phase 10 S3, D-79) in the resolution's own
// transaction (the transition core's hook), and the owner's command runs their after-commit effects
// (OrderAdminEffects -> OrderRewardEffects; the D-72 defaults the migration writes, a 10 so'm coin): the inviter's cached balance is dropped and the
// REFERRAL_BONUS notice is queued under `referral-<orderId>`. A re-run writes nothing twice.

const t = useOpsE2e();
const WHO = ['--reason', 'checked the wallet history', '--operator', ACTOR.operator];
let catalog: OrdersCatalog;

beforeAll(async () => {
  catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
});

function fields(out: readonly string[]): Record<string, string> {
  const all: Record<string, string> = {};
  for (const line of out) {
    const at = line.indexOf('=');
    if (at > 0) all[line.slice(0, at)] = line.slice(at + 1);
  }
  return all;
}

const rewardRows = async (orderId: string) => ({
  reward: await t.db().orderReward.findUniqueOrThrow({ where: { orderId } }),
  bonus: await t.db().ledgerEntry.findMany({ where: { refId: orderId, kind: 'REFERRAL_BONUS' } }),
  cashback: await t.db().coinEntry.findMany({ where: { refId: orderId, kind: 'EARN' } }),
});

describe('order:resolve --delivered and the delivery rewards (real Postgres)', () => {
  it('one decision, one bonus, one cashback; the caches and the notice after the commit; a re-run writes nothing', async () => {
    const inviterId = await t.user();
    const buyerId = await t.user();
    await t.db().user.update({ where: { id: buyerId }, data: { referredById: inviterId } });
    const { orderId, transfer } = await reviewOrder(t.db(), catalog, buyerId, 'CONFIRMED');
    if (transfer === null) throw new Error('no transfer');
    await t.cachedBalance(inviterId, '0');
    const argv = ['order:resolve', orderId, '--delivered', '--proof'];
    argv.push(JSON.stringify(tonTxProof(transfer)), ...WHO);

    const first = await withTestCoinUnit(t.db(), () => t.run(argv));
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);
    const done = fields(first.out);
    expect(done).toMatchObject({ applied: 'true', resolved: 'DELIVERED' });

    const bonus = referralBonusTiyin(PRICE_TIYIN, 100);
    const coins = cashbackCoins(PRICE_TIYIN, 50, TEST_COIN_UNIT_TIYIN);
    expect([bonus > 0n, coins > 0n]).toEqual([true, true]);
    const rows = await rewardRows(orderId);
    expect(rows.reward).toMatchObject({
      buyerId,
      referrerId: inviterId,
      referralTiyin: bonus,
      cashbackCoins: coins,
      skipReason: null,
    });
    expect(rows.bonus).toMatchObject([{ userId: inviterId, amountTiyin: bonus }]);
    expect(rows.cashback).toMatchObject([{ userId: buyerId, coins }]);
    expect(await sumBalance(t.db(), inviterId)).toBe(bonus);
    expect(await t.cachedBalance(inviterId, null)).toBeNull();
    const referralId = notifyJobId({ kind: 'REFERRAL_BONUS', refId: orderId });
    expect(await t.notifyJob(referralId)).toBeDefined();

    const again = await t.run(argv);
    expect(again.code).toBe(0);
    expect(fields(again.out)).toMatchObject({ applied: 'false', audit: done['audit'] });
    expect(await rewardRows(orderId)).toEqual(rows);
    expect(await sumBalance(t.db(), inviterId)).toBe(bonus);
    expect((await moneyOf(t.db(), orderId)).audits).toHaveLength(1);
  });
});
