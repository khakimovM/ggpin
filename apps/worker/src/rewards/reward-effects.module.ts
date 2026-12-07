import { Module } from '@nestjs/common';
import { WalletCacheInvalidator } from '../bank-feed/wallet-cache-invalidator';
import { CoinsCacheInvalidator } from './coins-cache-invalidator';
import { DeliveryRewardEffects } from './delivery-reward-effects';
import { RewardEffectsRepository } from './reward-effects.repository';

// The after-commit effects of the delivery rewards (phase 10 S3). Imported by the modules whose
// notifiers send ORDER_DELIVERED (TON, fulfillment core, order reconciler); Prisma, Redis and the
// `notify-fulfillment` queue (the fulfillment role's notify queue, P11-S6) come from the worker's
// global modules.
@Module({
  providers: [
    RewardEffectsRepository,
    WalletCacheInvalidator,
    CoinsCacheInvalidator,
    DeliveryRewardEffects,
  ],
  exports: [DeliveryRewardEffects, RewardEffectsRepository],
})
export class RewardEffectsModule {}
