// Every alert the owner can receive (`notify` OWNER_ALERT): the bank-feed, the fulfillment and the
// delivery-reward ones (phase 10 S3). notify.ts re-exports it; the API's notify consumer picks the
// renderer by the list a kind belongs to.
import { z } from 'zod';
import { FulfillmentAlertKindSchema } from './fulfillment/fulfillment-alerts';
import { BankFeedAlertKindSchema } from './payments/bank-feed';
import { PriceAlertKindSchema } from './pricing/price-alerts';
import { RewardAlertKindSchema } from './promo/reward-alerts';

export const OwnerAlertKindSchema = z.union([
  BankFeedAlertKindSchema,
  FulfillmentAlertKindSchema,
  RewardAlertKindSchema,
  // K1/K2: the live price sources (pricing/price-alerts.ts), rendered from the refId alone.
  PriceAlertKindSchema,
]);
export type OwnerAlertKind = z.infer<typeof OwnerAlertKindSchema>;
