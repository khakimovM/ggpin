import { Injectable, Logger } from '@nestjs/common';
import {
  AUDIT_EFFECTS_MIN_AGE_MS,
  AUDIT_EFFECTS_WINDOW_MS,
  RECONCILE_BATCH_LIMIT,
  describeErrorForLog,
} from '@repo/shared';
import { DeliveryRewardEffects } from '../../rewards/delivery-reward-effects';
import {
  RewardEffectsRepository,
  type RewardCursor,
} from '../../rewards/reward-effects.repository';
import {
  StepTally,
  type ReconcileContext,
  type ReconcileStep,
  type StepReport,
} from './reconcile-step';

// The reward step of the tick (phase 10 S3, plan 3.1): the delivery rewards were written in the
// delivery's own transaction (OrderReward + entries), but their after-commit effects (the inviter's
// wallet cache, the buyer's coin cache, the REFERRAL_BONUS notice, the owner's settings alert) are
// queued best effort by whichever process delivered; one that dies in between leaves the OrderReward
// row as the only durable record. Each tick walks the rows created in [now - AUDIT_EFFECTS_WINDOW_MS,
// now - AUDIT_EFFECTS_MIN_AGE_MS] (the audit-effects step's window, the tick's database clock) and
// runs their effects again through DeliveryRewardEffects: the plan is the shared `rewardEffectsOf`,
// so the job ids are those of the first run (BullMQ drops what is queued, 30-day dedupe) and a cache
// DEL is idempotent. The window's far edge keeps a replay inside the notify dedupe. Nothing is
// written to the database here; no lock is taken (no order is decided). Ids and counts only.

@Injectable()
export class RewardEffectsStep implements ReconcileStep {
  readonly name = 'rewardEffects';
  private readonly logger = new Logger(RewardEffectsStep.name);
  private cursor: RewardCursor | null = null;

  constructor(
    private readonly repository: RewardEffectsRepository,
    private readonly effects: DeliveryRewardEffects,
  ) {}

  async run(context: ReconcileContext): Promise<StepReport> {
    const tally = new StepTally(this.name);
    const since = new Date(context.nowMs - AUDIT_EFFECTS_WINDOW_MS);
    const until = new Date(context.nowMs - AUDIT_EFFECTS_MIN_AGE_MS);
    const page = await this.repository.page(since, until, this.cursor, RECONCILE_BATCH_LIMIT);
    for (const row of page) {
      try {
        const queued = await this.effects.run(row);
        const lost = queued.filter((done) => !done).length;
        if (lost > 0) {
          tally.addMany('notQueued', lost);
          this.logger.warn(`reward ${row.id}: ${String(lost)} job(s) not queued, next lap`);
        }
        tally.add(queued.length === 0 ? 'nothing' : 'replayed');
      } catch (error) {
        tally.add('failed');
        this.logger.error(
          `reward ${row.id}: effects not restored: ${describeErrorForLog(error, 200)}`,
        );
      }
      this.cursor = row;
    }
    // A short page is the end of the window: the next tick starts from its oldest row again.
    if (page.length < RECONCILE_BATCH_LIMIT) this.cursor = null;
    return tally.report();
  }
}
