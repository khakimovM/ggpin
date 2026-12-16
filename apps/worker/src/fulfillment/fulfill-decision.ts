import type { OrderStatusReason } from '@repo/shared';
import type {
  AttemptJson,
  FulfillmentAdapter,
  PrepareContext,
  PreparedFulfillment,
} from '../adapters/fulfillment-adapter';
import type { RecipientRefund } from './fulfill-eligibility';
import type { PausedOrder } from './supplier-pause';

/** What a fresh attempt does with its order before anything is committed (fulfill-fresh.ts). */
export type Decision =
  | { readonly kind: 'HOLD'; readonly reason: OrderStatusReason; readonly why: string }
  | RecipientRefund
  | PausedOrder
  | {
      readonly kind: 'READY';
      readonly adapter: FulfillmentAdapter;
      readonly prepared: PreparedFulfillment;
      /** The context with the picked adapter's own recipient handle. */
      readonly context: PrepareContext;
      /** The attempt's `request`, with the re-checked handle when there was a re-check. */
      readonly request: AttemptJson;
      /** The TON payload's hash (TON-paid orders), checked for duplicates at the SENDING commit. */
      readonly tonPayloadHash: string | null;
    };
