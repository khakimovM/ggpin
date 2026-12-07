import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  NOTIFY_JOB_NAME,
  QUEUES,
  describeErrorForLog,
  notifyJobId,
  notifyJobSchema,
  rewardEffectsOf,
  type DeliveryRewardFacts,
  type NotifyJob,
} from '@repo/shared';
import { WalletCacheInvalidator } from '../bank-feed/wallet-cache-invalidator';
import type { NoticeQueue } from '../ton/ton-notifier';
import { CoinsCacheInvalidator } from './coins-cache-invalidator';
import { RewardEffectsRepository } from './reward-effects.repository';

/** What the notifiers call after a DELIVERED commit (an interface, so the TON self-test can stub it). */
export interface DeliveredHook {
  afterDelivered(orderId: string): Promise<void>;
}

/** For a notifier that never sees a delivered order (the TON self-test's SELFTEST transfers). */
export const NO_DELIVERY_REWARDS: DeliveredHook = Object.freeze({
  afterDelivered: () => Promise.resolve(),
});

// The after-commit effects of the delivery rewards (phase 10 S3, plan 3.1): the inviter's
// `wallet:{userId}` cache (REFERRAL_BONUS entry), the buyer's `coins:{userId}` cache (cashback EARN),
// the REFERRAL_BONUS notice (`referral-<orderId>`) and, when the settings were broken, the owner's
// `rewardsSettingsInvalid` alert (one per Tashkent day). WHICH effects with WHICH ids is the shared
// `rewardEffectsOf` only, planned from the OrderReward row, so the delivery path (the notifiers, on
// every ORDER_DELIVERED notice) and the reconciler's reward step queue the very same ids and BullMQ
// drops a repeat (30-day dedupe). Never inside a transaction; best effort: a failure is logged with
// ids only and reported as `false`, never thrown (the delivery stands; the reward step replays).

@Injectable()
export class DeliveryRewardEffects implements DeliveredHook {
  private readonly logger = new Logger(DeliveryRewardEffects.name);

  constructor(
    private readonly repository: RewardEffectsRepository,
    private readonly wallets: WalletCacheInvalidator,
    private readonly coins: CoinsCacheInvalidator,
    @InjectQueue(QUEUES.NOTIFY_FULFILLMENT) private readonly queue: NoticeQueue,
  ) {}

  /** After an ORDER_DELIVERED notice: the effects of that order's decision, if it has one. */
  async afterDelivered(orderId: string): Promise<void> {
    try {
      const facts = await this.repository.factsOf(orderId);
      if (facts !== null) await this.run(facts);
    } catch (error) {
      this.logger.error(
        `order ${orderId}: reward effects not run: ${describeErrorForLog(error, 200)}`,
      );
    }
  }

  /** The caches first, then each job of the plan; `false` for a job that did not go in. */
  async run(facts: DeliveryRewardFacts): Promise<boolean[]> {
    const plan = rewardEffectsOf(facts);
    const inviter = plan.invalidateWalletOf;
    const buyer = plan.invalidateCoinsOf;
    if (inviter !== null) {
      await this.drop('wallet', facts.orderId, () => this.wallets.invalidate(inviter));
    }
    if (buyer !== null) await this.drop('coins', facts.orderId, () => this.coins.invalidate(buyer));
    const queued: boolean[] = [];
    for (const job of plan.notifyJobs) queued.push(await this.add(job));
    return queued;
  }

  private async drop(what: string, orderId: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `order ${orderId}: ${what} cache not invalidated: ${describeErrorForLog(error, 200)}`,
      );
    }
  }

  private async add(job: NotifyJob): Promise<boolean> {
    const parsed = notifyJobSchema.safeParse(job);
    if (!parsed.success) {
      this.logger.error(`reward notice ${job.kind} has an invalid id: not queued`);
      return false;
    }
    const jobId = notifyJobId(parsed.data);
    try {
      await this.queue.add(NOTIFY_JOB_NAME, parsed.data, { jobId });
      return true;
    } catch (error) {
      this.logger.error(`reward notice ${jobId} not queued: ${describeErrorForLog(error, 200)}`);
      return false;
    }
  }
}
