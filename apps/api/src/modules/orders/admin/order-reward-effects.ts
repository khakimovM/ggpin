import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  NOTIFY_JOB_NAME,
  QUEUES,
  describeErrorForLog,
  notifyJobId,
  notifyJobSchema,
  rewardEffectsOf,
} from '@repo/shared';
import type { Queue } from 'bullmq';
import { CoinsCache } from '../../wallet/coins-cache';
import { WalletCache } from '../../wallet/wallet-cache';
import { OrderRewardRepository } from './order-reward.repository';

/**
 * The delivery-reward effects of an order the owner resolved to DELIVERED (phase 10 S3, plan 3.1):
 * the resolution's transaction wrote the OrderReward row and its entries (@repo/db applyTransition
 * hook); after its commit the inviter's wallet cache and the buyer's coin cache go and the
 * REFERRAL_BONUS notice (and the owner's settings alert) is queued. WHICH effects with WHICH ids is
 * the shared `rewardEffectsOf`, the plan the worker's notifiers and its reward step use too, so a
 * replay repeats these exact ids (30-day dedupe). Best effort: a failure is logged with ids only;
 * the worker's reward step restores what was lost.
 */
@Injectable()
export class OrderRewardEffects {
  private readonly logger = new Logger(OrderRewardEffects.name);

  constructor(
    private readonly rewards: OrderRewardRepository,
    private readonly wallets: WalletCache,
    private readonly coins: CoinsCache,
    @InjectQueue(QUEUES.NOTIFY) private readonly queue: Queue,
  ) {}

  /** Never throws: the delivery stands whatever happens here. */
  async afterDelivered(orderId: string): Promise<void> {
    try {
      const facts = await this.rewards.factsOf(orderId);
      if (facts === null) return;
      const plan = rewardEffectsOf(facts);
      const inviter = plan.invalidateWalletOf;
      const buyer = plan.invalidateCoinsOf;
      // Each cache on its own (review CR N1, the worker's DeliveryRewardEffects.drop): a Redis
      // error on one must not stop the other or the REFERRAL_BONUS notice below.
      if (inviter !== null) {
        await this.drop('wallet', orderId, () => this.wallets.invalidate(inviter));
      }
      if (buyer !== null) await this.drop('coins', orderId, () => this.coins.invalidate(buyer));
      for (const job of plan.notifyJobs) {
        // Ids only in the log (review CR #10): a job that fails its schema is skipped, not thrown,
        // so the caches above and the other jobs still go; the worker's reward step replays it.
        const parsed = notifyJobSchema.safeParse(job);
        if (!parsed.success) {
          this.logger.error(
            `order ${orderId}: reward notice ${job.kind} has an invalid id, not queued`,
          );
          continue;
        }
        const valid = parsed.data;
        const jobId = notifyJobId(valid);
        try {
          await this.queue.add(NOTIFY_JOB_NAME, valid, { jobId });
        } catch (error) {
          this.logger.error(`${jobId} not queued: ${describeErrorForLog(error, 200)}`);
        }
      }
    } catch (error) {
      this.logger.error(
        `order ${orderId}: reward effects not run: ${describeErrorForLog(error, 200)}`,
      );
    }
  }

  /** One cache invalidation; a failure is logged with the order id only, never thrown. */
  private async drop(what: string, orderId: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `order ${orderId}: ${what} cache not invalidated: ${describeErrorForLog(error, 200)}`,
      );
    }
  }
}
