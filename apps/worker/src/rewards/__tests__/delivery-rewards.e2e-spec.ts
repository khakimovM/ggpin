import { RedisService } from '../../infra/redis/redis.service';
import {
  cashbackCoins,
  coinsCacheKey,
  referralBonusTiyin,
  walletCacheKey,
  type NotifyJob,
} from '@repo/shared';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { PRICE_TIYIN, orderRow } from '../../fulfillment/__tests__/fulfill-e2e.fixtures';
import { useFulfillE2e } from '../../fulfillment/__tests__/fulfill-e2e.harness';
import { premiumOrder } from '../../fulfillment/__tests__/premium-e2e.fixtures';

// Phase 10 S3 (plan 3.1): a real fulfill-order run (Postgres + Redis, the simulated Fragment, the
// in-memory chain, FULFILLMENT_DRY_RUN=true) delivers Stars and Premium, and the delivery
// transaction writes the reward decision: OrderReward, the inviter's REFERRAL_BONUS and the buyer's
// cashback EARN. After the commit the inviter's wallet cache and the buyer's coin cache are gone
// and `referral-<orderId>` is queued, once, however often the job runs again.

const t = useFulfillE2e();

async function inviter(): Promise<string> {
  const stamp = `${String(Date.now()).slice(-9)}${String(Math.floor(Math.random() * 1000))}`;
  const user = await t.db.user.create({
    data: { telegramId: BigInt(`5${stamp}`), referralCode: `inv${stamp}` },
  });
  await t.db.wallet.create({ data: { userId: user.id } });
  return user.id;
}

async function warmCaches(inviterId: string, buyerId: string): Promise<void> {
  const redis = t.main.moduleRef.get(RedisService).client;
  await redis.set(walletCacheKey(inviterId), 'stale', 'EX', 600);
  await redis.set(coinsCacheKey(buyerId), 'stale', 'EX', 600);
}

async function cached(key: string): Promise<string | null> {
  return t.main.moduleRef.get(RedisService).client.get(key);
}

/** The decision and its entries are the shared math on the order's price and the stored rates. */
async function expectRewarded(orderId: string, buyerId: string, inviterId: string, paid: bigint) {
  const reward = await t.db.orderReward.findUniqueOrThrow({ where: { orderId } });
  expect(reward.skipReason).toBeNull();
  expect(reward.buyerId).toBe(buyerId);
  expect(reward.referrerId).toBe(inviterId);
  const settings = await t.db.setting.findUniqueOrThrow({ where: { key: 'COIN_UNIT_TIYIN' } });
  const bonus = referralBonusTiyin(paid, reward.referralBps);
  const unit = settings.value;
  if (typeof unit !== 'string' && typeof unit !== 'number')
    throw new Error('COIN_UNIT_TIYIN is not a number');
  const coins = cashbackCoins(paid, reward.cashbackBps, BigInt(unit));
  expect(bonus).toBeGreaterThan(0n);
  expect([reward.referralTiyin, reward.cashbackCoins]).toEqual([bonus, coins]);
  const entries = await t.db.ledgerEntry.findMany({
    where: { refType: 'REFERRAL', refId: orderId, kind: 'REFERRAL_BONUS' },
  });
  expect(entries.map((e) => [e.userId, e.amountTiyin])).toEqual([[inviterId, bonus]]);
  const earned = await t.db.coinEntry.findMany({
    where: { refType: 'ORDER', refId: orderId, kind: 'EARN' },
  });
  expect(earned.map((e) => [e.userId, e.coins])).toEqual(coins > 0n ? [[buyerId, coins]] : []);
}

describe('delivery rewards on a dry-run fulfill-order run (phase 10 S3)', () => {
  it('Stars: DELIVERED writes the decision, drops both caches and queues referral-<orderId> once', async () => {
    pinChain(t.gateway, 0);
    const inviterId = await inviter();
    const order = await t.order({ referredById: inviterId });
    await warmCaches(inviterId, order.userId);
    await expect(t.main.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('DELIVERED');
    await expectRewarded(order.orderId, order.userId, inviterId, PRICE_TIYIN);
    expect(await cached(walletCacheKey(inviterId))).toBeNull();
    expect(await cached(coinsCacheKey(order.userId))).toBeNull();
    const job: NotifyJob = { kind: 'REFERRAL_BONUS', refId: order.orderId };
    const queuedAt = await t.jobQueuedAt(job);
    expect(queuedAt).not.toBeNull();
    // A replayed job finds the order delivered: no second decision, the same notice.
    await t.main.service.run(order.orderId, { finalAttempt: false });
    expect(await t.db.orderReward.count({ where: { orderId: order.orderId } })).toBe(1);
    expect(await t.jobQueuedAt(job)).toBe(queuedAt);
  });

  it('Premium (3 months): the same decision on its own price', async () => {
    pinChain(t.gateway, 0);
    const inviterId = await inviter();
    const order = await premiumOrder(t.db, 3, inviterId);
    t.track(order.orderId);
    await expect(t.main.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('DELIVERED');
    await expectRewarded(order.orderId, order.userId, inviterId, order.priceTiyin);
    expect(await t.hasJob({ kind: 'REFERRAL_BONUS', refId: order.orderId })).toBe(true);
  });

  it('a buyer without an inviter: NO_REFERRER, no bonus, no notice', async () => {
    pinChain(t.gateway, 0);
    const order = await t.order();
    await expect(t.main.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    const reward = await t.db.orderReward.findUniqueOrThrow({ where: { orderId: order.orderId } });
    expect([reward.skipReason, reward.referrerId, reward.referralTiyin]).toEqual([
      'NO_REFERRER',
      null,
      0n,
    ]);
    expect(await t.hasJob({ kind: 'REFERRAL_BONUS', refId: order.orderId })).toBe(false);
  });
});
