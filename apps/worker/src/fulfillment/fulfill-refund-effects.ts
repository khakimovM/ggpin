import { Injectable, Logger } from '@nestjs/common';
import { describeErrorForLog } from '@repo/shared';
import { WalletCacheInvalidator } from '../bank-feed/wallet-cache-invalidator';
import { FulfillmentNotifier } from './fulfillment-notifier';

/** What follows a refund the core committed. Never throws; a replay may repeat it (stable ids). */
@Injectable()
export class RefundEffects {
  private readonly logger = new Logger(RefundEffects.name);

  constructor(
    private readonly wallets: WalletCacheInvalidator,
    private readonly notifier: FulfillmentNotifier,
  ) {}

  /** Refunded after the commit: the cached balance goes, the customer hears (stable ids). */
  async afterRefund(orderId: string, userId: string): Promise<void> {
    try {
      await this.wallets.invalidate(userId);
    } catch (error) {
      this.logger.error(
        `order ${orderId}: wallet cache not invalidated: ${describeErrorForLog(error)}`,
      );
    }
    await this.notifier.refunded(orderId);
  }
}
