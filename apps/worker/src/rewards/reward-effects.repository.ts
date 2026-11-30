import { Injectable } from '@nestjs/common';
import type { Prisma } from '@repo/db';
import {
  RECONCILE_BATCH_LIMIT,
  RewardSkipReasonSchema,
  type DeliveryRewardFacts,
} from '@repo/shared';
import { PrismaService } from '../infra/prisma/prisma.service';

// The reads of the delivery-reward effects (phase 10 S3, plan 3.1). Nothing here writes: the
// OrderReward row was written in the delivery's transaction (@repo/db applyTransition hook) and is
// the durable record the after-commit effects are planned from (shared `rewardEffectsOf`).
// `createdAt` is filled in by the writing process (Prisma `@default(now())`), the same
// one-host-with-NTP assumption as the audit-effects window (audit-effects.repository.ts).

/** Where the reconciler's walk over OrderReward rows stopped. */
export interface RewardCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export type RewardEffectsRow = DeliveryRewardFacts & RewardCursor;

const SELECT = {
  id: true,
  orderId: true,
  buyerId: true,
  referrerId: true,
  referralTiyin: true,
  cashbackCoins: true,
  skipReason: true,
  createdAt: true,
} as const;

type Selected = Prisma.OrderRewardGetPayload<{ select: typeof SELECT }>;

function toFacts(row: Selected): RewardEffectsRow {
  // The CHECK allows only the six reasons of REWARD_SKIP_REASONS; an unknown one (a later
  // migration) plans no alert.
  const reason = RewardSkipReasonSchema.safeParse(row.skipReason);
  return {
    id: row.id,
    createdAt: row.createdAt,
    orderId: row.orderId,
    buyerId: row.buyerId,
    referrerId: row.referrerId,
    referralTiyin: row.referralTiyin,
    cashbackCoins: row.cashbackCoins,
    skipReason: reason.success ? reason.data : null,
    decidedAt: row.createdAt,
  };
}

function afterCursor(after: RewardCursor | null): Prisma.OrderRewardWhereInput {
  if (after === null) return {};
  return {
    OR: [
      { createdAt: { gt: after.createdAt } },
      { createdAt: after.createdAt, id: { gt: after.id } },
    ],
  };
}

@Injectable()
export class RewardEffectsRepository {
  constructor(protected readonly prisma: PrismaService) {}

  /** Production: every row. The e2e narrows it to the rows of its run (nothing else). */
  protected scope(): Prisma.OrderRewardWhereInput {
    return {};
  }

  /** The decision of one delivered order, or null (an order delivered before phase 10 S3). */
  async factsOf(orderId: string): Promise<RewardEffectsRow | null> {
    const row = await this.prisma.client.orderReward.findUnique({
      where: { orderId },
      select: SELECT,
    });
    return row === null ? null : toFacts(row);
  }

  /** Decisions written in [since, until], after the cursor, oldest first, at most `limit`. */
  async page(
    since: Date,
    until: Date,
    after: RewardCursor | null,
    limit: number,
  ): Promise<RewardEffectsRow[]> {
    const rows = await this.prisma.client.orderReward.findMany({
      where: { createdAt: { gte: since, lte: until }, AND: [this.scope(), afterCursor(after)] },
      select: SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: Math.max(1, Math.min(Math.trunc(limit), RECONCILE_BATCH_LIMIT)),
    });
    return rows.map(toFacts);
  }
}
