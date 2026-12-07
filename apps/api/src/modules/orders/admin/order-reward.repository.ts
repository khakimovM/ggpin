import { Injectable } from '@nestjs/common';
import { RewardSkipReasonSchema, type DeliveryRewardFacts } from '@repo/shared';
import { PrismaService } from '../../../infra/prisma/prisma.service';

// The read side of the delivery rewards for the owner's order commands (phase 10 S3): the
// OrderReward row a resolution to DELIVERED wrote in its own transaction. Nothing here writes.
/** The OrderReward read of a delivered order (the only Prisma read here). */
@Injectable()
export class OrderRewardRepository {
  constructor(private readonly prisma: PrismaService) {}

  async factsOf(orderId: string): Promise<DeliveryRewardFacts | null> {
    const row = await this.prisma.client.orderReward.findUnique({
      where: { orderId },
      select: {
        orderId: true,
        buyerId: true,
        referrerId: true,
        referralTiyin: true,
        cashbackCoins: true,
        skipReason: true,
        createdAt: true,
      },
    });
    if (row === null) return null;
    const reason = RewardSkipReasonSchema.safeParse(row.skipReason);
    return {
      orderId: row.orderId,
      buyerId: row.buyerId,
      referrerId: row.referrerId,
      referralTiyin: row.referralTiyin,
      cashbackCoins: row.cashbackCoins,
      skipReason: reason.success ? reason.data : null,
      decidedAt: row.createdAt,
    };
  }
}
