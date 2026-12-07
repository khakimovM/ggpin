import type { Prisma } from '@repo/db';
import { walletCacheKey, coinsCacheKey, type NotifyJob } from '@repo/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { RedisService } from '../../infra/redis/redis.service';
import { RewardEffectsStep } from '../../reconcile/orders/reward-effects.step';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { useFulfillE2e } from '../../fulfillment/__tests__/fulfill-e2e.harness';
import { DeliveryRewardEffects } from '../delivery-reward-effects';
import { RewardEffectsRepository } from '../reward-effects.repository';

// Code review CR #6 (phase 10 S3): the reconciler's reward step on the real database and Redis.
// Two Stars orders of invited buyers are delivered by real dry-run fulfill-order runs; their
// after-commit effects are then "lost" (the REFERRAL_BONUS notices dropped, the caches warm again).
// The step restores them once; running it again changes nothing (same job ids, BullMQ dedupe); the
// repository pages the decisions by (createdAt, id) with the cursor. The step sees only this run's
// rows (the shared test database keeps older runs' decisions).

const t = useFulfillE2e();

/** The production repository narrowed to this run's orders. */
class ScopedRewards extends RewardEffectsRepository {
  constructor(
    prisma: PrismaService,
    private readonly orderIds: readonly string[],
  ) {
    super(prisma);
  }

  protected override scope(): Prisma.OrderRewardWhereInput {
    return { orderId: { in: [...this.orderIds] } };
  }
}

async function invitedOrderDelivered(): Promise<{
  orderId: string;
  inviterId: string;
  buyerId: string;
}> {
  const stamp = `${String(Date.now()).slice(-9)}${String(Math.floor(Math.random() * 1000))}`;
  const inviter = await t.db.user.create({
    data: { telegramId: BigInt(`6${stamp}`), referralCode: `stp${stamp}` },
  });
  await t.db.wallet.create({ data: { userId: inviter.id } });
  const order = await t.order({ referredById: inviter.id });
  await expect(t.main.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
  return { orderId: order.orderId, inviterId: inviter.id, buyerId: order.userId };
}

const referral = (orderId: string): NotifyJob => ({ kind: 'REFERRAL_BONUS', refId: orderId });

describe('the reward step restores lost effects (phase 10 S3, CR #6)', () => {
  it('a lost notice and stale caches come back once; a second run changes nothing', async () => {
    pinChain(t.gateway, 0);
    const a = await invitedOrderDelivered();
    const b = await invitedOrderDelivered();
    const redis = t.main.moduleRef.get(RedisService, { strict: false }).client;
    // The delivering process died after its commit: notices never queued, caches still warm.
    for (const order of [a, b]) {
      await t.dropJob(referral(order.orderId));
      await redis.set(walletCacheKey(order.inviterId), 'stale', 'EX', 600);
      await redis.set(coinsCacheKey(order.buyerId), 'stale', 'EX', 600);
    }
    const prisma = t.main.moduleRef.get(PrismaService, { strict: false });
    const effects = t.main.moduleRef.get(DeliveryRewardEffects, { strict: false });
    const step = new RewardEffectsStep(new ScopedRewards(prisma, [a.orderId, b.orderId]), effects);
    // The window ends AUDIT_EFFECTS_MIN_AGE_MS (2 min) before the tick: a tick 3 minutes on.
    const context = { nowMs: Date.now() + 3 * 60_000 };

    expect((await step.run(context)).counts).toEqual({ replayed: 2 });
    const queuedAt = [];
    for (const order of [a, b]) {
      queuedAt.push(await t.jobQueuedAt(referral(order.orderId)));
      expect(await redis.get(walletCacheKey(order.inviterId))).toBeNull();
      expect(await redis.get(coinsCacheKey(order.buyerId))).toBeNull();
    }
    expect(queuedAt.every((at) => at !== null)).toBe(true);

    // Run again: the same ids, so BullMQ keeps the first jobs (unchanged timestamps).
    expect((await step.run(context)).counts).toEqual({ replayed: 2 });
    for (const [i, order] of [a, b].entries()) {
      expect(await t.jobQueuedAt(referral(order.orderId))).toBe(queuedAt[i]);
    }
    // Nothing is written to the database by the step: still one decision and one bonus each.
    for (const order of [a, b]) {
      expect(await t.db.orderReward.count({ where: { orderId: order.orderId } })).toBe(1);
      expect(
        await t.db.ledgerEntry.count({ where: { refId: order.orderId, kind: 'REFERRAL_BONUS' } }),
      ).toBe(1);
    }
  });

  it('the repository pages the decisions by (createdAt, id) with the cursor', async () => {
    pinChain(t.gateway, 0);
    const orders = [await invitedOrderDelivered(), await invitedOrderDelivered()];
    const prisma = t.main.moduleRef.get(PrismaService, { strict: false });
    const repository = new ScopedRewards(
      prisma,
      orders.map((o) => o.orderId),
    );
    const since = new Date(Date.now() - 60 * 60_000);
    const until = new Date(Date.now() + 60 * 60_000);
    const all = await repository.page(since, until, null, 10);
    expect(all.map((row) => row.orderId).sort()).toEqual(orders.map((o) => o.orderId).sort());
    const first = await repository.page(since, until, null, 1);
    const second = await repository.page(since, until, first[0] ?? null, 1);
    const third = await repository.page(since, until, second[0] ?? null, 1);
    expect([...first, ...second].map((row) => row.id)).toEqual(all.map((row) => row.id));
    expect(third).toEqual([]);
  });
});
